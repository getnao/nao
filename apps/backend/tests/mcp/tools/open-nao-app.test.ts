import '../../../src/env';

import { beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../../src/db/abstractSchema';
import { db } from '../../../src/db/db';
import { registerOpenNaoAppTool } from '../../../src/mcp/tools/open-nao-app';
import { exchangeMcpAppEntryCode, resolveMcpAppSession } from '../../../src/services/mcp-app-session.service';
import { createMcpContext, FakeMcpServer } from '../../helpers/fake-mcp-server';

vi.mock('../../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});
vi.mock('../../../src/queries/project.queries', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getUserRoleInProject: async () => 'user',
}));
vi.mock('../../../src/queries/mcp-endpoint.queries', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getMcpEndpointSettings: async () => ({ enabled: true }),
}));

const server = new FakeMcpServer();
registerOpenNaoAppTool(server.asMcpServer(), createMcpContext());

describe('open_nao_app', () => {
	beforeAll(async () => {
		await db.insert(s.user).values([
			{ id: 'user-1', name: 'Reader', email: 'reader@example.com' },
			{ id: 'user-2', name: 'Owner', email: 'owner@example.com' },
		]);
		await db.insert(s.project).values({ id: 'project-1', name: 'Project', type: 'local', path: '/tmp/project' });
		await db.insert(s.chat).values({ id: 'chat-2', projectId: 'project-1', userId: 'user-2', title: 'Chat' });
		await db.insert(s.story).values([
			{ id: 'own-story', projectId: 'project-1', userId: 'user-1', slug: 'own', title: 'Own' },
			{ id: 'private-story', chatId: 'chat-2', slug: 'private', title: 'Private' },
		]);
		await db.insert(s.storyVersion).values(
			['own-story', 'private-story'].map((storyId) => ({
				storyId,
				version: 1,
				code: `# ${storyId}`,
				action: 'create' as const,
				source: 'user' as const,
			})),
		);
	});

	it('links to the story page with a code that opens a session on the connector project only', async () => {
		const result = await server.call('open_nao_app', { storyId: 'own-story' });
		const url = new URL(String(result.structuredContent?.url));
		const code = new URLSearchParams(url.hash.slice(1)).get('code') ?? '';

		const grant = await exchangeMcpAppEntryCode(code);

		expect(url.pathname).toBe('/app-view/stories/own-story');
		expect(url.search).toBe('');
		expect(JSON.stringify(result.content)).not.toContain(code);
		expect(await resolveMcpAppSession(`Bearer ${grant?.token}`)).toMatchObject({
			user: { id: 'user-1' },
			projectId: 'project-1',
		});
	});

	it('refuses a story the user cannot read', async () => {
		const result = await server.call('open_nao_app', { storyId: 'private-story' });

		expect(result).toMatchObject({ isError: true, content: [{ text: 'Story not found: private-story' }] });
		expect(result.structuredContent).toBeUndefined();
	});
});
