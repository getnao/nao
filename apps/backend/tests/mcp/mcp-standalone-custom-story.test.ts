import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	applyCustomStoryDraftChanges: vi.fn(),
	createCustomStoryDraft: vi.fn(),
	getLatestVersionByStoryId: vi.fn(),
	getMcpQueryData: vi.fn(),
	getMcpSqlQueriesByIds: vi.fn(),
	getStandaloneStoryByUserAndSlug: vi.fn(),
	getStoryByChatAndSlug: vi.fn(),
	getStoryById: vi.fn(),
	getStoryDataCacheByStoryId: vi.fn(),
	getStoryProjectId: vi.fn(),
	listDraftFiles: vi.fn(),
	publishCustomStoryDraft: vi.fn(),
	renameStory: vi.fn(),
	resolveChartChatId: vi.fn(),
	upsertStoryDataCacheByStoryId: vi.fn(),
	upsertStoryQueries: vi.fn(),
}));

vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/components/ai/story-kit-guide', () => ({ renderStoryKitGuide: () => '' }));
vi.mock('../../src/queries/story.queries', () => ({
	getLatestVersionByStoryId: mocks.getLatestVersionByStoryId,
	getStandaloneStoryByUserAndSlug: mocks.getStandaloneStoryByUserAndSlug,
	getStoryByChatAndSlug: mocks.getStoryByChatAndSlug,
	getStoryById: mocks.getStoryById,
	getStoryDataCacheByStoryId: mocks.getStoryDataCacheByStoryId,
	getStoryProjectId: mocks.getStoryProjectId,
	renameStory: mocks.renameStory,
	upsertStoryDataCacheByStoryId: mocks.upsertStoryDataCacheByStoryId,
}));
vi.mock('../../src/queries/story-file.queries', () => ({ listDraftFiles: mocks.listDraftFiles }));
vi.mock('../../src/queries/project.queries', () => ({ getAgentSettings: async () => null }));
vi.mock('../../src/queries/mcp-query-data.queries', () => ({
	getMcpQueryData: mocks.getMcpQueryData,
	getMcpSqlQueriesByIds: mocks.getMcpSqlQueriesByIds,
}));
vi.mock('../../src/queries/story-query.queries', () => ({ upsertStoryQueries: mocks.upsertStoryQueries }));
vi.mock('../../src/services/story-edit-lock.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/story-edit-lock.service')>()),
	assertStoryEditable: vi.fn(async () => undefined),
	acquireStoryEditLock: vi.fn(async () => undefined),
	getStoryEditLockState: vi.fn(async () => null),
	releaseStoryEditLock: vi.fn(async () => undefined),
}));
vi.mock('../../src/services/story-folder-move.service', () => ({ fileNewStoryInFolder: vi.fn(async () => true) }));
vi.mock('../../src/services/custom-story-authoring', () => ({
	applyCustomStoryDraftChanges: mocks.applyCustomStoryDraftChanges,
	createCustomStoryDraft: mocks.createCustomStoryDraft,
	publishCustomStoryDraft: mocks.publishCustomStoryDraft,
}));
vi.mock('../../src/mcp/tools/helpers', () => ({
	fetchLatestStoryVersion: vi.fn(),
	resolveChartChatId: mocks.resolveChartChatId,
}));

import {
	createCustomStoryForMcp,
	resolveCustomStory,
	updateCustomStoryForMcp,
} from '../../src/mcp/tools/custom-story-mcp';
import { getStoryEditLockState } from '../../src/services/story-edit-lock.service';

const ctx = { userId: 'user-id', projectId: 'project-id' } as never;
const APP_FILES = [{ path: 'app.jsx', content: 'useQueryData("query_mcp"); useQueryData("query_ask")' }];
const STANDALONE_STORY = {
	id: 'story-id',
	chatId: null,
	projectId: 'project-id',
	userId: 'user-id',
	slug: 'revenue-app',
	title: 'Revenue app',
	format: 'custom',
};

describe('custom stories through MCP without a chat', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getStandaloneStoryByUserAndSlug.mockResolvedValue(null);
		mocks.getStoryById.mockResolvedValue(STANDALONE_STORY);
		mocks.createCustomStoryDraft.mockResolvedValue({ story: STANDALONE_STORY, files: ['app.jsx'] });
		mocks.listDraftFiles.mockResolvedValue(APP_FILES);
		mocks.getStoryDataCacheByStoryId.mockResolvedValue(null);
		mocks.getMcpQueryData.mockResolvedValue({ columns: ['value'], data: [{ value: 'mcp' }] });
		mocks.getMcpSqlQueriesByIds.mockResolvedValue({});
		mocks.publishCustomStoryDraft.mockResolvedValue({ ok: true, version: 1, files: ['app.jsx'] });
	});

	it('creates a standalone custom story that saves the rows its app reads before publishing', async () => {
		const mcpQuery = { sqlQuery: 'SELECT value FROM mcp', databaseId: 'warehouse', adminMode: false };
		mocks.getMcpSqlQueriesByIds.mockResolvedValue({ query_mcp: mcpQuery });

		const result = await createCustomStoryForMcp(
			{
				chatId: undefined,
				title: 'Revenue app',
				files: APP_FILES,
				queryData: { query_ask: { columns: ['value'], data: [{ value: 'ask' }] } },
			},
			ctx,
		);

		expect(result.isError).toBeFalsy();
		expect(mocks.createCustomStoryDraft).toHaveBeenCalledWith({
			projectId: 'project-id',
			userId: 'user-id',
			slug: 'revenue-app',
			title: 'Revenue app',
			files: APP_FILES,
		});
		expect(mocks.getMcpQueryData).toHaveBeenCalledWith('query_mcp', 'project-id', { userId: 'user-id' });
		expect(mocks.upsertStoryDataCacheByStoryId).toHaveBeenCalledWith(
			'story-id',
			{
				query_ask: { columns: ['value'], data: [{ value: 'ask' }] },
				query_mcp: { columns: ['value'], data: [{ value: 'mcp' }] },
			},
			undefined,
			null,
		);
		expect(mocks.upsertStoryDataCacheByStoryId.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.publishCustomStoryDraft.mock.invocationCallOrder[0],
		);
		expect(mocks.getMcpSqlQueriesByIds).toHaveBeenCalledWith(new Set(['query_mcp', 'query_ask']), ctx);
		expect(mocks.upsertStoryQueries).toHaveBeenCalledWith('story-id', { query_mcp: mcpQuery }, expect.anything());
	});

	it('refuses a title already used by a standalone story of the user', async () => {
		mocks.getStandaloneStoryByUserAndSlug.mockResolvedValue(STANDALONE_STORY);

		const result = await createCustomStoryForMcp(
			{ chatId: undefined, title: 'Revenue app', files: APP_FILES, queryData: undefined },
			ctx,
		);

		expect(result.isError).toBe(true);
		expect(mocks.createCustomStoryDraft).not.toHaveBeenCalled();
	});

	it('resolves a standalone custom story of the user for updates', async () => {
		mocks.getStoryById.mockResolvedValue(STANDALONE_STORY);
		mocks.getStoryProjectId.mockResolvedValue('project-id');

		await expect(resolveCustomStory('story-id', ctx)).resolves.toEqual(STANDALONE_STORY);
	});

	it('refreshes the saved rows of a standalone custom story on update, keeping the rows it already had', async () => {
		mocks.getStoryDataCacheByStoryId.mockResolvedValue({ queryData: { query_ask: rows() } });

		await updateCustomStoryForMcp(
			STANDALONE_STORY as never,
			{ title: undefined, files: APP_FILES, deletePaths: [], queryData: undefined },
			ctx,
		);

		expect(mocks.upsertStoryDataCacheByStoryId).toHaveBeenCalledWith(
			'story-id',
			{
				query_ask: rows(),
				query_mcp: { columns: ['value'], data: [{ value: 'mcp' }] },
			},
			undefined,
			null,
		);
		expect(mocks.publishCustomStoryDraft).toHaveBeenCalled();
	});

	it('refuses to publish when the saved rows the story reads hold an image from a source the project does not allow', async () => {
		mocks.listDraftFiles.mockResolvedValue([
			{ path: 'app.jsx', content: 'useQueryData("query_ask").data.map((row) => <Image src={row.logo} />)' },
		]);
		mocks.getStoryDataCacheByStoryId.mockResolvedValue({
			queryData: { query_ask: { columns: ['logo'], data: [{ logo: 'https://cdn.acme.com/logo.png' }] } },
		});

		const result = await updateCustomStoryForMcp(
			STANDALONE_STORY as never,
			{ title: undefined, files: [], deletePaths: [], queryData: undefined },
			ctx,
		);

		expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('cdn.acme.com') }] });
		expect(mocks.publishCustomStoryDraft).not.toHaveBeenCalled();
	});

	it('refuses an update while another MCP write of the same user still holds the story', async () => {
		vi.mocked(getStoryEditLockState).mockResolvedValueOnce({
			holderName: 'User',
			isMine: false,
			isYou: true,
			byAgent: false,
			agentChatId: null,
			byMcp: true,
		});

		const result = await updateCustomStoryForMcp(
			STANDALONE_STORY as never,
			{ title: undefined, files: APP_FILES, deletePaths: [], queryData: undefined },
			ctx,
		);

		expect(result.isError).toBe(true);
		expect(mocks.applyCustomStoryDraftChanges).not.toHaveBeenCalled();
		expect(mocks.publishCustomStoryDraft).not.toHaveBeenCalled();
	});

	it('saves the rows given with a starter app so a later update can use them', async () => {
		mocks.listDraftFiles.mockResolvedValue([]);

		await createCustomStoryForMcp(
			{ chatId: undefined, title: 'Revenue app', files: undefined, queryData: { query_ask: rows() } },
			ctx,
		);

		expect(mocks.upsertStoryDataCacheByStoryId).toHaveBeenCalledWith(
			'story-id',
			{ query_ask: rows() },
			undefined,
			null,
		);
		expect(mocks.publishCustomStoryDraft).not.toHaveBeenCalled();
	});

	it('saves the rows of an update at once, so a retry after a failed build keeps them', async () => {
		const published = { columns: ['value'], data: [{ value: 'published' }] };
		mocks.getStoryDataCacheByStoryId.mockResolvedValue({ queryData: { query_ask: published } });
		mocks.publishCustomStoryDraft.mockResolvedValue({ ok: false, buildErrors: ['broken'], files: [] });

		await updateCustomStoryForMcp(
			STANDALONE_STORY as never,
			{ title: undefined, files: APP_FILES, deletePaths: [], queryData: { query_ask: rows() } },
			ctx,
		);

		expect(mocks.upsertStoryDataCacheByStoryId).toHaveBeenCalledTimes(1);
		expect(mocks.upsertStoryDataCacheByStoryId).toHaveBeenCalledWith(
			'story-id',
			{
				query_ask: rows(),
				query_mcp: { columns: ['value'], data: [{ value: 'mcp' }] },
			},
			undefined,
			null,
		);
	});

	it('keeps the query sources of a live story, so its generated narratives are never taken for frozen ones', async () => {
		const querySources = { query_ask: { fingerprint: 'abc', databaseId: null, adminMode: false } };
		mocks.getStoryDataCacheByStoryId.mockResolvedValue({ queryData: { query_ask: rows() }, querySources });
		mocks.publishCustomStoryDraft.mockResolvedValue({ ok: true, version: 2 });

		await updateCustomStoryForMcp(
			{ ...STANDALONE_STORY, isLive: true } as never,
			{ title: undefined, files: APP_FILES, deletePaths: [], queryData: undefined },
			ctx,
		);

		expect(mocks.upsertStoryDataCacheByStoryId).toHaveBeenCalledWith(
			'story-id',
			expect.anything(),
			undefined,
			querySources,
		);
	});
});

function rows() {
	return { columns: ['value'], data: [{ value: 'ask' }] };
}
