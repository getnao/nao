import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getSharedStoryByStoryId: vi.fn(),
	listUserSharedStories: vi.fn(),
	canUserAccessSharedStory: vi.fn(),
	getStoryShareRole: vi.fn(),
	getUserRoleInProject: vi.fn(),
	getProjectRowSecurity: vi.fn(),
	hasEffectiveWarehouseRestrictions: vi.fn(),
	getCustomStoryVersion: vi.fn(),
	getStandaloneCustomStoryVersion: vi.fn(),
	getSharedCustomStoryQueryData: vi.fn(),
	getSharedCustomStoryQuerySql: vi.fn(),
	getStandaloneCustomStoryQuerySql: vi.fn(),
	getStandaloneCustomStoryQueryData: vi.fn(),
	getSharedCustomStoryNarratives: vi.fn(),
	getStandaloneCustomStoryNarratives: vi.fn(),
	getCustomStoryState: vi.fn(),
	getCustomStoryStateByStoryId: vi.fn(),
	setCustomStoryState: vi.fn(),
	setCustomStoryStateByStoryId: vi.fn(),
	getStoryDataCacheByStoryId: vi.fn(),
	getVersionByStoryIdAndNumber: vi.fn(),
	hasAppDatabaseStoryQuery: vi.fn(),
}));

vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/queries/activity.queries', () => ({}));
vi.mock('../../src/queries/project.queries', () => ({ getUserRoleInProject: mocks.getUserRoleInProject }));
vi.mock('../../src/queries/user-group.queries', () => ({ getProjectRowSecurity: mocks.getProjectRowSecurity }));
vi.mock('../../src/queries/shared-story.queries', () => ({
	getSharedStory: vi.fn(),
	getSharedStoryByStoryId: mocks.getSharedStoryByStoryId,
	listUserSharedStories: mocks.listUserSharedStories,
	canUserAccessSharedStory: mocks.canUserAccessSharedStory,
	getStoryShareRole: mocks.getStoryShareRole,
}));
vi.mock('../../src/queries/story.queries', () => ({
	getStoryDataCacheByStoryId: mocks.getStoryDataCacheByStoryId,
	getVersionByStoryIdAndNumber: mocks.getVersionByStoryIdAndNumber,
	getStoryQueryDataByStoryIds: vi.fn(async () => new Map()),
}));
vi.mock('../../src/queries/story-folder.queries', () => ({}));
vi.mock('../../src/services/story-version-history', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/story-version-history')>()),
	withCreationSources: async <T>(stories: T[]) => stories,
}));
vi.mock('../../src/queries/story-query.queries', () => ({ hasAppDatabaseStoryQuery: mocks.hasAppDatabaseStoryQuery }));
vi.mock('../../src/services/activity', () => ({ logActivity: vi.fn() }));
vi.mock('../../src/services/custom-story', () => ({
	getCustomStoryVersion: mocks.getCustomStoryVersion,
	getStandaloneCustomStoryVersion: mocks.getStandaloneCustomStoryVersion,
	getSharedCustomStoryQueryData: mocks.getSharedCustomStoryQueryData,
	getSharedCustomStoryQuerySql: mocks.getSharedCustomStoryQuerySql,
	getStandaloneCustomStoryQuerySql: mocks.getStandaloneCustomStoryQuerySql,
	getStandaloneCustomStoryQueryData: mocks.getStandaloneCustomStoryQueryData,
	getSharedCustomStoryNarratives: mocks.getSharedCustomStoryNarratives,
	getStandaloneCustomStoryNarratives: mocks.getStandaloneCustomStoryNarratives,
}));
vi.mock('../../src/services/custom-story-state', () => ({
	getCustomStoryState: mocks.getCustomStoryState,
	getCustomStoryStateByStoryId: mocks.getCustomStoryStateByStoryId,
	setCustomStoryState: mocks.setCustomStoryState,
	setCustomStoryStateByStoryId: mocks.setCustomStoryStateByStoryId,
}));
vi.mock('../../src/services/user-group-context-access.service', async () =>
	(await import('../helpers/warehouse-restrictions')).warehouseRestrictionsMock(
		mocks.hasEffectiveWarehouseRestrictions,
	),
);
vi.mock('../../src/utils/analytics-event', () => ({ logAnalyticsEvent: vi.fn() }));

import { sharedStoryRoutes } from '../../src/trpc/shared-story.routes';
import { router } from '../../src/trpc/trpc';
import { createTestCaller } from '../helpers/trpc-caller';

const testRouter = router({ storyShare: sharedStoryRoutes });
const caller = createTestCaller(testRouter, {
	userId: 'viewer-1',
	selectedProjectId: 'project-1',
});
const STORY_INPUT = { storyId: 'story-1' };

describe('storyShare standalone classic story', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockShare({ chatId: null, format: 'classic' });
		mocks.getUserRoleInProject.mockResolvedValue('user');
		mocks.canUserAccessSharedStory.mockResolvedValue(true);
		mocks.getStoryShareRole.mockResolvedValue('viewer');
		mocks.listUserSharedStories.mockResolvedValue([]);
		mocks.getProjectRowSecurity.mockResolvedValue({ version: 1, tables: [] });
		mocks.hasEffectiveWarehouseRestrictions.mockImplementation(
			async () => (await mocks.getProjectRowSecurity()).tables.length > 0,
		);
		mocks.getStoryDataCacheByStoryId.mockResolvedValue({
			queryData: { q_shown: rows('shown'), q_hidden: rows('hidden') },
		});
	});

	it('serves an older version from the saved rows its code uses, never the others', async () => {
		mocks.getVersionByStoryIdAndNumber.mockResolvedValue({ code: '<table query_id="q_shown" />' });

		await expect(caller.storyShare.getVersionQueryData({ ...STORY_INPUT, versionNumber: 1 })).resolves.toEqual({
			queryData: { q_shown: rows('shown') },
		});
		expect(mocks.getVersionByStoryIdAndNumber).toHaveBeenCalledWith('story-1', 1);
	});
});

describe('storyShare custom story readers', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockShare({ chatId: null });
		mocks.getUserRoleInProject.mockResolvedValue('user');
		mocks.canUserAccessSharedStory.mockResolvedValue(true);
		mocks.getStoryShareRole.mockResolvedValue('viewer');
		mocks.getProjectRowSecurity.mockResolvedValue({ version: 1, tables: [] });
		mocks.hasEffectiveWarehouseRestrictions.mockImplementation(
			async () => (await mocks.getProjectRowSecurity()).tables.length > 0,
		);
		mocks.hasAppDatabaseStoryQuery.mockResolvedValue(false);
	});

	it('reads the version of a standalone story by its id', async () => {
		mocks.getStandaloneCustomStoryVersion.mockResolvedValue({ version: 2 });

		await expect(caller.storyShare.getCustomVersion({ ...STORY_INPUT, versionNumber: 2 })).resolves.toEqual({
			version: 2,
		});
		expect(mocks.getStandaloneCustomStoryVersion).toHaveBeenCalledWith('story-1', 2);
		expect(mocks.getCustomStoryVersion).not.toHaveBeenCalled();
	});

	it('serves the saved rows and narratives of a standalone story', async () => {
		mocks.getStandaloneCustomStoryQueryData.mockResolvedValue({ data: [{ n: 1 }], columns: ['n'] });
		mocks.getStandaloneCustomStoryNarratives.mockResolvedValue({ summary: 'Frozen' });

		await caller.storyShare.getCustomStoryQueryData({ ...STORY_INPUT, queryId: 'q_revenue' });
		await caller.storyShare.getCustomStoryNarratives(STORY_INPUT);

		expect(mocks.getStandaloneCustomStoryQueryData).toHaveBeenCalledWith('story-1', 'q_revenue', undefined, {
			rerun: { inputs: undefined, viewerId: 'viewer-1' },
		});
		expect(mocks.getStandaloneCustomStoryNarratives).toHaveBeenCalledWith('story-1');
	});

	it('denies standalone owner data to a shared viewer when row security exists', async () => {
		mocks.getProjectRowSecurity.mockResolvedValue({
			version: 1,
			tables: [{ databaseType: 'duckdb', database: 'analytics', schema: 'main', table: 'customers' }],
		});

		await expect(createCaller().storyShare.getCustomVersion(STORY_INPUT)).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		expect(mocks.getStandaloneCustomStoryVersion).not.toHaveBeenCalled();
	});

	it('hides standalone stories from restricted viewers but keeps chat-backed stories', async () => {
		mocks.hasEffectiveWarehouseRestrictions.mockResolvedValue(true);
		mocks.listUserSharedStories.mockResolvedValue([
			sharedStoryListItem({ storyId: 'standalone-story', chatId: null }),
			sharedStoryListItem({ storyId: 'chat-story', chatId: 'chat-1' }),
		]);

		const stories = await createCaller().storyShare.list({ projectId: 'project-1' });

		expect(stories.map((story) => story.storyId)).toEqual(['chat-story']);
	});

	it('keeps the owner’s standalone stories visible when restrictions exist', async () => {
		mocks.hasEffectiveWarehouseRestrictions.mockResolvedValue(true);
		mocks.listUserSharedStories.mockResolvedValue([
			sharedStoryListItem({ storyId: 'standalone-story', chatId: null }),
		]);

		const stories = await createCaller('owner-1').storyShare.list({ projectId: 'project-1' });

		expect(stories.map((story) => story.storyId)).toEqual(['standalone-story']);
	});

	it('allows the standalone story owner when row security exists', async () => {
		mocks.getProjectRowSecurity.mockResolvedValue({
			version: 1,
			tables: [{ databaseType: 'duckdb', database: 'analytics', schema: 'main', table: 'customers' }],
		});
		mocks.getStandaloneCustomStoryVersion.mockResolvedValue({ version: 2 });

		await expect(createCaller('owner-1').storyShare.getCustomVersion(STORY_INPUT)).resolves.toEqual({ version: 2 });
		expect(mocks.getProjectRowSecurity).not.toHaveBeenCalled();
	});

	it('allows stored standalone data to a viewer with full access to every RLS table', async () => {
		mocks.hasEffectiveWarehouseRestrictions.mockResolvedValue(false);
		mocks.getStandaloneCustomStoryVersion.mockResolvedValue({ version: 2 });

		await expect(createCaller().storyShare.getCustomVersion(STORY_INPUT)).resolves.toEqual({ version: 2 });
		expect(mocks.hasEffectiveWarehouseRestrictions).toHaveBeenCalledWith('project-1', 'viewer-1');
	});

	it('keeps the state of a standalone story by its id', async () => {
		const change = { key: 'region', value: 'EMEA', shared: false };

		await caller.storyShare.getCustomStoryState(STORY_INPUT);
		await caller.storyShare.setCustomStoryState({ ...STORY_INPUT, change });

		expect(mocks.getCustomStoryStateByStoryId).toHaveBeenCalledWith('story-1', 'viewer-1');
		expect(mocks.setCustomStoryStateByStoryId).toHaveBeenCalledWith('story-1', 'viewer-1', change);
	});

	it('shows the SQL saved with a standalone story', async () => {
		mocks.getStandaloneCustomStoryQuerySql.mockResolvedValue('SELECT 1');

		await expect(
			caller.storyShare.getCustomStoryQuerySql({ ...STORY_INPUT, queryId: 'q_revenue' }),
		).resolves.toEqual({ sqlQuery: 'SELECT 1' });
		expect(mocks.getStandaloneCustomStoryQuerySql).toHaveBeenCalledWith(
			STORY_INPUT.storyId,
			'q_revenue',
			undefined,
		);
		expect(mocks.getSharedCustomStoryQuerySql).not.toHaveBeenCalled();
	});

	it('still reads a chat story through its chat', async () => {
		mockShare({ chatId: 'chat-1' });

		await createCaller().storyShare.getCustomVersion(STORY_INPUT);
		await createCaller().storyShare.getCustomStoryQueryData({ ...STORY_INPUT, queryId: 'q_revenue' });
		await createCaller().storyShare.getCustomStoryNarratives(STORY_INPUT);

		expect(mocks.getCustomStoryVersion).toHaveBeenCalledWith('chat-1', 'revenue', undefined);
		expect(mocks.getSharedCustomStoryQueryData).toHaveBeenCalledWith(
			'chat-1',
			'revenue',
			'q_revenue',
			undefined,
			'viewer-1',
			undefined,
			undefined,
		);
		expect(mocks.getSharedCustomStoryNarratives).toHaveBeenCalledWith('chat-1', 'revenue', {
			viewerUserId: 'viewer-1',
			rowSecurityUserId: undefined,
		});
		expect(mocks.getStandaloneCustomStoryVersion).not.toHaveBeenCalled();
	});

	it.each([
		{ rowSecurityBypass: 'pending' as const, role: 'viewer' as const, rowSecurityUserId: undefined },
		{ rowSecurityBypass: 'approved' as const, role: 'viewer' as const, rowSecurityUserId: 'owner-1' },
		{ rowSecurityBypass: 'approved' as const, role: 'editor' as const, rowSecurityUserId: undefined },
	])(
		"reads a chat story with the owner's rows only as a viewer once an admin approved it ($rowSecurityBypass, $role)",
		async ({ rowSecurityBypass, role, rowSecurityUserId }) => {
			mockShare({ chatId: 'chat-1', rowSecurityBypass });
			mocks.getStoryShareRole.mockResolvedValue(role);

			await createCaller().storyShare.getCustomStoryQueryData({ ...STORY_INPUT, queryId: 'q_revenue' });
			await createCaller().storyShare.getCustomStoryNarratives(STORY_INPUT);

			expect(mocks.getSharedCustomStoryQueryData).toHaveBeenCalledWith(
				'chat-1',
				'revenue',
				'q_revenue',
				undefined,
				'viewer-1',
				undefined,
				rowSecurityUserId,
			);
			expect(mocks.getSharedCustomStoryNarratives).toHaveBeenCalledWith('chat-1', 'revenue', {
				viewerUserId: 'viewer-1',
				rowSecurityUserId,
			});
		},
	);

	it("opens and lists a standalone story for a restricted viewer once an admin approved the owner's rights", async () => {
		mocks.hasEffectiveWarehouseRestrictions.mockResolvedValue(true);
		mockShare({ chatId: null, rowSecurityBypass: 'approved' });
		mocks.getStandaloneCustomStoryVersion.mockResolvedValue({ version: 2 });
		mocks.listUserSharedStories.mockResolvedValue([
			sharedStoryListItem({ storyId: 'approved-story', chatId: null, rowSecurityBypass: 'approved' }),
			sharedStoryListItem({ storyId: 'pending-story', chatId: null, rowSecurityBypass: 'pending' }),
		]);

		await expect(createCaller().storyShare.getCustomVersion(STORY_INPUT)).resolves.toEqual({ version: 2 });
		const stories = await createCaller().storyShare.list({ projectId: 'project-1' });

		expect(stories.map((story) => [story.storyId, story.canShowThumbnail])).toEqual([['approved-story', true]]);
	});

	it('keeps an approved standalone story closed to a restricted viewer when it reads the app database', async () => {
		mocks.hasEffectiveWarehouseRestrictions.mockResolvedValue(true);
		mocks.hasAppDatabaseStoryQuery.mockResolvedValue(true);
		mockShare({ chatId: null, rowSecurityBypass: 'approved' });
		mocks.listUserSharedStories.mockResolvedValue([
			sharedStoryListItem({ storyId: 'approved-story', chatId: null, rowSecurityBypass: 'approved' }),
		]);

		await expect(createCaller().storyShare.getCustomVersion(STORY_INPUT)).rejects.toThrow();
		await expect(createCaller().storyShare.list({ projectId: 'project-1' })).resolves.toEqual([]);
		expect(mocks.getStandaloneCustomStoryVersion).not.toHaveBeenCalled();
	});
});

function mockShare({
	chatId,
	format = 'custom',
	rowSecurityBypass = null,
}: {
	chatId: string | null;
	format?: string;
	rowSecurityBypass?: 'pending' | 'approved' | null;
}) {
	mocks.getSharedStoryByStoryId.mockResolvedValue({
		id: 'share-1',
		projectId: 'project-1',
		userId: 'owner-1',
		ownerUserId: 'owner-1',
		visibility: 'project',
		storyId: 'story-1',
		chatId,
		slug: 'revenue',
		format,
		code: '',
		rowSecurityBypass,
	});
}

function rows(value: string) {
	return { columns: ['value'], data: [{ value }] };
}

function sharedStoryListItem({
	storyId,
	chatId,
	rowSecurityBypass = null,
}: {
	storyId: string;
	chatId: string | null;
	rowSecurityBypass?: 'pending' | 'approved' | null;
}) {
	return {
		rowSecurityBypass,
		id: `share-${storyId}`,
		storyId,
		projectId: 'project-1',
		userId: 'owner-1',
		ownerUserId: 'owner-1',
		chatId,
		slug: storyId,
		title: storyId,
		code: '',
		format: 'custom',
		version: 1,
		visibility: 'project',
		sharedWithCount: 0,
		sharedWithGroupCount: 0,
		isPinned: false,
	};
}

function createCaller(userId = 'viewer-1') {
	return createTestCaller(testRouter, { userId, selectedProjectId: 'project-1' });
}
