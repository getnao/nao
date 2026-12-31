import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import zodV3 from 'zod/v3';

vi.mock('../../../src/queries/mcp-endpoint.queries', () => ({
	insertMcpCallLog: vi.fn().mockResolvedValue(undefined),
}));

import { jsonToolResult, NAO_DATA_READ_ONLY_TOOL, registerMcpTool } from '../../../src/mcp/tools/register-mcp-tool';
import { createMcpContext } from '../../helpers/fake-mcp-server';

const DRAFT_2020_12 = 'https://json-schema.org/draft/2020-12/schema';

let client: Client | undefined;

afterEach(async () => {
	await client?.close();
	client = undefined;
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
			title: 'Count Rows',
			description: 'Counts rows.',
			inputSchema,
			outputSchema: { limit: zodV3.number() },
			annotations: NAO_DATA_READ_ONLY_TOOL,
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

	it('lists and validates zod 3 tuples in a tool result', async () => {
		const column = zodV3.string();
		const output = { sums: [['amount', 10]], columns: ['amount'] };
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerMcpTool(server, createMcpContext(), {
			name: 'sum_columns',
			title: 'Sum Columns',
			description: 'Sums numeric columns.',
			outputSchema: {
				sums: zodV3.array(zodV3.tuple([column, zodV3.number()])),
				columns: zodV3.array(column),
			},
			annotations: NAO_DATA_READ_ONLY_TOOL,
			handler: async () => jsonToolResult(output),
		});
		await connect(server);

		await client!.listTools();
		const result = await client!.callTool({ name: 'sum_columns', arguments: {} });

		expect(result.structuredContent).toEqual(output);
	});

	it('passes the arguments, not the request context, to a tool without an input schema', async () => {
		const handler = vi.fn(async () => jsonToolResult({}));
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerMcpTool(server, createMcpContext(), {
			name: 'ping',
			title: 'Ping',
			description: 'Pings.',
			annotations: NAO_DATA_READ_ONLY_TOOL,
			handler,
		});
		await connect(server);

		await client!.callTool({ name: 'ping', arguments: {} });

		expect(handler).toHaveBeenCalledWith({}, expect.anything(), expect.any(String));
	});

	it('returns a safe actionable message for an unexpected tool error', async () => {
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerMcpTool(server, createMcpContext(), {
			name: 'count_rows',
			title: 'Count Rows',
			description: 'Counts rows.',
			annotations: NAO_DATA_READ_ONLY_TOOL,
			handler: async () => {
				throw new Error('private database details');
			},
		});
		await connect(server);

		const result = await client!.callTool({ name: 'count_rows', arguments: {} });

		expect(result).toMatchObject({
			isError: true,
			content: [
				{
					type: 'text',
					text: 'Tool `count_rows` failed. Reason: nao encountered an unexpected error. Action: Check the input values and your access, then try again.',
				},
			],
		});
		expect(JSON.stringify(result)).not.toContain('private database details');
	});

	it('lists a tool with its annotations', async () => {
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerMcpTool(server, createMcpContext(), {
			name: 'ping',
			title: 'Ping',
			description: 'Pings.',
			annotations: NAO_DATA_READ_ONLY_TOOL,
			handler: async () => jsonToolResult({}),
		});
		await connect(server);

		const [tool] = (await client!.listTools()).tools;

		expect(tool.annotations).toEqual(NAO_DATA_READ_ONLY_TOOL);
	});
});

async function connect(server: McpServer): Promise<void> {
	client = new Client({ name: 'test-client', version: '0.0.0' });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
}
