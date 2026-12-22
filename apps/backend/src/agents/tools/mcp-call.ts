import { NAO_INTERNAL_MCP_SERVER } from '@nao/shared';
import { mcpCall, readFile } from '@nao/shared/tools';

import { McpArgsValidationError, mcpService } from '../../services/mcp';
import { McpAuthRequiredError } from '../../services/mcp-oauth';
import { callNaoInternalMcpTool } from '../../services/nao-internal-mcp';
import { createTool } from '../../utils/tools';
import { truncateMiddle } from '../../utils/utils';

/** The UI and the stored message keep the full result; only what the model reads shares the read tool's budget. */
const MAX_MODEL_OUTPUT_CHARS = readFile.MODEL_OUTPUT_MAX_CHARS;

function buildDescription({ codemode }: { codemode: boolean }): string {
	return [
		'Call a tool exposed by a configured MCP server.',
		'',
		'MCP tools are NOT preloaded into context. Each server has a folder /agent/mcps/<server>/ with one',
		'OpenAPI JSON file per available tool (the file name is the tool name). First discover the tool you',
		'need: list the server folder, then read (or grep) the relevant tool file (use the list, read and',
		"grep tools). Then call it here: set `tool` to the operation's operationId and `arguments` to an",
		"object that matches that operation's request body schema.",
		...(codemode
			? [
					'',
					'Use this tool for a single call whose full result you need. When the next call needs the result',
					'of this one, when you would call a tool once per item of a list, when calls can run in parallel,',
					'or when you only need part of a large result, write one `codemode` script instead.',
				]
			: []),
		'',
		'`arguments` are validated against that schema before the call runs. A VALIDATION_ERROR result',
		'means the arguments are malformed — read the reported issues, fix them, and call again.',
		'',
		'Some servers require the user to connect their account first. If a call returns an AUTH_REQUIRED',
		'result, stop and ask the user to connect — a Connect button is shown to them automatically.',
		'An empty server folder means its tools are not discovered yet: run `mcp_connect` on that server.',
	].join('\n');
}

type McpContentBlock = { type: string; text?: string };
const MCP_AUTH_REQUIRED_MARKER = Symbol('nao.mcp.authRequired');

/** Output shape returned when the calling user must connect their account to an OAuth MCP server. */
export interface McpAuthRequiredOutput {
	mcpAuthRequired: true;
	server: string;
	[MCP_AUTH_REQUIRED_MARKER]: true;
}

/** Output shape returned when the call arguments fail schema validation before dispatch. */
export interface McpValidationErrorOutput {
	mcpValidationError: true;
	server: string;
	tool: string;
	issues: string[];
}

export const authRequiredOutput = (server: string): McpAuthRequiredOutput => ({
	mcpAuthRequired: true,
	server,
	[MCP_AUTH_REQUIRED_MARKER]: true,
});

/** Text shown to the model when the user still has to connect their account to a server. */
export const authRequiredText = (server: string): string =>
	[
		`AUTH_REQUIRED: The user has not connected their account to the MCP server "${server}".`,
		'Stop and ask the user to connect using the Connect button shown below the conversation.',
		'Do not retry this tool until they have connected.',
	].join(' ');

export const isAuthRequired = (output: unknown): output is McpAuthRequiredOutput =>
	!!output &&
	typeof output === 'object' &&
	(output as Partial<McpAuthRequiredOutput>)[MCP_AUTH_REQUIRED_MARKER] === true;

const isValidationError = (output: unknown): output is McpValidationErrorOutput =>
	!!output && typeof output === 'object' && (output as McpValidationErrorOutput).mcpValidationError === true;

const extractText = (output: unknown): string => {
	if (isAuthRequired(output)) {
		return authRequiredText(output.server);
	}

	if (isValidationError(output)) {
		return [
			`VALIDATION_ERROR: The arguments for tool "${output.tool}" on server "${output.server}" do not match its schema:`,
			...output.issues.map((issue) => `- ${issue}`),
			`Fix the arguments to match the tool spec (/agent/mcps/${output.server}/${output.tool}.json) and call again.`,
		].join('\n');
	}

	if (typeof output === 'string') {
		return output;
	}
	if (output && typeof output === 'object') {
		const content = (output as { content?: McpContentBlock[] }).content;
		if (Array.isArray(content)) {
			const text = content
				.filter((block) => block.type === 'text' && typeof block.text === 'string')
				.map((block) => block.text)
				.join('\n');
			if (text) {
				return text;
			}
		}
	}
	return JSON.stringify(output);
};

/** Single generic tool to invoke any discovered MCP tool, optionally restricted to `allowedServers`. */
export const createMcpCallTool = (allowedServers: string[] | null, { codemode = false }: { codemode?: boolean } = {}) =>
	createTool<mcpCall.Input, unknown>({
		description: buildDescription({ codemode }),
		inputSchema: mcpCall.InputSchema,
		execute: async ({ server, tool, arguments: args }, context) => {
			if (server === NAO_INTERNAL_MCP_SERVER) {
				assertServerAllowed(server, allowedServers);
				return callNaoInternalMcpTool(context, tool, args ?? {});
			}
			try {
				return await mcpService.callTool({
					projectId: context.projectId,
					userId: context.userId,
					server,
					tool,
					args: args ?? {},
					allowedServers,
					access: context.mcpAccess,
				});
			} catch (error) {
				if (error instanceof McpAuthRequiredError) {
					return authRequiredOutput(error.server);
				}
				if (error instanceof McpArgsValidationError) {
					return {
						mcpValidationError: true,
						server: error.server,
						tool: error.tool,
						issues: error.issues,
					} satisfies McpValidationErrorOutput;
				}
				throw error;
			}
		},
		toModelOutput: ({ output }) => ({
			type: 'text',
			value: truncateMiddle(extractText(output), MAX_MODEL_OUTPUT_CHARS, truncatedNotice({ codemode })),
		}),
	});

function truncatedNotice({ codemode }: { codemode: boolean }): string {
	const advice = codemode
		? 'call the tool from a codemode script and return only the part you need'
		: 'narrow the arguments (filters, limit, fields) to get a smaller result';
	return `\n... [truncated: ${advice}] ...\n`;
}

/** Runs restricted to some servers, such as automations, reach nao's own server only when it is one of them. */
export function assertServerAllowed(server: string, allowedServers: string[] | null): void {
	if (allowedServers && !allowedServers.includes(server)) {
		throw new Error(`MCP server "${server}" is not available in this context.`);
	}
}
