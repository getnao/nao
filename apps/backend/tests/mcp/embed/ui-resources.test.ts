import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it } from 'vitest';

import {
	chooseEmbedView,
	type EmbedView,
	registerNaoMcpApps,
	STORY_APP_URI,
} from '../../../src/mcp/embed/ui-resources';

const EMBED_URL = 'https://app.getnao.io/embed/chart/1?token=t';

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

	it('serves an app shell whose inline script parses', async () => {
		const client = await connectClient('claude-ai', 'https://example.com/mcp');

		const { contents } = await client.readResource({ uri: STORY_APP_URI });
		const html = 'text' in contents[0] ? contents[0].text : '';
		const inlineScript = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? '';

		expect(inlineScript).toContain('var chooseEmbedView =');
		expect(() => new Function(inlineScript)).not.toThrow();
	});
});

describe('chooseEmbedView', () => {
	it.each<[string, string[] | undefined, boolean, EmbedView]>([
		['host allows the nao origin', ['https://app.getnao.io'], true, 'frame'],
		['host allows a wildcard over nao', ['https://*.getnao.io'], true, 'frame'],
		['host allows other origins only', ['https://other.example.com'], true, 'blob'],
		['host allows other origins and there is no blob', ['https://other.example.com'], false, 'none'],
		['host reports no frame domains', undefined, true, 'blob'],
		['host reports no frame domains and there is no blob', undefined, false, 'frame'],
	])('%s', (_case, frameDomains, hasBlob, expected) => {
		const hostCapabilities = frameDomains ? { sandbox: { csp: { frameDomains } } } : {};

		expect(chooseEmbedView(EMBED_URL, hasBlob, hostCapabilities)).toBe(expected);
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
