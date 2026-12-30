import { randomUUID } from 'node:crypto';

import type {
	McpServer,
	StandardSchemaV1,
	StandardSchemaWithJSON,
	ToolAnnotations,
	ToolCallback,
} from '@modelcontextprotocol/server';
import type { Tool } from 'ai';
import { z } from 'zod';
import zodV3, { type ZodTypeAny } from 'zod/v3';
import { zodToJsonSchema } from 'zod-to-json-schema';

import { logger } from '../../utils/logger';
import { type LoggedToolHandler, type McpContext, type ToolHandler, type ToolResult, withLogging } from '../logging';
import { runAgentTool } from './run-agent-tool';

/** Read-only tools that only touch nao's own data, never the warehouse or outside services. */
export const NAO_DATA_READ_ONLY_TOOL: RequiredToolAnnotations = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
};

type RequiredToolAnnotations = ToolAnnotations &
	Required<Pick<ToolAnnotations, 'readOnlyHint' | 'destructiveHint' | 'idempotentHint' | 'openWorldHint'>>;

export interface RegisterMcpToolOptions {
	name: string;
	title: string;
	description: string;
	inputSchema?: unknown;
	outputSchema?: unknown;
	_meta?: Record<string, unknown>;
	annotations: RequiredToolAnnotations;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	handler: LoggedToolHandler<any>;
	errorMessage?: (error: unknown) => string;
}

export interface WrapAgentToolOptions<TAgentInput, TOutput, TMcpInput = TAgentInput> {
	name: string;
	agentTool: Tool<TAgentInput, TOutput>;
	title: string;
	description?: string;
	inputSchema?: unknown;
	outputSchema?: unknown;
	_meta?: Record<string, unknown>;
	annotations: RequiredToolAnnotations;
	mapInput?: (input: TMcpInput) => TAgentInput;
	resolveChatId?: (input: TMcpInput) => string | null;
	formatResult?: (args: { input: TMcpInput; output: TOutput; callLogId: string }) => Promise<ToolResult> | ToolResult;
	errorMessage?: (error: unknown) => string;
}

export function registerMcpTool(server: McpServer, ctx: McpContext, opts: RegisterMcpToolOptions): void {
	server.registerTool(
		opts.name,
		toToolConfig(opts),
		withLogging(opts.name, ctx, buildMcpHandler(opts, ctx)) as ToolCallback<StandardSchemaWithJSON>,
	);
}

/** Registers a tool on a server nao runs in process for its own agent: no endpoint call log, same error results. */
export function registerInternalMcpTool(
	server: McpServer,
	ctx: Pick<McpContext, 'userId'>,
	opts: RegisterMcpToolOptions,
): void {
	const handler = buildMcpHandler(opts, ctx);
	const callHandler: ToolHandler<unknown> = (input, extra) => handler(input, extra, randomUUID());
	server.registerTool(opts.name, toToolConfig(opts), callHandler as ToolCallback<StandardSchemaWithJSON>);
}

export function jsonToolResult<T extends Record<string, unknown>>(output: T): ToolResult {
	return {
		content: [{ type: 'text' as const, text: JSON.stringify(output) }],
		structuredContent: output,
	};
}

/** For tools whose errors are written for the user, such as a selection matching nothing. */
export function errorMessageOf(toolName: string): (error: unknown) => string {
	return (error) => (error instanceof Error ? error.message : `${toolName} failed.`);
}

export function mcpErrorMessage(
	toolName: string,
	reason?: string,
	correctiveAction = 'Check the input values and your access, then try again.',
): string {
	return `Tool \`${toolName}\` failed. Reason: ${reason?.trim() || 'nao encountered an unexpected error.'} Action: ${correctiveAction}`;
}

export function registerAgentToolAsMcp<TAgentInput, TOutput, TMcpInput = TAgentInput>(
	server: McpServer,
	ctx: McpContext,
	options: WrapAgentToolOptions<TAgentInput, TOutput, TMcpInput>,
): void {
	registerMcpTool(server, ctx, {
		name: options.name,
		title: options.title,
		description: options.description ?? options.agentTool.description ?? '',
		inputSchema: options.inputSchema ?? options.agentTool.inputSchema,
		outputSchema: options.outputSchema,
		_meta: options._meta,
		annotations: options.annotations,
		errorMessage: options.errorMessage,
		handler: async (input, _extra, callLogId) => {
			const agentInput = options.mapInput ? options.mapInput(input) : (input as unknown as TAgentInput);
			const inputError = validateAgentToolInput(options.agentTool.inputSchema, agentInput);
			if (inputError) {
				const text = mcpErrorMessage(
					options.name,
					`The input is invalid: ${inputError}`,
					'Correct the indicated input value, then try again.',
				);
				return { content: [{ type: 'text' as const, text }], isError: true };
			}
			const chatId = options.resolveChatId ? options.resolveChatId(input) : undefined;
			const output = await runAgentTool(options.agentTool, agentInput, ctx, chatId);
			if (options.formatResult) {
				return options.formatResult({ input, output, callLogId });
			}
			return {
				content: [{ type: 'text' as const, text: JSON.stringify(output) }],
				structuredContent: output as Record<string, unknown>,
			};
		},
	});
}

function validateAgentToolInput(schema: unknown, input: unknown): string | null {
	if (!isZodSchema(schema)) {
		return null;
	}
	const result = schema.safeParse(input);
	if (result.success) {
		return null;
	}
	const issue = result.error.issues[0];
	if (!issue) {
		return 'The input does not match the tool schema.';
	}
	const path = issue.path.length > 0 ? ` at \`${issue.path.map(String).join('.')}\`` : '';
	return `${issue.message}${path}`;
}

function isZodSchema(schema: unknown): schema is ZodTypeAny {
	return typeof schema === 'object' && schema !== null && typeof (schema as ZodTypeAny).safeParse === 'function';
}

function toToolConfig(opts: RegisterMcpToolOptions) {
	return {
		title: opts.title,
		description: opts.description,
		inputSchema: toMcpSchema(opts.inputSchema) ?? z.object({}),
		outputSchema: toMcpSchema(opts.outputSchema),
		_meta: opts._meta,
		annotations: opts.annotations,
	};
}

/** A failing tool answers with an error result rather than throwing, so the client sees why. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildMcpHandler(opts: RegisterMcpToolOptions, ctx: Pick<McpContext, 'userId'>): LoggedToolHandler<any> {
	const name = opts.name;
	return async (input, extra, callLogId) => {
		try {
			return await opts.handler(input, extra, callLogId);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			logger.error(`MCP ${name} error: ${message}`, {
				source: 'tool',
				context: { userId: ctx.userId, hasInput: input !== undefined },
			});
			const text = opts.errorMessage ? opts.errorMessage(error) : mcpErrorMessage(name);
			return { content: [{ type: 'text' as const, text }], isError: true };
		}
	};
}

/** The SDK takes schema objects: raw `{ field: z.string() }` shapes are wrapped. A tool always gets an input schema, otherwise its handler receives the context in place of the arguments. */
function toMcpSchema(schema: unknown): StandardSchemaWithJSON | undefined {
	if (schema === undefined) {
		return undefined;
	}
	const schemaObject = isStandardSchema(schema) ? schema : wrapShape(schema as Record<string, unknown>);
	return hasJsonSchemaConverter(schemaObject) ? schemaObject : withZod3JsonSchema(schemaObject);
}

function wrapShape(shape: Record<string, unknown>): StandardSchemaV1 {
	return isZod3Shape(shape) ? zodV3.object(shape as zodV3.ZodRawShape) : z.object(shape as z.ZodRawShape);
}

function isZod3Shape(shape: Record<string, unknown>): boolean {
	return Object.values(shape).some((field) => typeof field === 'object' && field !== null && !('_zod' in field));
}

/**
 * The shared agent tools are written in zod 3, which validates as a Standard Schema but cannot describe itself in JSON
 * Schema. MCP defaults to draft 2020-12, which puts positional tuple schemas in `prefixItems`.
 */
function withZod3JsonSchema(schema: StandardSchemaV1): StandardSchemaWithJSON {
	const toJsonSchema = () => {
		const { $schema: _dialect, ...jsonSchema } = zodToJsonSchema(schema as unknown as ZodTypeAny, {
			strictUnions: true,
			pipeStrategy: 'input',
			// Inline reused schemas so there are no references to tuple positions under the old `items` path.
			$refStrategy: 'none',
			postProcess: (node) => {
				if (!node || !('items' in node) || !Array.isArray(node.items)) {
					return node;
				}
				const { items: prefixItems, ...tuple } = node;
				const items = 'additionalItems' in tuple ? (tuple.additionalItems ?? true) : false;
				if ('additionalItems' in tuple) {
					delete tuple.additionalItems;
				}
				return {
					...tuple,
					...(prefixItems.length > 0 && { prefixItems }),
					items,
				} as typeof node;
			},
		});
		return jsonSchema;
	};
	return { '~standard': { ...schema['~standard'], jsonSchema: { input: toJsonSchema, output: toJsonSchema } } };
}

function isStandardSchema(schema: unknown): schema is StandardSchemaV1 {
	return typeof schema === 'object' && schema !== null && '~standard' in schema;
}

function hasJsonSchemaConverter(schema: StandardSchemaV1): schema is StandardSchemaWithJSON {
	return 'jsonSchema' in schema['~standard'];
}
