import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ALL_MCP_ACCESS, type McpAccess } from '@nao/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ isCloud: false }));
const mcpService = vi.hoisted(() => ({
	callTool: vi.fn(),
	connectForUser: vi.fn(),
	initializeMcpState: vi.fn(),
}));

vi.mock('../../../src/db/db', () => ({ db: {} }));
vi.mock('../../../src/env', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../../src/env')>()),
	get isCloud() {
		return env.isCloud;
	},
}));
vi.mock('../../../src/queries/mcp-endpoint.queries', () => ({
	insertMcpCallLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../src/services/mcp', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../../src/services/mcp')>();
	return {
		...actual,
		mcpService: Object.assign(mcpService, {
			isTransportAllowed: actual.mcpService.isTransportAllowed.bind(actual.mcpService),
		}),
	};
});
vi.mock('../../../src/utils/logger', () => import('../../helpers/logger-mock'));

import type { ToolResult } from '../../../src/mcp/logging';
import { listUsableMcpServers, registerProjectMcpServerTools } from '../../../src/mcp/tools/project-mcp-servers';
import { McpArgsValidationError } from '../../../src/services/mcp';
import { McpAuthRequiredError } from '../../../src/services/mcp-oauth';
import { createMcpContext, FakeMcpServer } from '../../helpers/fake-mcp-server';
import { useTemporaryFolders } from '../../helpers/temporary-folders';

const CALL_TOOL = 'call_nao_mcp_tool';
const CONNECT_TOOL = 'connect_nao_mcp_server';
const GROUP_ACCESS: McpAccess = {
	mode: 'restricted',
	grants: [
		{ kind: 'server', server: 'linear' },
		{ kind: 'tool', server: 'notion', tool: 'search' },
	],
};

function registerTools(contextLayerModeEnabled = true): FakeMcpServer {
	const server = new FakeMcpServer();
	const ctx = createMcpContext({
		settings: { enabled: true, subAgentModeEnabled: true, contextLayerModeEnabled },
	});
	registerProjectMcpServerTools(server.asMcpServer(), ctx, { servers: ['linear', 'notion'], access: GROUP_ACCESS });
	return server;
}

function callLinear(): Promise<ToolResult> {
	return registerTools().call(CALL_TOOL, {
		server: 'linear',
		tool: 'create_issue',
		arguments: { title: 'Bug' },
	});
}

function connectLinear(): Promise<ToolResult> {
	return registerTools().call(CONNECT_TOOL, { server: 'linear' });
}

function textOf({ content: [block] }: ToolResult): string {
	return block.type === 'text' ? block.text : '';
}

beforeEach(() => {
	vi.clearAllMocks();
	env.isCloud = false;
});

describe('project MCP server tools', () => {
	it('names the usable servers without loading them', () => {
		const server = registerTools();

		expect(server.tools.get(CALL_TOOL)?.description).toContain('Servers you can use: linear, notion.');
		expect(server.tools.get(CONNECT_TOOL)?.description).toContain('Servers you can use: linear, notion.');
		expect(mcpService.initializeMcpState).not.toHaveBeenCalled();
	});

	it.each<[string, string, boolean, string]>([
		['refuses a call to a server outside the list', CALL_TOOL, true, 'nao__internal'],
		['refuses to connect a server outside the list', CONNECT_TOOL, true, 'nao__internal'],
		['refuses calls once context-layer mode is off', CALL_TOOL, false, 'linear'],
		['refuses to connect once context-layer mode is off', CONNECT_TOOL, false, 'linear'],
	])('%s', async (_case, toolName, contextLayerModeEnabled, serverName) => {
		const result = await registerTools(contextLayerModeEnabled).call(toolName, { server: serverName, tool: 'any' });

		expect(result.isError).toBe(true);
		expect(mcpService.callTool).not.toHaveBeenCalled();
		expect(mcpService.connectForUser).not.toHaveBeenCalled();
	});

	it.each<[string, () => Promise<ToolResult>]>([
		['a call', callLinear],
		['a connection', connectLinear],
	])('links the user to connect their account when %s needs it', async (_case, run) => {
		mcpService.callTool.mockRejectedValue(new McpAuthRequiredError('linear'));
		mcpService.connectForUser.mockRejectedValue(new McpAuthRequiredError('linear'));

		const result = await run();

		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain('AUTH_REQUIRED');
		expect(textOf(result)).toContain('/api/mcp-oauth/connect?server=linear&projectId=project-1');
	});
});

describe('call_nao_mcp_tool', () => {
	it("calls the server tool with the caller's group access", async () => {
		mcpService.callTool.mockResolvedValue({ content: [{ type: 'text', text: 'Created LIN-1' }] });

		await callLinear();

		expect(mcpService.callTool).toHaveBeenCalledWith({
			projectId: 'project-1',
			userId: 'user-1',
			server: 'linear',
			tool: 'create_issue',
			args: { title: 'Bug' },
			access: GROUP_ACCESS,
		});
	});

	it.each<[string, unknown, ToolResult]>([
		[
			'passes text through',
			{ content: [{ type: 'text', text: 'Created LIN-1' }] },
			{ content: [{ type: 'text', text: 'Created LIN-1' }] },
		],
		[
			"keeps the server's error flag",
			{ content: [{ type: 'text', text: 'Team not found' }], isError: true },
			{ content: [{ type: 'text', text: 'Team not found' }], isError: true },
		],
		[
			'keeps images as images',
			{ content: [{ type: 'image', data: 'aGk=', mimeType: 'image/png' }] },
			{ content: [{ type: 'image', data: 'aGk=', mimeType: 'image/png' }] },
		],
		[
			'writes other blocks as JSON',
			{ content: [{ type: 'resource_link', uri: 'linear://LIN-1', name: 'LIN-1' }] },
			{ content: [{ type: 'text', text: '{"type":"resource_link","uri":"linear://LIN-1","name":"LIN-1"}' }] },
		],
		[
			'keeps structured data next to a text summary',
			{ content: [{ type: 'text', text: '1 issue' }], structuredContent: { issues: ['LIN-1'] } },
			{ content: [{ type: 'text', text: '1 issue' }], structuredContent: { issues: ['LIN-1'] } },
		],
		[
			'also writes structured data as text when the server sent no text',
			{
				content: [{ type: 'image', data: 'aGk=', mimeType: 'image/png' }],
				structuredContent: { issues: ['LIN-1'] },
			},
			{
				content: [
					{ type: 'text', text: '{"issues":["LIN-1"]}' },
					{ type: 'image', data: 'aGk=', mimeType: 'image/png' },
				],
				structuredContent: { issues: ['LIN-1'] },
			},
		],
		[
			'writes a result without content as JSON',
			{ toolResult: { id: 'LIN-1' } },
			{ content: [{ type: 'text', text: '{"toolResult":{"id":"LIN-1"}}' }] },
		],
	])('%s', async (_case, remoteResult, expected) => {
		mcpService.callTool.mockResolvedValue(remoteResult);

		expect(await callLinear()).toEqual(expected);
	});

	it('caps a long text result', async () => {
		mcpService.callTool.mockResolvedValue({ content: [{ type: 'text', text: 'a'.repeat(50_000) + 'END' }] });

		const text = textOf(await callLinear());

		expect(text.length).toBeLessThanOrEqual(32_000);
		expect(text).toContain('[truncated by nao]');
		expect(text.endsWith('END')).toBe(true);
	});

	it('passes structured data over the cap on as truncated text', async () => {
		mcpService.callTool.mockResolvedValue({
			content: [{ type: 'text', text: '2 issues' }],
			structuredContent: { issues: ['a'.repeat(50_000), 'LAST'] },
		});

		const result = await callLinear();
		const [summary, data] = result.content.map((block) => (block.type === 'text' ? block.text : ''));

		expect(result.structuredContent).toBeUndefined();
		expect(summary).toBe('2 issues');
		expect(data.length).toBeLessThanOrEqual(32_000);
		expect(data).toContain('[truncated by nao]');
		expect(data.endsWith('"LAST"]}')).toBe(true);
	});

	it.each<[string, Error, string[]]>([
		[
			'lists the schema issues of invalid arguments',
			new McpArgsValidationError('linear', 'create_issue', ['/title: must be string']),
			['VALIDATION_ERROR', '- /title: must be string', '/agent/mcps/linear/create_issue.json'],
		],
		[
			'explains a refusal of the MCP service',
			new Error('MCP tool "create_issue" on server "linear" is not available for your user group.'),
			['not available for your user group'],
		],
	])('%s', async (_case, error, expectedParts) => {
		mcpService.callTool.mockRejectedValue(error);

		const result = await callLinear();

		expect(result.isError).toBe(true);
		for (const part of expectedParts) {
			expect(textOf(result)).toContain(part);
		}
	});
});

describe('connect_nao_mcp_server', () => {
	it.each<[string, string[], string]>([
		['lists the fetched tools', ['create_issue', 'list_issues'], 'create_issue, list_issues'],
		['says when the user may call none', [], 'no tool the user may call'],
	])('%s', async (_case, tools, expected) => {
		mcpService.connectForUser.mockResolvedValue(tools);

		const result = await connectLinear();

		expect(mcpService.connectForUser).toHaveBeenCalledWith({
			projectId: 'project-1',
			userId: 'user-1',
			server: 'linear',
			access: GROUP_ACCESS,
		});
		expect(result.isError).toBeUndefined();
		expect(textOf(result)).toContain(expected);
	});

	it('explains why a server cannot be reached', async () => {
		mcpService.connectForUser.mockRejectedValue(new Error('Request timed out'));

		const result = await connectLinear();

		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain('Request timed out');
	});
});

describe('listUsableMcpServers', () => {
	const createFolder = useTemporaryFolders();
	const THREE_SERVERS = '{"mcpServers":{"linear":{},"notion":{},"metabase":{}}}';

	it.each<[string, string | null, McpAccess, string[], string[]]>([
		['every configured server', THREE_SERVERS, ALL_MCP_ACCESS, [], ['linear', 'notion', 'metabase']],
		["only the servers of the user's groups", THREE_SERVERS, GROUP_ACCESS, [], ['linear', 'notion']],
		['no server disabled by an admin', THREE_SERVERS, ALL_MCP_ACCESS, ['notion'], ['linear', 'metabase']],
		['nothing for an empty server list', '{"mcpServers":{}}', ALL_MCP_ACCESS, [], []],
		['nothing for an invalid file', '{"mcpServers":', ALL_MCP_ACCESS, [], []],
		['nothing without mcp.json', null, ALL_MCP_ACCESS, [], []],
	])('returns %s', async (_case, mcpJson, access, disabledMcpServers, expected) => {
		const path = createProject(mcpJson);

		expect(await listUsableMcpServers({ path, envVars: {}, disabledMcpServers }, access)).toEqual(expected);
	});

	it.each<[string, boolean, string[]]>([
		['leaves command servers out on cloud', true, ['notion', 'metabase']],
		['keeps command servers when self-hosted', false, ['notion', 'metabase', 'postgres']],
	])('%s', async (_case, isCloud, expected) => {
		env.isCloud = isCloud;
		const path = createProject(
			JSON.stringify({
				mcpServers: {
					notion: { type: 'http', url: 'https://mcp.notion.com/mcp' },
					metabase: { transport: 'sse', url: 'https://metabase.example.com/sse' },
					postgres: { command: 'npx', args: ['postgres-mcp'] },
				},
			}),
		);

		expect(await listUsableMcpServers({ path, envVars: {}, disabledMcpServers: [] }, ALL_MCP_ACCESS)).toEqual(
			expected,
		);
	});

	it("resolves the project's variables before reading names and transports", async () => {
		env.isCloud = true;
		const path = createProject(
			'{"mcpServers":{"${TRACKER_NAME}":{"transport":"${TRACKER_TRANSPORT}","url":"https://mcp.linear.app/mcp"}}}',
		);
		const envVars = { TRACKER_NAME: 'linear', TRACKER_TRANSPORT: 'sse' };

		expect(await listUsableMcpServers({ path, envVars, disabledMcpServers: [] }, GROUP_ACCESS)).toEqual(['linear']);
	});

	function createProject(mcpJson: string | null): string {
		const path = createFolder('nao-project-mcp-servers-');
		if (mcpJson !== null) {
			mkdirSync(join(path, 'agent', 'mcps'), { recursive: true });
			writeFileSync(join(path, 'agent', 'mcps', 'mcp.json'), mcpJson);
		}
		return path;
	}
});
