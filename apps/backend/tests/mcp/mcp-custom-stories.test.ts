import '../../src/env';

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { registerAssetTools } from '../../src/mcp/tools/asset-tools';
import { registerContextLayerTools } from '../../src/mcp/tools/context-layer';
import * as chatQueries from '../../src/queries/chat.queries';
import * as storyFileQueries from '../../src/queries/story-file.queries';
import { listStoryQueries } from '../../src/queries/story-query.queries';
import {
	getCustomStoryQueryData,
	getStandaloneCustomStoryQueryData,
	getStoredCustomStoryQueryData,
} from '../../src/services/custom-story';
import { CustomStoryQueryNotAllowedError } from '../../src/services/custom-story-query-access';
import { acquireStoryEditLock } from '../../src/services/story-edit-lock.service';
import { buildQueryPart } from '../../src/utils/chat-message-story';
import { createMcpContext, FakeMcpServer } from '../helpers/fake-mcp-server';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const buildErrors = vi.hoisted(() => ({ current: [] as string[] }));
vi.mock('../../src/services/story-app-build', () => ({
	buildStoryApp: async () =>
		buildErrors.current.length > 0
			? { ok: false, errors: buildErrors.current }
			: { ok: true, app: { kind: 'react', bundle: 'bundle' }, entry: 'app.jsx' },
}));

const checkCustomStoryRender = vi.hoisted(() => vi.fn<() => Promise<string[]>>());
vi.mock('../../src/services/story-errors', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/story-errors')>()),
	checkCustomStoryRender,
}));

const APP_FILES = [
	{ path: 'nao.json', content: '{ "entry": "app.jsx" }' },
	{ path: 'app.jsx', content: 'export default function App() { return null; }' },
];

const UNTRACED_APP_FILES = [
	{ path: 'nao.json', content: '{ "entry": "app.jsx" }' },
	{
		path: 'app.jsx',
		content: [
			'import { BarChart } from "@nao/story-kit";',
			'export default function App() {',
			'  return <BarChart title="Revenue" data={[]} />;',
			'}',
		].join('\n'),
	},
];

const LATER_ROWS = { columns: ['value'], data: [{ value: 2 }] };
const LOGO_ROWS = { columns: ['logo'], data: [{ logo: 'https://elsewhere.example/logo.png' }] };

const server = new FakeMcpServer();
const context = createMcpContext({ storyCreationEnabled: true, customStoryCreationEnabled: true });
registerContextLayerTools(server.asMcpServer(), context, []);
registerAssetTools(server.asMcpServer(), context);

describe('MCP custom stories through create_story and update_story', () => {
	beforeAll(async () => {
		await db.insert(s.user).values([
			{ id: 'user-1', name: 'User', email: 'user@example.com' },
			{ id: 'user-2', name: 'Other', email: 'other@example.com' },
		]);
		await db.insert(s.project).values({ id: 'project-1', name: 'Project', type: 'local', path: '/tmp/project' });
		await db.insert(s.chat).values([
			{ id: 'chat-1', projectId: 'project-1', userId: 'user-1', title: 'Chat' },
			{ id: 'chat-2', projectId: 'project-1', userId: 'user-2', title: 'Other chat' },
			{ id: 'chat-3', projectId: 'project-1', userId: 'user-1', title: 'Later question' },
		]);
		await chatQueries.upsertMessage({
			chatId: 'chat-3',
			role: 'assistant',
			parts: [
				buildQueryPart('query_later', { sqlQuery: 'SELECT 2 AS value' }, LATER_ROWS),
				buildQueryPart('query_logo', { sqlQuery: 'SELECT logo' }, LOGO_ROWS),
			],
		});
	});

	beforeEach(async () => {
		buildErrors.current = [];
		checkCustomStoryRender.mockResolvedValue([]);
		await db.delete(s.story);
	});

	it('returns the errors readers will see in a published custom story', async () => {
		checkCustomStoryRender.mockResolvedValue([
			"Runtime error: Cannot read properties of undefined (reading 'map')",
		]);

		const result = await server.call('create_story', {
			format: 'custom',
			chat_id: 'chat-1',
			title: 'Crashing App',
			files: APP_FILES,
		});

		expect(result.structuredContent).toMatchObject({
			version: 1,
			renderErrors: ["Runtime error: Cannot read properties of undefined (reading 'map')"],
		});
	});

	it('returns the columns a classic story chart uses that its query does not return', async () => {
		const result = await server.call('create_story', {
			chat_id: 'chat-1',
			title: 'Classic Revenue',
			content:
				'<chart query_id="query_rev" chart_type="bar" x_axis_key="month" data_key="revnue" title="Revenue" />',
			query_data: { query_rev: { columns: ['month', 'revenue'], data: [{ month: 'Jan', revenue: 10 }] } },
		});

		expect(result.structuredContent).toMatchObject({
			renderErrors: [
				'Chart "Revenue" uses "revnue", which query "query_rev" does not return. Its columns: month, revenue.',
			],
		});
	});

	it('returns the query ids of a standalone classic story that no query returned', async () => {
		const result = await server.call('create_story', {
			title: 'Standalone Revenue',
			content: '<chart query_id="query_unknown" chart_type="bar" x_axis_key="month" data_key="revenue" />',
		});

		expect(result.structuredContent).toMatchObject({
			templateWarnings: [
				'Story references query_id "query_unknown", which is not the query_id of any execute_sql or ask_nao result. Use the exact query_id one of them returned; a chart/table/map block with an unknown query_id renders empty.',
			],
		});
	});

	it('creates and publishes a custom story, returning only its link', async () => {
		const result = await server.call('create_story', {
			format: 'custom',
			chat_id: 'chat-1',
			title: 'Revenue App',
			files: APP_FILES,
		});

		expect(result.isError).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ title: 'Revenue App', format: 'custom', version: 1 });
		expect(result.structuredContent).not.toHaveProperty('embedUrl');
		const [story] = await db.select().from(s.story);
		expect(story).toMatchObject({ chatId: 'chat-1', slug: 'revenue-app', format: 'custom' });
		expect(await db.select().from(s.storyFolderItem)).toHaveLength(1);
	});

	it('returns the starter app as an unpublished draft when no files are given', async () => {
		const result = await server.call('create_story', { format: 'custom', chat_id: 'chat-1', title: 'Starter' });

		expect(result.structuredContent).toMatchObject({ version: 0 });
		const sourceFiles = (result.structuredContent?.sourceFiles ?? []) as { path: string }[];
		expect(sourceFiles.map((file) => file.path)).toEqual(expect.arrayContaining(['nao.json', 'app.jsx']));
		expect(await db.select().from(s.storyVersion)).toHaveLength(0);
	});

	it('gets an unpublished custom story draft by id', async () => {
		const created = await server.call('create_story', {
			format: 'custom',
			chat_id: 'chat-1',
			title: 'Draft Lookup',
		});
		const storyId = created.structuredContent?.id as string;

		const result = await server.call('get_story', { story_id: storyId });

		expect(result.isError).toBeUndefined();
		expect(result.structuredContent).toMatchObject({
			id: storyId,
			title: 'Draft Lookup',
			format: 'custom',
			version: 0,
		});
		const sourceFiles = (result.structuredContent?.sourceFiles ?? []) as { path: string }[];
		expect(sourceFiles.map((file) => file.path)).toEqual(expect.arrayContaining(['nao.json', 'app.jsx']));
	});

	it('keeps a draft that does not build, then publishes it once update_story fixes it', async () => {
		buildErrors.current = ['app.jsx: Unexpected token'];
		const created = await server.call('create_story', {
			format: 'custom',
			chat_id: 'chat-1',
			title: 'Broken',
			files: APP_FILES,
		});
		expect(created.structuredContent).toMatchObject({ version: 0, buildErrors: ['app.jsx: Unexpected token'] });

		buildErrors.current = [];
		const storyId = created.structuredContent?.id as string;
		const updated = await server.call('update_story', {
			story_id: storyId,
			files: [{ path: 'app.jsx', content: 'export default function App() { return 1; }' }],
		});

		expect(updated.structuredContent).toMatchObject({ id: storyId, version: 1 });
		expect(updated.structuredContent).not.toHaveProperty('buildErrors');
	});

	it('deletes files from the draft and refuses paths that are not in it', async () => {
		const created = await server.call('create_story', {
			format: 'custom',
			chat_id: 'chat-1',
			title: 'Cleanup',
			files: [...APP_FILES, { path: 'old.jsx', content: 'export const old = 1;' }],
		});
		const storyId = created.structuredContent?.id as string;

		const missing = await server.call('update_story', { story_id: storyId, delete_paths: ['nope.jsx'] });
		expect(missing.isError).toBe(true);

		await server.call('update_story', { story_id: storyId, delete_paths: ['old.jsx'] });
		const draft = await storyFileQueries.listDraftFiles(storyId);
		expect(draft.map((file) => file.path)).toEqual(['app.jsx', 'nao.json']);
	});

	it("refuses another user's chat and story", async () => {
		const created = await server.call('create_story', {
			format: 'custom',
			chat_id: 'chat-2',
			title: 'Theirs',
			files: APP_FILES,
		});
		expect(created.isError).toBe(true);

		await db
			.insert(s.story)
			.values({ id: 'story-2', chatId: 'chat-2', slug: 'theirs', title: 'Theirs', format: 'custom' });
		const updated = await server.call('update_story', { story_id: 'story-2', files: APP_FILES });
		expect(updated.isError).toBe(true);

		const own = await server.call('create_story', { format: 'custom', title: 'Mine', files: APP_FILES });
		const fromTheirChat = await server.call('update_story', {
			story_id: own.structuredContent?.id as string,
			chat_id: 'chat-2',
			files: [{ path: 'data.js', content: 'export const id = "query_later";' }],
		});
		expect(fromTheirChat.isError).toBe(true);
	});

	it('refuses a title already used in the chat', async () => {
		await server.call('create_story', { format: 'custom', chat_id: 'chat-1', title: 'Twice', files: APP_FILES });
		const second = await server.call('create_story', {
			format: 'custom',
			chat_id: 'chat-1',
			title: 'Twice',
			files: APP_FILES,
		});

		expect(second.isError).toBe(true);
	});

	it('keeps classic and custom inputs apart', async () => {
		const customWithContent = await server.call('create_story', {
			format: 'custom',
			chat_id: 'chat-1',
			title: 'Mixed',
			content: '# Mixed',
		});
		expect(customWithContent.isError).toBe(true);

		const created = await server.call('create_story', {
			format: 'custom',
			chat_id: 'chat-1',
			title: 'App',
			files: APP_FILES,
		});
		const storyId = created.structuredContent?.id as string;
		const updateWithContent = await server.call('update_story', { story_id: storyId, content: '# Not markdown' });
		expect(updateWithContent.isError).toBe(true);
	});

	it('creates a standalone custom story without a chat, with the rows passed in `query_data`', async () => {
		const queryRows = { columns: ['value'], data: [{ value: 1 }] };
		const result = await server.call('create_story', {
			format: 'custom',
			title: 'No chat',
			files: [...APP_FILES, { path: 'data.js', content: 'export const id = "query_revenue";' }],
			query_data: { query_revenue: queryRows },
		});

		expect(result.isError).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ title: 'No chat', format: 'custom', version: 1 });
		const [story] = await db.select().from(s.story);
		expect(story).toMatchObject({ chatId: null, projectId: 'project-1', userId: 'user-1', slug: 'no-chat' });
		const [cache] = await db.select().from(s.storyDataCache);
		expect(cache).toMatchObject({ storyId: story.id, queryData: { query_revenue: queryRows } });
		expect(await db.select().from(s.storyFolderItem)).toHaveLength(1);
	});

	it('updates a standalone custom story as a new version', async () => {
		const created = await server.call('create_story', { format: 'custom', title: 'No chat', files: APP_FILES });
		const storyId = (created.structuredContent as { id: string }).id;

		const result = await server.call('update_story', {
			story_id: storyId,
			files: [{ path: 'app.jsx', content: 'export default function App() { return "v2"; }' }],
		});

		expect(result.isError).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ id: storyId, version: 2 });
	});

	it('leaves a classic story alone while someone else edits it', async () => {
		const created = await server.call('create_story', { chat_id: 'chat-1', title: 'Classic', content: '# First' });
		expect(created.isError).toBeUndefined();
		const storyId = created.structuredContent?.id as string;
		await acquireStoryEditLock(storyId, { userId: 'user-2', chatId: null });

		const result = await server.call('update_story', { story_id: storyId, title: 'Renamed', content: '# Second' });

		expect(result.isError).toBe(true);
		expect(await db.select({ code: s.storyVersion.code }).from(s.storyVersion)).toEqual([{ code: '# First' }]);
		expect(await db.select({ title: s.story.title }).from(s.story)).toEqual([{ title: 'Classic' }]);
	});

	it('keeps the SQL of an MCP query read by a custom story attached to a chat', async () => {
		await seedMcpQuery('query_mcp_attached', { sql_query: 'SELECT 1 AS value', database_id: 'warehouse' });
		const created = await server.call('create_story', {
			format: 'custom',
			chat_id: 'chat-1',
			title: 'Attached',
			files: APP_FILES,
		});
		const storyId = (created.structuredContent as { id: string }).id;

		const result = await server.call('update_story', {
			story_id: storyId,
			files: [{ path: 'data.js', content: 'export const id = "query_mcp_attached";' }],
		});

		expect(result.isError).toBeUndefined();
		expect(await listStoryQueries(storyId)).toEqual({
			query_mcp_attached: { sqlQuery: 'SELECT 1 AS value', databaseId: 'warehouse', adminMode: false },
		});
	});

	it('warns on publish about a chart no query is tied to', async () => {
		const result = await server.call('create_story', {
			format: 'custom',
			chat_id: 'chat-1',
			title: 'Untraced',
			files: UNTRACED_APP_FILES,
		});

		expect(result.structuredContent).toMatchObject({ version: 1 });
		expect(result.structuredContent?.queryIdWarnings).toEqual([expect.stringContaining('app.jsx:3: <BarChart>')]);
	});

	it('validates a new story without saving it', async () => {
		buildErrors.current = ['app.jsx: Unexpected token'];

		const result = await server.call('validate_story', { files: UNTRACED_APP_FILES });

		expect(result.isError).toBeUndefined();
		expect(result.structuredContent).toEqual({
			buildErrors: ['app.jsx: Unexpected token'],
			queryIdWarnings: [expect.stringContaining('<BarChart>')],
		});
		expect(await db.select().from(s.story)).toHaveLength(0);
	});

	it('validates changes to a draft without writing them', async () => {
		const created = await server.call('create_story', {
			format: 'custom',
			chat_id: 'chat-1',
			title: 'Checked',
			files: [...UNTRACED_APP_FILES, { path: 'data.js', content: 'export const id = 1;' }],
		});
		const storyId = created.structuredContent?.id as string;
		const draftBefore = await storyFileQueries.listDraftFiles(storyId);

		const result = await server.call('validate_story', { story_id: storyId, delete_paths: ['data.js'] });

		expect(result.structuredContent).toEqual({
			buildErrors: [],
			queryIdWarnings: [expect.stringContaining('app.jsx:3: <BarChart>')],
		});
		expect(await storyFileQueries.listDraftFiles(storyId)).toEqual(draftBefore);
		expect(await db.select().from(s.storyVersion)).toHaveLength(1);
	});

	it('validates the images named by the rows a new standalone story would save', async () => {
		const result = await server.call('validate_story', {
			files: [
				{ path: 'nao.json', content: '{ "entry": "app.jsx" }' },
				{
					path: 'app.jsx',
					content: [
						'import { Image, useQueryData } from "@nao/story-kit";',
						'export default function App() {',
						'  const { data } = useQueryData("query_logos");',
						'  return data && <Image src={data[0].logo} />;',
						'}',
					].join('\n'),
				},
			],
			query_data: { query_logos: { columns: ['logo'], data: [{ logo: 'https://elsewhere.example/logo.png' }] } },
		});

		expect(result.structuredContent?.buildErrors).toEqual([
			expect.stringContaining('(https://elsewhere.example/logo.png)'),
		]);
	});

	it.each([
		{ kind: 'attached to a chat', chatId: 'chat-1' },
		{ kind: 'standalone', chatId: undefined },
	])('validates the images named by the rows another chat would add to a story $kind', async ({ chatId }) => {
		const created = await server.call('create_story', {
			format: 'custom',
			chat_id: chatId,
			title: 'Logos',
			files: APP_FILES,
		});

		const result = await server.call('validate_story', {
			story_id: created.structuredContent?.id,
			chat_id: 'chat-3',
			files: [
				{
					path: 'app.jsx',
					content: [
						'import { Image, useQueryData } from "@nao/story-kit";',
						'export default function App() {',
						'  const { data } = useQueryData("query_logo");',
						'  return data && <Image src={data[0].logo} />;',
						'}',
					].join('\n'),
				},
			],
		});

		expect(result.structuredContent?.buildErrors).toEqual([
			expect.stringContaining('(https://elsewhere.example/logo.png)'),
		]);
	});

	it.each([
		{ name: 'story', input: { story_id: 'story-2', files: APP_FILES } },
		{ name: 'chat', input: { chat_id: 'chat-2', files: APP_FILES } },
	])("refuses to validate with another user's $name", async ({ input }) => {
		await db
			.insert(s.story)
			.values({ id: 'story-2', chatId: 'chat-2', slug: 'theirs', title: 'Theirs', format: 'custom' });

		const result = await server.call('validate_story', input);

		expect(result.isError).toBe(true);
	});

	it('adds a query another chat ran to a custom story attached to a chat', async () => {
		const created = await server.call('create_story', {
			format: 'custom',
			chat_id: 'chat-1',
			title: 'Grows',
			files: APP_FILES,
		});
		const storyId = created.structuredContent?.id as string;

		const result = await server.call('update_story', {
			story_id: storyId,
			chat_id: 'chat-3',
			files: [{ path: 'data.js', content: 'export const id = "query_later";' }],
		});

		expect(result.structuredContent).toMatchObject({ id: storyId, version: 2 });
		expect(await getCustomStoryQueryData('chat-1', 'grows', 'query_later')).toEqual(LATER_ROWS);
	});

	it('adds a query another chat ran to a standalone custom story and drops the one it no longer reads', async () => {
		const created = await server.call('create_story', {
			format: 'custom',
			title: 'Standalone grows',
			files: [...APP_FILES, { path: 'data.js', content: 'export const id = "query_first";' }],
			query_data: { query_first: { columns: ['value'], data: [{ value: 1 }] } },
		});
		const storyId = created.structuredContent?.id as string;

		const result = await server.call('update_story', {
			story_id: storyId,
			chat_id: 'chat-3',
			files: [{ path: 'data.js', content: 'export const id = "query_later";' }],
		});

		expect(result.structuredContent).toMatchObject({ id: storyId, version: 2 });
		expect(await getStandaloneCustomStoryQueryData(storyId, 'query_later')).toEqual(LATER_ROWS);
		expect(await listStoryQueries(storyId)).toEqual({
			query_later: { sqlQuery: 'SELECT 2 AS value', adminMode: false },
		});
		await expect(getStandaloneCustomStoryQueryData(storyId, 'query_first')).rejects.toThrow(
			CustomStoryQueryNotAllowedError,
		);
		expect(await getStoredCustomStoryQueryData(storyId, 'query_later')).toEqual(LATER_ROWS);
		await expect(getStoredCustomStoryQueryData(storyId, 'query_first')).rejects.toThrow(
			CustomStoryQueryNotAllowedError,
		);
	});

	it('refuses `query_data` for a custom story attached to a chat', async () => {
		const result = await server.call('create_story', {
			format: 'custom',
			chat_id: 'chat-1',
			title: 'In chat',
			files: APP_FILES,
			query_data: { query_revenue: { columns: ['value'], data: [] } },
		});

		expect(result.isError).toBe(true);
		expect(await db.select().from(s.story)).toHaveLength(0);
	});
});

async function seedMcpQuery(queryId: string, toolInput: Record<string, unknown>) {
	const callLogId = `${queryId}-call`;
	await db.insert(s.mcpCallLog).values({
		id: callLogId,
		projectId: 'project-1',
		userId: 'user-1',
		toolName: 'execute_sql',
		success: true,
		toolInput,
	});
	await db.insert(s.mcpQueryData).values({
		queryId,
		callLogId,
		projectId: 'project-1',
		columns: ['value'],
		data: [{ value: 1 }],
		expiresAt: new Date(Date.now() + 60_000),
	});
}
