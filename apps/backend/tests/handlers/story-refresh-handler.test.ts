import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getStoryById: vi.fn(),
	getStoryProjectId: vi.fn(),
	getStoryOwnerId: vi.fn(),
	startStoryRefreshActivity: vi.fn(),
	deleteStoryViewerDataCache: vi.fn(),
	deliverStoryOnRefresh: vi.fn(),
	recordDeliverySkippedByRefresh: vi.fn(),
	refreshStoryForActivity: vi.fn(),
	warmStoryFilterOptionsByStoryId: vi.fn(),
	getStoryDataCachedAt: vi.fn(),
	updateStoryAutoFix: vi.fn(),
	enqueueOnce: vi.fn(),
}));

vi.mock('../../src/queries/story.queries', () => ({
	getStoryById: mocks.getStoryById,
	getStoryProjectId: mocks.getStoryProjectId,
	getStoryOwnerId: mocks.getStoryOwnerId,
	getStoryDataCachedAt: mocks.getStoryDataCachedAt,
	updateStoryAutoFix: mocks.updateStoryAutoFix,
}));
vi.mock('../../src/queries/story-viewer-data-cache.queries', () => ({
	deleteStoryViewerDataCache: mocks.deleteStoryViewerDataCache,
}));
vi.mock('../../src/queries/activity.queries', () => ({
	startStoryRefreshActivity: mocks.startStoryRefreshActivity,
}));
vi.mock('../../src/services/live-story', () => ({
	refreshStoryForActivity: mocks.refreshStoryForActivity,
}));
vi.mock('../../src/services/story-filter-options', () => ({
	warmStoryFilterOptionsByStoryId: mocks.warmStoryFilterOptionsByStoryId,
}));
vi.mock('../../src/handlers/story-delivery.handler', () => ({
	deliverStoryOnRefresh: mocks.deliverStoryOnRefresh,
	recordDeliverySkippedByRefresh: mocks.recordDeliverySkippedByRefresh,
	STORY_DELIVERY_JOB_NAME: 'story-delivery',
	StoryRecipientDeliveryError: class extends Error {},
}));
vi.mock('../../src/services/scheduler.service', () => ({
	enqueueOnce: mocks.enqueueOnce,
}));
vi.mock('../../src/utils/analytics-event', () => ({
	logAnalyticsEvent: vi.fn(),
}));
vi.mock('../../src/utils/logger', () => ({
	logger: { error: vi.fn(), warn: vi.fn() },
}));

import type { DBScheduledJob } from '../../src/db/abstractSchema';
import {
	runScheduledStoryRefresh,
	STORY_AUTO_FIX_JOB_NAME,
	storyRefreshHandler,
} from '../../src/handlers/story-refresh.handler';

const LIVE_STORY = {
	id: 'story-1',
	chatId: 'chat-1',
	slug: 'orders',
	isLive: true,
	archivedAt: null,
	projectId: 'project-1',
	userId: 'owner-1',
};

describe('scheduled Story refresh principal', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getStoryById.mockResolvedValue(LIVE_STORY);
		mocks.startStoryRefreshActivity.mockResolvedValue({ id: 'activity-1' });
		mocks.deliverStoryOnRefresh.mockResolvedValue(undefined);
		mocks.recordDeliverySkippedByRefresh.mockResolvedValue(undefined);
		mocks.refreshStoryForActivity.mockResolvedValue({ queryData: {}, queriesRefreshed: 0 });
		mocks.warmStoryFilterOptionsByStoryId.mockResolvedValue(undefined);
	});

	it.each([
		['in a chat', 'chat-1'],
		['standalone', null],
	])('refreshes a story %s with the scheduler-verified billing access', async (_case, chatId) => {
		mocks.getStoryById.mockResolvedValue({ ...LIVE_STORY, chatId });

		await runScheduledStoryRefresh('story-1');

		expect(mocks.refreshStoryForActivity).toHaveBeenCalledWith('story-1', 'activity-1', {
			billingAccessVerifiedProjectId: 'project-1',
		});
	});

	it('invalidates viewer caches and delivers recipient snapshots after every refresh', async () => {
		await runScheduledStoryRefresh('story-1');

		expect(mocks.deleteStoryViewerDataCache).toHaveBeenCalledWith('story-1');
		expect(mocks.deliverStoryOnRefresh).toHaveBeenCalledWith('story-1', undefined, {});
	});

	it('warms story filter options after refreshing the data', async () => {
		await runScheduledStoryRefresh('story-1');

		expect(mocks.warmStoryFilterOptionsByStoryId).toHaveBeenCalledWith('story-1', {
			billingAccessVerifiedProjectId: 'project-1',
		});
	});

	it('keeps the refresh successful when warming filter options fails', async () => {
		mocks.warmStoryFilterOptionsByStoryId.mockRejectedValue(new Error('warehouse timeout'));

		await expect(runScheduledStoryRefresh('story-1')).resolves.toBeUndefined();
		expect(mocks.deliverStoryOnRefresh).toHaveBeenCalled();
	});

	it('fails the scheduled refresh, and the delivery waiting for it, when the owner has lost project access', async () => {
		mocks.refreshStoryForActivity.mockRejectedValue(new Error('You do not have access to this project.'));

		await expect(runScheduledStoryRefresh('story-1')).rejects.toThrow('access to this project');
		expect(mocks.recordDeliverySkippedByRefresh).toHaveBeenCalledWith(
			'story-1',
			undefined,
			'You do not have access to this project.',
		);
		expect(mocks.deliverStoryOnRefresh).not.toHaveBeenCalled();
	});
});

describe('automatic fix of a failed scheduled refresh', () => {
	const lastAttempt = { attempts: 3, maxAttempts: 3 } as DBScheduledJob;
	const attemptedAt = new Date('2026-12-01T00:00:00Z');

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.startStoryRefreshActivity.mockResolvedValue({ id: 'activity-1' });
		mocks.refreshStoryForActivity.mockRejectedValue(new Error('column "revenue" does not exist'));
	});

	it.each([
		['tries a fix on the last retry', {}, lastAttempt, null, true],
		[
			'tries again once a refresh succeeded since the last attempt',
			{ autoFixAttemptedAt: attemptedAt },
			lastAttempt,
			new Date('2026-12-02T00:00:00Z'),
			true,
		],
		['waits for the last retry', {}, { attempts: 1, maxAttempts: 3 } as DBScheduledJob, null, false],
		['stays off unless the owner turned it on', { autoFixRefreshFailures: false }, lastAttempt, null, false],
		[
			'tries only once per failure streak',
			{ autoFixAttemptedAt: attemptedAt },
			lastAttempt,
			new Date('2026-11-30T00:00:00Z'),
			false,
		],
	])('%s', async (_case, storyFields, job, refreshedAt, expected) => {
		mocks.getStoryById.mockResolvedValue({
			...LIVE_STORY,
			autoFixRefreshFailures: true,
			autoFixAttemptedAt: null,
			...storyFields,
		});
		mocks.getStoryDataCachedAt.mockResolvedValue(refreshedAt);

		await expect(storyRefreshHandler({ storyId: 'story-1' }, job)).rejects.toThrow('revenue');

		expect(mocks.enqueueOnce).toHaveBeenCalledTimes(expected ? 1 : 0);
		if (expected) {
			expect(mocks.enqueueOnce).toHaveBeenCalledWith(
				expect.objectContaining({
					name: STORY_AUTO_FIX_JOB_NAME,
					payload: { storyId: 'story-1', errorMessage: 'column "revenue" does not exist' },
					maxAttempts: 1,
				}),
			);
			expect(mocks.updateStoryAutoFix).toHaveBeenCalledWith('story-1', { autoFixAttemptedAt: expect.any(Date) });
		}
	});
});
