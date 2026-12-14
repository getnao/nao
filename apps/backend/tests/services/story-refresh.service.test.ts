import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DBStory } from '../../src/db/abstractSchema';
import { refreshStoryManually } from '../../src/services/story-refresh.service';

const mocks = vi.hoisted(() => ({
	startStoryRefreshActivity: vi.fn(),
	refreshStoryForActivity: vi.fn(),
	recordStoryAutoFixAttempt: vi.fn(),
	notifyStoryRefreshFailed: vi.fn(),
}));

vi.mock('../../src/queries/activity.queries', () => ({
	startStoryRefreshActivity: mocks.startStoryRefreshActivity,
}));
vi.mock('../../src/queries/story.queries', () => ({
	recordStoryAutoFixAttempt: mocks.recordStoryAutoFixAttempt,
}));
vi.mock('../../src/services/live-story', () => ({
	refreshStoryForActivity: mocks.refreshStoryForActivity,
}));
vi.mock('../../src/services/notification.service', () => ({
	notifyStoryRefreshFailed: mocks.notifyStoryRefreshFailed,
}));

const story = {
	id: 'story-1',
	title: 'Orders',
	chatId: null,
	projectId: 'project-1',
	userId: 'owner-1',
	isLive: true,
	autoFixRefreshFailures: true,
} as DBStory;

describe('manual story refresh', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.startStoryRefreshActivity.mockResolvedValue({ id: 'activity-1' });
		mocks.refreshStoryForActivity.mockRejectedValue(new Error('Missing column'));
		mocks.recordStoryAutoFixAttempt.mockResolvedValue(undefined);
		mocks.notifyStoryRefreshFailed.mockResolvedValue(undefined);
	});

	it.each([
		['queues an automatic fix when the owner refreshes', undefined, true],
		['does not queue another fix when verifying one', 'system', false],
	] as const)('%s', async (_label, trigger, queuesFix) => {
		await expect(refreshStoryManually(story, { actorUserId: 'owner-1', trigger })).rejects.toThrow(
			'Missing column',
		);

		if (queuesFix) {
			expect(mocks.recordStoryAutoFixAttempt).toHaveBeenCalledWith(story.id, {
				name: 'story.auto_fix',
				payload: { storyId: story.id, errorMessage: 'Missing column', trigger: 'manual' },
				maxAttempts: 1,
			});
		} else {
			expect(mocks.recordStoryAutoFixAttempt).not.toHaveBeenCalled();
		}
	});
});
