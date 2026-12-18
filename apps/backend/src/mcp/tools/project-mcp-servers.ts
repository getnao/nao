import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { McpServer } from '@modelcontextprotocol/server';
import { isMcpServerGranted, type McpAccess } from '@nao/shared';
import { mcpCall, mcpConnect } from '@nao/shared/tools';

import { validationErrorText } from '../../agents/tools/mcp-call';
import type { DBProject } from '../../db/abstractSchema';
import { McpArgsValidationError, mcpService, parseMcpServers } from '../../services/mcp';
import { McpAuthRequiredError } from '../../services/mcp-oauth';
import { truncateMiddle } from '../../utils/utils';
import type { McpContext, ToolContent, ToolResult } from '../logging';
import { mcpConnectUrl } from '../urls';
import { errorMessageOf, registerMcpTool } from './register-mcp-tool';

const CALL_TOOL_NAME = 'call_nao_mcp_tool';
const CONNECT_TOOL_NAME = 'connect_nao_mcp_server';
const MAX_TEXT_CHARS = 32_000;
const TRUNCATION_MARKER = '\n… [truncated by nao] …\n';

const AUTH_REQUIRED_DESCRIPTION =
	'AUTH_REQUIRED: the user has not connected their account to that server yet. Give them the link from the ' +
	'result, stop, and call again once they have connected.';

type ContentBlock = { type: string; text?: unknown; data?: unknown; mimeType?: unknown };
type ImageBlock = { type: 'image'; data: string; mimeType: string };
type RemoteToolResult = {
	content?: ContentBlock[];
	structuredContent?: Record<string, unknown> | null;
	isError?: boolean;
};

/** The project's MCP servers the user may reach, and the group access every call is checked against. */
export interface UsableMcpServers {
	servers: string[];
	access: McpAccess;
}

/** The MCP client's counterpart of the agent's `mcp_call` and `mcp_connect`. */
export function registerProjectMcpServerTools(server: McpServer, ctx: McpContext, usable: UsableMcpServers): void {
	registerCallTool(server, ctx, usable);
	registerConnectTool(server, ctx, usable);
}

/**
 * Reads the server names straight from `agent/mcps/mcp.json`: loading the servers may wait on the network, which
 * only the calls that use them should do.
 */
export async function listUsableMcpServers(
	project: Pick<DBProject, 'path' | 'envVars' | 'disabledMcpServers'>,
	access: McpAccess,
): Promise<string[]> {
	const configured = project.path ? await readRunnableServerNames(project.path, project.envVars) : [];
	return configured.filter((name) => isMcpServerGranted(access, name) && !project.disabledMcpServers.includes(name));
}

function registerCallTool(server: McpServer, ctx: McpContext, usable: UsableMcpServers): void {
	registerMcpTool(server, ctx, {
		name: CALL_TOOL_NAME,
		title: 'Call Project MCP Tool',
		description: callDescription(usable.servers),
		inputSchema: mcpCall.InputSchema,
		errorMessage: errorMessageOf(CALL_TOOL_NAME),
		handler: ({ server: serverName, tool, arguments: args }: mcpCall.Input) =>
			runOnServer(serverName, ctx, usable, async () => {
				const result = await mcpService.callTool({
					projectId: ctx.projectId,
					userId: ctx.userId,
					server: serverName,
					tool,
					args: args ?? {},
					access: usable.access,
				});
				return toProxiedResult(result);
			}),
	});
}

function registerConnectTool(server: McpServer, ctx: McpContext, usable: UsableMcpServers): void {
	registerMcpTool(server, ctx, {
		name: CONNECT_TOOL_NAME,
		title: 'Connect Project MCP Server',
		description: connectDescription(usable.servers),
		inputSchema: mcpConnect.InputSchema,
		errorMessage: errorMessageOf(CONNECT_TOOL_NAME),
		handler: ({ server: serverName }: mcpConnect.Input) =>
			runOnServer(serverName, ctx, usable, async () => {
				const tools = await mcpService.connectForUser({
					projectId: ctx.projectId,
					userId: ctx.userId,
					server: serverName,
					access: usable.access,
				});
				return textResult(connectedText(serverName, tools));
			}),
	});
}

function callDescription(servers: string[]): string {
	return (
		'Call a tool of an MCP server configured in the nao project, through nao, with the access and the account of ' +
		`the user. Servers you can use: ${servers.join(', ')}.\n\n` +
		'FIND THE TOOL FIRST: `ls_nao_context` on `agent/mcps/<server>` lists its tools (one JSON spec per tool), and ' +
		'`read_nao_context` on a spec gives its input schema. Set `tool` to the `operationId` of the spec and ' +
		'`arguments` to an object matching that schema. If listing the folder fails or returns nothing, call ' +
		`\`${CONNECT_TOOL_NAME}\` first.\n\n` +
		AUTH_REQUIRED_DESCRIPTION
	);
}

function connectDescription(servers: string[]): string {
	return (
		'Fetch the tools of an MCP server configured in the nao project, and list them. ' +
		`Servers you can use: ${servers.join(', ')}.\n\n` +
		'USE WHEN: `ls_nao_context` on `agent/mcps/<server>` fails or returns nothing. Its tools have not been fetched ' +
		`yet, which does not mean the server has none. Then read their specs and call them with \`${CALL_TOOL_NAME}\`.\n\n` +
		AUTH_REQUIRED_DESCRIPTION
	);
}

/** Refuses a server outside the user's list before loading any, then words the errors for an MCP client. */
async function runOnServer(
	serverName: string,
	ctx: McpContext,
	{ servers }: UsableMcpServers,
	run: () => Promise<ToolResult>,
): Promise<ToolResult> {
	if (!servers.includes(serverName)) {
		return errorResult(`MCP server "${serverName}" is not available. Servers you can use: ${servers.join(', ')}.`);
	}
	try {
		return await run();
	} catch (error) {
		if (error instanceof McpAuthRequiredError) {
			return errorResult(authRequiredText(error.server, ctx.projectId));
		}
		if (error instanceof McpArgsValidationError) {
			return errorResult(validationErrorText(error));
		}
		throw error;
	}
}

async function readRunnableServerNames(projectFolder: string, envVars: Record<string, string>): Promise<string[]> {
	try {
		const servers = parseMcpServers(
			await readFile(join(projectFolder, 'agent', 'mcps', 'mcp.json'), 'utf8'),
			envVars,
		);
		return Object.keys(servers).filter((name) => mcpService.isTransportAllowed(servers[name]));
	} catch {
		return [];
	}
}

/**
 * Keeps the remote server's images, structured data and error flag. Text is capped, and so is structured data: past
 * the cap it is passed on as truncated text. It is also written as text when the server sent no text of its own.
 */
function toProxiedResult(result: unknown): ToolResult {
	const { content, structuredContent, isError } = (result ?? {}) as RemoteToolResult;
	const blocks = Array.isArray(content) ? content : [];
	const images = blocks.filter(isImageBlock);
	const textBlocks = blocks.filter((block) => !isImageBlock(block));
	const structuredJson = structuredContent ? JSON.stringify(structuredContent) : '';
	const fitsStructured = structuredJson.length <= MAX_TEXT_CHARS;

	const texts = textBlocks.length > 0 ? [blocksToText(textBlocks)] : [];
	if (structuredJson && (texts.length === 0 || !fitsStructured)) {
		texts.push(structuredJson);
	}
	if (texts.length === 0 && images.length === 0) {
		texts.push(JSON.stringify(result ?? null));
	}

	return {
		content: [...texts.map((text) => ({ type: 'text' as const, text: capText(text) })), ...images],
		...(structuredContent && fitsStructured && { structuredContent }),
		...(isError === true && { isError: true }),
	};
}

function blocksToText(blocks: ContentBlock[]): string {
	return blocks
		.map((block) => (block.type === 'text' && typeof block.text === 'string' ? block.text : JSON.stringify(block)))
		.join('\n');
}

function capText(text: string): string {
	return truncateMiddle(text, MAX_TEXT_CHARS, TRUNCATION_MARKER);
}

function isImageBlock(block: ContentBlock): block is ImageBlock {
	return block.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string';
}

function connectedText(serverName: string, tools: string[]): string {
	if (tools.length === 0) {
		return `Connected to "${serverName}", but it exposes no tool the user may call.`;
	}
	return [
		`Connected to "${serverName}". Its tools are now available: ${tools.join(', ')}.`,
		`Read the spec of a tool under agent/mcps/${serverName} for its input schema, then call it with ${CALL_TOOL_NAME}.`,
	].join(' ');
}

function authRequiredText(serverName: string, projectId: string): string {
	return [
		`AUTH_REQUIRED: The user has not connected their account to the MCP server "${serverName}".`,
		`Ask them to open ${mcpConnectUrl(serverName, projectId)} in a browser where they are signed in to nao`,
		'with the account they use here, and wait until they have connected. Then call this tool again.',
	].join(' ');
}

function textResult(text: string): ToolResult {
	return { content: [{ type: 'text', text }] };
}

function errorResult(text: string): ToolResult {
	return { ...textResult(text), isError: true };
}
