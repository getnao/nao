import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it } from 'vitest';

import { registerNaoMcpApps, STORY_APP_URI } from '../../../src/mcp/embed/ui-resources';

const connections: { client: Client; server: McpServer }[] = [];

afterEach(async () => {
	await Promise.all(connections.splice(0).flatMap(({ client, server }) => [client.close(), server.close()]));
});

describe('registerNaoMcpApps', () => {
	it('derives the Claude sandbox host from the connector URL the client added', async () => {
		const client = await connectClient('claude-ai', 'https://example.com/mcp');

		const { contents } = await client.readResource({ uri: STORY_APP_URI });

		expect(contents[0]._meta?.ui).toMatchObject({
			domain: 'c3d80a4ed901ee05b21755a88273b4a4.claudemcpcontent.com',
		});
	});
});

async function connectClient(clientName: string, connectorUrl: string): Promise<Client> {
	const server = new McpServer({ name: 'test', version: '0.0.0' }, { capabilities: { resources: {} } });
	registerNaoMcpApps(server, connectorUrl);
	const client = new Client({ name: clientName, version: '0.0.0' });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	connections.push({ client, server });
	return client;
}
