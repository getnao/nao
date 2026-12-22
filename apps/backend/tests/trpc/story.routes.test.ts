import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getCustomStoryQueryData: vi.fn(),
	getCustomStoryQuerySql: vi.fn(),
	getEditorCustomStoryQueryData: vi.fn(),
	getEditorCustomStoryQuerySql: vi.fn(),
}));

vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/queries/project.queries', () => ({
	getUserRoleInProject: vi.fn(async () => 'user'),
}));
vi.mock('../../src/queries/chat.queries', () => ({
	getChatProjectId: vi.fn(async () => 'project-id'),
	getChatOwnerId: vi.fn(async () => 'owner-id'),
}));
vi.mock('../../src/services/custom-story', () => mocks);

import { storyRoutes } from '../../src/trpc/story.routes';
import { router } from '../../src/trpc/trpc';
import { createTestCaller } from '../helpers/trpc-caller';

const testRouter = router({ story: storyRoutes });
const ownerSignedIn = createTestCaller(testRouter, { userId: 'owner-id' }).story;
const ownerInConversation = testRouter.createCaller({
	session: null,
	mcpAppSession: { user: { id: 'owner-id' }, projectId: 'project-id', twoFactorSetupRequired: false },
	selectedProjectId: 'project-id',
} as never).story;

const queryInput = { chatId: 'chat-id', storySlug: 'story', queryId: 'chat-only-query' };

describe('custom story query reads by the chat owner', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getCustomStoryQueryData.mockResolvedValue({ data: [] });
		mocks.getEditorCustomStoryQueryData.mockResolvedValue({ data: [] });
		mocks.getCustomStoryQuerySql.mockResolvedValue('select 1');
		mocks.getEditorCustomStoryQuerySql.mockResolvedValue('select 1');
	});

	it.each([
		{
			caseName: 'reads any query of the chat when signed in to nao',
			caller: ownerSignedIn,
			readsAnyChatQuery: true,
		},
		{
			caseName: 'only reads the queries the story uses when opened from a conversation',
			caller: ownerInConversation,
			readsAnyChatQuery: false,
		},
	])('$caseName', async ({ caller, readsAnyChatQuery }) => {
		await caller.getCustomStoryQueryData(queryInput);
		await caller.getCustomStoryQuerySql(queryInput);

		expect(mocks.getCustomStoryQueryData).toHaveBeenCalledTimes(readsAnyChatQuery ? 1 : 0);
		expect(mocks.getCustomStoryQuerySql).toHaveBeenCalledTimes(readsAnyChatQuery ? 1 : 0);
		expect(mocks.getEditorCustomStoryQueryData).toHaveBeenCalledTimes(readsAnyChatQuery ? 0 : 1);
		expect(mocks.getEditorCustomStoryQuerySql).toHaveBeenCalledTimes(readsAnyChatQuery ? 0 : 1);
	});
});
