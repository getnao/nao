import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import zodV3 from 'zod/v3';

vi.mock('../../../src/queries/mcp-endpoint.queries', () => ({
	insertMcpCallLog: vi.fn().mockResolvedValue(undefined),
}));

import { jsonToolResult, READ_ONLY_TOOL, registerMcpTool } from '../../../src/mcp/tools/register-mcp-tool';
import { insertMcpCallLog } from '../../../src/queries/mcp-endpoint.queries';
import { createMcpContext } from '../../helpers/fake-mcp-server';

const DRAFT_2020_12 = 'https://json-schema.org/draft/2020-12/schema';

let client: Client | undefined;

afterEach(async () => {
	await client?.close();
	client = undefined;
	vi.clearAllMocks();
});

describe('registerMcpTool', () => {
	it.each([
		{ label: 'a zod 4 shape', inputSchema: { limit: z.number().default(10) } },
		{ label: 'a zod 4 object', inputSchema: z.object({ limit: z.number().default(10) }) },
		{ label: 'a zod 3 shape', inputSchema: { limit: zodV3.number().default(10) } },
		{ label: 'a zod 3 object', inputSchema: zodV3.object({ limit: zodV3.number().default(10) }) },
	])('lists and validates tools declared with $label', async ({ inputSchema }) => {
		const handler = vi.fn(async (input: Record<string, unknown>) => jsonToolResult(input));
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerMcpTool(server, createMcpContext(), {
			name: 'count_rows',
			description: 'Counts rows.',
			inputSchema,
			outputSchema: { limit: zodV3.number() },
			handler,
		});
		await connect(server);

		const [tool] = (await client!.listTools()).tools;
		const result = await client!.callTool({ name: 'count_rows', arguments: {} });

		expect(tool.inputSchema.properties).toHaveProperty('limit.type', 'number');
		expect(tool.outputSchema?.properties).toHaveProperty('limit.type', 'number');
		expect([undefined, DRAFT_2020_12]).toContain(tool.inputSchema.$schema);
		expect([undefined, DRAFT_2020_12]).toContain(tool.outputSchema?.$schema);
		expect(handler).toHaveBeenCalledWith({ limit: 10 }, expect.anything(), expect.any(String));
		expect(result.structuredContent).toEqual({ limit: 10 });
	});

	it('passes the arguments, not the request context, to a tool without an input schema', async () => {
		const handler = vi.fn(async () => jsonToolResult({}));
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerMcpTool(server, createMcpContext(), { name: 'ping', description: 'Pings.', handler });
		await connect(server);

		await client!.callTool({ name: 'ping', arguments: {} });

		expect(handler).toHaveBeenCalledWith({}, expect.anything(), expect.any(String));
	});

	it('stores a trimmed intent capped at 1000 characters in the MCP call log', async () => {
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerMcpTool(server, createMcpContext(), {
			name: 'read_context',
			inputSchema: zodV3.object({ intent: zodV3.string().optional() }),
			handler: async () => jsonToolResult({ ok: true }),
		});
		await connect(server);

		await client!.callTool({
			name: 'read_context',
			arguments: { intent: `  ${'q'.repeat(1005)}  ` },
		});

		expect(insertMcpCallLog).toHaveBeenCalledWith(expect.objectContaining({ intent: 'q'.repeat(1000) }));
	});

	it('stores null when the MCP call has no intent', async () => {
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerMcpTool(server, createMcpContext(), {
			name: 'read_context',
			handler: async () => jsonToolResult({ ok: true }),
		});
		await connect(server);

		await client!.callTool({ name: 'read_context', arguments: {} });

		expect(insertMcpCallLog).toHaveBeenCalledWith(expect.objectContaining({ intent: null }));
	});

	it.each([
		{ label: 'its annotations', annotations: READ_ONLY_TOOL, expected: { readOnlyHint: true } },
		{ label: 'no annotations', annotations: undefined, expected: undefined },
	])('lists a tool with $label', async ({ annotations, expected }) => {
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerMcpTool(server, createMcpContext(), {
			name: 'ping',
			description: 'Pings.',
			annotations,
			handler: async () => jsonToolResult({}),
		});
		await connect(server);

		const [tool] = (await client!.listTools()).tools;

		expect(tool.annotations).toEqual(expected);
	});
});

async function connect(server: McpServer): Promise<void> {
	client = new Client({ name: 'test-client', version: '0.0.0' });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
}
