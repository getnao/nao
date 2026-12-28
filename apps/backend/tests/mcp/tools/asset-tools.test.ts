import '../../../src/env';

import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../../src/db/abstractSchema';
import { db } from '../../../src/db/db';
import { registerAssetTools } from '../../../src/mcp/tools/asset-tools';
import { createMcpContext, FakeMcpServer } from '../../helpers/fake-mcp-server';

vi.mock('../../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const warehouseAccess = vi.hoisted(() => ({ isRestricted: false }));
vi.mock('../../../src/services/user-group-context-access.service', async (importOriginal) => ({
	...(await importOriginal<object>()),
	hasEffectiveWarehouseRestrictions: async () => warehouseAccess.isRestricted,
}));

const server = new FakeMcpServer();
registerAssetTools(server.asMcpServer(), createMcpContext());

describe('MCP story tools on stories shared with the user', () => {
	beforeAll(async () => {
		await db.insert(s.user).values([
			{ id: 'user-1', name: 'Reader', email: 'reader@example.com' },
			{ id: 'user-2', name: 'Owner', email: 'owner@example.com' },
		]);
		await db.insert(s.project).values({ id: 'project-1', name: 'Project', type: 'local', path: '/tmp/project' });
		await db.insert(s.chat).values({ id: 'chat-2', projectId: 'project-1', userId: 'user-2', title: 'Chat' });
		await db.insert(s.story).values([
			{ id: 'own-story', projectId: 'project-1', userId: 'user-1', slug: 'own', title: 'Own' },
			{ id: 'shared-story', chatId: 'chat-2', slug: 'shared', title: 'Shared' },
			{ id: 'private-story', chatId: 'chat-2', slug: 'private', title: 'Private' },
		]);
		await db.insert(s.storyVersion).values(
			['own-story', 'shared-story', 'private-story'].map((storyId) => ({
				storyId,
				version: 1,
				code: `# ${storyId}`,
				action: 'create' as const,
				source: 'user' as const,
			})),
		);
		await db.insert(s.sharedStory).values([
			{
				id: 'share-1',
				storyId: 'shared-story',
				projectId: 'project-1',
				userId: 'user-2',
				visibility: 'specific',
			},
			{ id: 'own-share', storyId: 'own-story', projectId: 'project-1', userId: 'user-1', visibility: 'project' },
		]);
		await db.insert(s.sharedStoryAccess).values({ sharedStoryId: 'share-1', userId: 'user-1' });
	});

	afterEach(() => {
		warehouseAccess.isRestricted = false;
	});

	it('lists own and shared stories, but not the ones nobody shared', async () => {
		const result = await server.call('list_stories', { limit: 20, archived: false });

		const stories = (result.structuredContent?.stories ?? []) as { id: string; access: string }[];
		expect(stories.map(({ id, access }) => ({ id, access }))).toEqual(
			expect.arrayContaining([
				{ id: 'own-story', access: 'own' },
				{ id: 'shared-story', access: 'shared' },
			]),
		);
		expect(stories).toHaveLength(2);
	});

	it.each([
		['its story id', 'shared-story'],
		['its legacy share id', 'share-1'],
	])('gets a shared story by %s, with its markdown', async (_, storyId) => {
		const result = await server.call('get_story', { story_id: storyId });

		expect(result.isError).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ id: 'shared-story', code: '# shared-story', version: 1 });
		expect(JSON.stringify(result)).not.toContain('<html');
	});

	it('refuses a story nobody shared with the user', async () => {
		const result = await server.call('get_story', { story_id: 'private-story' });

		expect(result.isError).toBe(true);
		expect(result.content[0]).toMatchObject({
			text: 'Tool `get_story` failed. Reason: Story not found: private-story Action: Check the story ID and your access to the story, then try again.',
		});
	});

	it('gives a viewer with restricted warehouse access no shared story, since it holds the owner rows', async () => {
		warehouseAccess.isRestricted = true;

		const listed = await server.call('list_stories', { limit: 20, archived: false });
		const fetched = await server.call('get_story', { story_id: 'shared-story' });

		expect(listed.structuredContent?.stories).toEqual([expect.objectContaining({ id: 'own-story' })]);
		expect(fetched.isError).toBe(true);
	});

	it('keeps a shared story read-only', async () => {
		const result = await server.call('archive_story', { story_id: 'shared-story' });

		expect(result.isError).toBe(true);
		const [story] = await db
			.select({ archivedAt: s.story.archivedAt })
			.from(s.story)
			.where(eq(s.story.id, 'shared-story'));
		expect(story.archivedAt).toBeNull();
	});

	it('restores an archived story of the user, but not one only shared with them', async () => {
		await db.update(s.story).set({ archivedAt: new Date() }).execute();

		const own = await server.call('unarchive_story', { story_id: 'own-story' });
		const shared = await server.call('unarchive_story', { story_id: 'shared-story' });

		const stories = await db.select({ id: s.story.id, archivedAt: s.story.archivedAt }).from(s.story);
		await db.update(s.story).set({ archivedAt: null }).execute();
		expect(own.structuredContent).toEqual({ id: 'own-story', archived: false });
		expect(shared.isError).toBe(true);
		expect(stories).toEqual(
			expect.arrayContaining([
				{ id: 'own-story', archivedAt: null },
				{ id: 'shared-story', archivedAt: expect.any(Date) },
			]),
		);
	});
});
