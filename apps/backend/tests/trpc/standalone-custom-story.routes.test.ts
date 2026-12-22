import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getStoryById: vi.fn(),
	getUserRoleInProject: vi.fn(),
	editCustomStoryBlock: vi.fn(),
	assertStoryEditable: vi.fn(),
}));

vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/queries/project.queries', () => ({ getUserRoleInProject: mocks.getUserRoleInProject }));
vi.mock('../../src/queries/story.queries', () => ({ getStoryById: mocks.getStoryById }));
vi.mock('../../src/services/story-block-edit', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/story-block-edit')>()),
	editCustomStoryBlock: mocks.editCustomStoryBlock,
}));
vi.mock('../../src/services/story-edit-lock.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/story-edit-lock.service')>()),
	assertStoryEditable: mocks.assertStoryEditable,
}));

import { StoryEditLockedError } from '../../src/services/story-edit-lock.service';
import { standaloneCustomStoryRoutes } from '../../src/trpc/standalone-custom-story.routes';
import { router } from '../../src/trpc/trpc';
import { createTestCaller } from '../helpers/trpc-caller';

const testRouter = router({ standaloneCustomStory: standaloneCustomStoryRoutes });
const caller = createTestCaller(testRouter, { userId: 'owner-1', selectedProjectId: 'project-1' });
const EDIT_INPUT = {
	storyId: 'story-1',
	versionNumber: 3,
	block: { component: 'BarChart' as const, props: { queryId: 'q1' } },
	change: { set: { title: 'Revenue' }, unset: [] },
};

describe('standaloneCustomStory.editBlock', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getUserRoleInProject.mockResolvedValue('user');
		mocks.assertStoryEditable.mockResolvedValue(undefined);
		mocks.editCustomStoryBlock.mockResolvedValue({ version: 4 });
	});

	it('saves the block edit on the story found by its id for its owner', async () => {
		mocks.getStoryById.mockResolvedValue(standaloneStory({ userId: 'owner-1' }));

		await expect(caller.standaloneCustomStory.editBlock(EDIT_INPUT)).resolves.toEqual({ version: 4 });
		expect(mocks.editCustomStoryBlock).toHaveBeenCalledWith({
			storyId: 'story-1',
			authorId: 'owner-1',
			versionNumber: 3,
			block: EDIT_INPUT.block,
			change: EDIT_INPUT.change,
		});
	});

	it.each([
		['another user', { userId: 'someone-else' }],
		['a story built in a chat', { userId: 'owner-1', chatId: 'chat-1' }],
	])('hides the story of %s', async (_case, overrides) => {
		mocks.getStoryById.mockResolvedValue(standaloneStory(overrides));

		await expect(caller.standaloneCustomStory.editBlock(EDIT_INPUT)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		expect(mocks.editCustomStoryBlock).not.toHaveBeenCalled();
	});

	it('refuses the edit while someone else holds the edit lock', async () => {
		mocks.getStoryById.mockResolvedValue(standaloneStory({ userId: 'owner-1' }));
		mocks.assertStoryEditable.mockRejectedValue(new StoryEditLockedError('Alex'));

		await expect(caller.standaloneCustomStory.editBlock(EDIT_INPUT)).rejects.toMatchObject({ code: 'CONFLICT' });
		expect(mocks.editCustomStoryBlock).not.toHaveBeenCalled();
	});
});

function standaloneStory(overrides: { userId: string; chatId?: string }) {
	return { id: 'story-1', chatId: null, format: 'custom', projectId: 'project-1', ...overrides };
}
