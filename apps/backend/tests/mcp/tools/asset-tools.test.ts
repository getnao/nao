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

const customStory = vi.hoisted(() => ({
	version: { storyId: 'custom-story', title: 'Custom', queryIds: ['query-a'] },
	storedRows: { 'query-a': { columns: ['month'], data: [{ month: 'Jan' }] } },
	buildDocument: vi.fn(async () => '<html>Custom story preview</html>'),
}));
vi.mock('../../../src/services/custom-story', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getLatestCustomStoryVersionByStoryId: async () => customStory.version,
	getStoredCustomStoryQueryDataByStoryId: async () => customStory.storedRows,
}));
vi.mock('../../../src/services/custom-story-export', () => ({
	buildCustomStoryDocumentByStoryId: customStory.buildDocument,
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
		expect(result.content[0]).toMatchObject({ text: 'Story not found: private-story' });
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
});

describe('MCP app preview', () => {
	beforeAll(async () => {
		await db.insert(s.story).values({
			id: 'custom-story',
			projectId: 'project-1',
			userId: 'user-1',
			slug: 'custom',
			title: 'Custom',
			format: 'custom',
		});
		await db.insert(s.storyVersion).values({
			storyId: 'custom-story',
			version: 1,
			code: '',
			action: 'create',
			source: 'user',
		});
		await db.insert(s.mcpCallLog).values([
			{ id: 'log-1', projectId: 'project-1', userId: 'user-1', toolName: 'execute_sql', success: true },
			{ id: 'log-2', projectId: 'project-1', userId: 'user-2', toolName: 'execute_sql', success: true },
		]);
		const expiresAt = new Date(Date.now() + 60_000);
		await db.insert(s.mcpQueryData).values(
			[
				['query-own', 'log-1', 'Jan'],
				['query-other', 'log-2', 'Jan'],
				['query-huge', 'log-1', 'x'.repeat(5 * 1024 * 1024)],
			].map(([queryId, callLogId, month]) => ({
				queryId,
				callLogId,
				projectId: 'project-1',
				columns: ['month', 'revenue'],
				data: [{ month, revenue: 10 }],
				expiresAt,
			})),
		);
		await db.insert(s.mcpChartEmbed).values(
			[
				['chart-own', 'query-own'],
				['chart-other', 'query-other'],
				['chart-huge', 'query-huge'],
			].map(([chartEmbedId, queryId]) => ({
				chartEmbedId,
				queryId,
				chartConfig: {
					chartType: 'bar' as const,
					xAxisKey: 'month',
					xAxisType: 'category' as const,
					series: [{ data_key: 'revenue' }],
					title: 'Revenue by month',
				},
			})),
		);
	});

	it.each([
		['an own story', 'story', 'own-story', 'Own'],
		['a story shared with the user', 'story', 'shared-story', 'Shared'],
		["a chart from the user's own query", 'chart', 'chart-own', 'Revenue by month'],
	])('builds the preview of %s', async (_, kind, id, title) => {
		const result = await server.call('get_app_preview', { kind, id });

		expect(result.isError).toBeUndefined();
		expect(result.structuredContent?.html).toEqual(expect.stringContaining(title));
	});

	it("builds a custom story preview from the stored rows and the user's own state", async () => {
		const result = await server.call('get_app_preview', { kind: 'story', id: 'custom-story' });

		expect(result.structuredContent?.html).toBe('<html>Custom story preview</html>');
		expect(customStory.buildDocument).toHaveBeenCalledWith(
			'custom-story',
			customStory.version,
			customStory.storedRows,
			'light',
			{ state: { shared: {}, own: {} } },
		);
	});

	it.each([
		['a story nobody shared with the user', 'story', 'private-story'],
		["a chart built on another member's query", 'chart', 'chart-other'],
		['a chart too large to pass through the host', 'chart', 'chart-huge'],
	])('refuses the preview of %s', async (_, kind, id) => {
		const result = await server.call('get_app_preview', { kind, id });

		expect(result.isError).toBe(true);
		expect(result.structuredContent).toBeUndefined();
	});
});
