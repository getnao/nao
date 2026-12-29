import { CronExpressionParser } from 'cron-parser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getStoryById: vi.fn(),
	getByStoryId: vi.fn(),
	getUserPreferences: vi.fn(),
	hasStoryHealthAlert: vi.fn(),
	notifyStoryCostOverLimit: vi.fn(),
	listStoryActivities: vi.fn(),
	listStoryRefreshTimes: vi.fn(),
	listStoryCostByDay: vi.fn(),
	getActivityCosts: vi.fn(),
	getLatestStoryActivityStart: vi.fn(),
	listProjectStories: vi.fn(),
	countProjectRefreshes: vi.fn(),
	countStoryViewsByReader: vi.fn(),
	countStoryViewsByDay: vi.fn(),
	getLastStoryViews: vi.fn(),
	listProjectsWithStoryInferences: vi.fn(),
	updateStoryDailyCostLimit: vi.fn(),
	archiveByStoryId: vi.fn(),
	unarchiveByStoryId: vi.fn(),
	rehomeUnarchivedStory: vi.fn(),
	updateStoryLiveSettings: vi.fn(),
	unscheduleStoryRefreshJob: vi.fn(),
	syncStoryScheduledJobs: vi.fn(),
	listProjectPublicLinkStoryIds: vi.fn(async (): Promise<string[]> => []),
	turnOffStoryPublicLinks: vi.fn(),
	setStoryPublicLink: vi.fn(),
}));

vi.mock('../../src/services/story-public-link.service', () => ({ setStoryPublicLink: mocks.setStoryPublicLink }));
vi.mock('../../src/queries/story-public-link.queries', () => ({
	listProjectPublicLinkStoryIds: mocks.listProjectPublicLinkStoryIds,
	turnOffStoryPublicLinks: mocks.turnOffStoryPublicLinks,
}));
vi.mock('../../src/queries/story.queries', () => ({
	getStoryById: mocks.getStoryById,
	archiveByStoryId: mocks.archiveByStoryId,
	unarchiveByStoryId: mocks.unarchiveByStoryId,
}));
vi.mock('../../src/queries/story-folder.queries', () => ({ rehomeUnarchivedStory: mocks.rehomeUnarchivedStory }));
vi.mock('../../src/services/story-refresh.service', () => ({
	updateStoryLiveSettings: mocks.updateStoryLiveSettings,
	unscheduleStoryRefreshJob: mocks.unscheduleStoryRefreshJob,
	syncStoryScheduledJobs: mocks.syncStoryScheduledJobs,
}));
vi.mock('../../src/queries/story-delivery.queries', () => ({ getByStoryId: mocks.getByStoryId }));
vi.mock('../../src/queries/user-preference.queries', () => ({ getUserPreferences: mocks.getUserPreferences }));
vi.mock('../../src/queries/notification.queries', () => ({
	hasStoryHealthAlert: mocks.hasStoryHealthAlert,
}));
vi.mock('../../src/services/notification.service', () => ({
	notifyStoryCostOverLimit: mocks.notifyStoryCostOverLimit,
}));
vi.mock('../../src/services/scheduler.service', () => ({
	nextCronTick: (cron: string, after: Date) =>
		CronExpressionParser.parse(cron, { currentDate: after }).next().toDate(),
}));
vi.mock('../../src/queries/story-monitoring.queries', () => ({
	listStoryActivities: mocks.listStoryActivities,
	listStoryRefreshTimes: mocks.listStoryRefreshTimes,
	listStoryCostByDay: mocks.listStoryCostByDay,
	getActivityCosts: mocks.getActivityCosts,
	getLatestStoryActivityStart: mocks.getLatestStoryActivityStart,
	listProjectStories: mocks.listProjectStories,
	countProjectRefreshes: mocks.countProjectRefreshes,
	countStoryViewsByReader: mocks.countStoryViewsByReader,
	countStoryViewsByDay: mocks.countStoryViewsByDay,
	getLastStoryViews: mocks.getLastStoryViews,
	listProjectsWithStoryInferences: mocks.listProjectsWithStoryInferences,
	updateStoryDailyCostLimit: mocks.updateStoryDailyCostLimit,
}));

import {
	alertStoriesOverCostLimit,
	applyStoryAdminAction,
	getStoriesMonitoring,
	getStoryMonitoring,
	getUnseenTabs,
} from '../../src/services/story-monitoring.service';

const NOW = new Date('2026-11-27T10:30:00Z');
const HOUR_MS = 60 * 60_000;
const STORY = {
	id: 'story-id',
	projectId: 'project-id',
	title: 'Orders',
	isLive: true,
	archivedAt: null,
	cacheSchedule: '0 * * * *',
	cacheScheduleDescription: 'Every hour',
	dailyCostLimitUsd: null,
};

function activity(hoursAgo: number, overrides: Record<string, unknown> = {}) {
	const startedAt = new Date(Date.UTC(2026, 10, 27, 10) - hoursAgo * HOUR_MS);
	return {
		id: `run-${hoursAgo}`,
		status: 'completed',
		trigger: 'schedule',
		startedAt,
		completedAt: new Date(startedAt.getTime() + 20_000),
		errorMessage: null,
		payload: { queriesRefreshed: 1, steps: [] },
		actorName: null,
		...overrides,
	};
}

function projectStory(id: string, overrides: Record<string, unknown> = {}) {
	return {
		id,
		title: `Story ${id}`,
		chatId: null,
		isLive: true,
		archivedAt: null,
		cacheSchedule: '0 * * * *',
		cacheScheduleDescription: 'Every hour',
		dailyCostLimitUsd: null,
		ownerId: 'owner-id',
		ownerName: 'Owner',
		...overrides,
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
	mocks.getStoryById.mockResolvedValue(STORY);
	mocks.getByStoryId.mockResolvedValue(null);
	mocks.getUserPreferences.mockResolvedValue({});
	mocks.getLatestStoryActivityStart.mockResolvedValue(null);
	mocks.listStoryCostByDay.mockResolvedValue([]);
	mocks.getActivityCosts.mockResolvedValue(new Map());
	mocks.listStoryRefreshTimes.mockResolvedValue([]);
	mocks.hasStoryHealthAlert.mockResolvedValue(false);
});

afterEach(() => {
	vi.useRealTimers();
});

describe('getStoryMonitoring', () => {
	it('marks the scheduled hours no refresh started in as missed', async () => {
		mocks.listStoryActivities.mockImplementation(async (_storyId: string, type: string) =>
			type === 'story.refreshed' ? [activity(4), activity(3), activity(1), activity(0)] : [],
		);

		const monitoring = await getStoryMonitoring('story-id', 'user-id');

		expect(monitoring.refresh.runsPerDay).toBe(24);
		expect(monitoring.refresh.runs.filter((run) => run.status === 'missed').map((run) => run.startedAt)).toEqual([
			new Date('2026-11-27T08:00:00Z'),
		]);
		expect(monitoring.refresh.nextAt).toEqual(new Date('2026-11-27T11:00:00Z'));
	});

	it('shows a send that reached some channels and failed on others as partial', async () => {
		mocks.getByStoryId.mockResolvedValue({ enabled: true, cron: null, channels: ['email', 'slack'] });
		mocks.listStoryActivities.mockImplementation(async (_storyId: string, type: string) =>
			type === 'story.delivered'
				? [
						activity(2, {
							status: 'failed',
							errorMessage: 'slack: channel_not_found',
							payload: {
								recipients: 3,
								channels: [
									{ channel: 'email', sent: 3, failed: 0 },
									{ channel: 'slack', sent: 0, failed: 1, error: 'channel_not_found' },
								],
							},
						}),
					]
				: [],
		);

		const monitoring = await getStoryMonitoring('story-id', 'user-id');

		expect(monitoring.delivery?.runs.map((run) => run.status)).toEqual(['partial']);
		expect(monitoring.delivery?.nextAt).toEqual(new Date('2026-11-27T11:00:00Z'));
	});
});

describe('getUnseenTabs', () => {
	it.each([
		{ seenHoursAgo: undefined, unseen: true },
		{ seenHoursAgo: 2, unseen: true },
		{ seenHoursAgo: 0, unseen: false },
	])('flags a failure newer than the last visit ($seenHoursAgo hours ago)', async ({ seenHoursAgo, unseen }) => {
		mocks.getUserPreferences.mockResolvedValue({
			storyMonitoringSeenAt:
				seenHoursAgo === undefined ? {} : { 'story-id': { refreshes: NOW.getTime() - seenHoursAgo * HOUR_MS } },
		});
		mocks.getLatestStoryActivityStart.mockImplementation(async (_storyId: string, type: string) =>
			type === 'story.refreshed' ? new Date(NOW.getTime() - HOUR_MS) : null,
		);

		await expect(getUnseenTabs('story-id', 'user-id')).resolves.toEqual({ refreshes: unseen, deliveries: false });
	});
});

describe('alertStoriesOverCostLimit', () => {
	it('alerts the owner of a story over its limit once per day, yesterday included', async () => {
		mocks.listProjectsWithStoryInferences.mockResolvedValue(['project-id']);
		mocks.listStoryCostByDay.mockResolvedValue([
			{ storyId: 'over', day: '2026-11-27', costUsd: 2.5, tokens: 1 },
			{ storyId: 'custom-limit', day: '2026-11-27', costUsd: 2.5, tokens: 1 },
			{ storyId: 'already-alerted', day: '2026-11-27', costUsd: 9, tokens: 1 },
			{ storyId: 'over', day: '2026-11-26', costUsd: 3, tokens: 1 },
		]);
		mocks.listProjectStories.mockResolvedValue([
			projectStory('over'),
			projectStory('custom-limit', { dailyCostLimitUsd: 5 }),
			projectStory('already-alerted'),
		]);
		mocks.countProjectRefreshes.mockResolvedValue([
			{ storyId: 'over', day: '2026-11-27', status: 'completed', runs: 7 },
			{ storyId: 'over', day: '2026-11-26', status: 'completed', runs: 4 },
		]);
		mocks.hasStoryHealthAlert.mockImplementation(
			async (_ownerId: string, storyId: string, _reason: string, day: string) =>
				storyId === 'already-alerted' || day === '2026-11-25',
		);

		await alertStoriesOverCostLimit();

		expect(mocks.notifyStoryCostOverLimit.mock.calls.map(([alert]) => alert)).toEqual([
			expect.objectContaining({ storyId: 'over', day: '2026-11-27', costUsd: 2.5, limitUsd: 2, refreshes: 7 }),
			expect.objectContaining({ storyId: 'over', day: '2026-11-26', costUsd: 3, refreshes: 4 }),
		]);
		expect(mocks.listStoryCostByDay).toHaveBeenCalledWith('project-id', new Date('2026-11-26T00:00:00Z'));
	});
});

describe('getStoriesMonitoring', () => {
	it('summarizes every story and compares the last 14 days with the 14 before', async () => {
		mocks.listProjectStories.mockResolvedValue([projectStory('read'), projectStory('unread', { archivedAt: NOW })]);
		mocks.countProjectRefreshes.mockResolvedValue([
			{ storyId: 'read', day: '2026-11-26', status: 'completed', runs: 3 },
			{ storyId: 'read', day: '2026-11-26', status: 'failed', runs: 1 },
			{ storyId: 'read', day: '2026-11-01', status: 'completed', runs: 2 },
		]);
		mocks.listStoryCostByDay.mockResolvedValue([{ storyId: 'read', day: '2026-11-27', costUsd: 1.4, tokens: 10 }]);
		mocks.countStoryViewsByReader.mockImplementation(async (_projectId: string, _since: Date, until?: Date) =>
			until ? [] : [{ storyId: 'read', readerId: 'reader-id', views: 5 }],
		);
		mocks.countStoryViewsByDay.mockResolvedValue([{ day: '2026-11-27', views: 5, readers: 1 }]);
		mocks.getLastStoryViews.mockResolvedValue(new Map([['read', NOW]]));
		mocks.listProjectPublicLinkStoryIds.mockResolvedValueOnce(['read']);

		const monitoring = await getStoriesMonitoring('project-id');

		expect(monitoring.kpis.refreshes).toEqual({ current: 4, previous: 2 });
		expect(monitoring.kpis.readers).toEqual({ current: 1, previous: 0 });
		expect(monitoring.daily).toHaveLength(14);
		expect(monitoring.stories).toEqual([
			expect.objectContaining({
				id: 'read',
				status: 'live',
				views: 5,
				readers: 1,
				failureRate: 0.25,
				costPerDay: expect.closeTo(0.2),
				hasPublicLink: true,
			}),
			expect.objectContaining({
				id: 'unread',
				status: 'archived',
				views: 0,
				lastReadAt: null,
				schedule: '—',
				hasPublicLink: false,
			}),
		]);
	});
});

describe('applyStoryAdminAction', () => {
	const admin = { id: 'admin-id', role: 'admin' as const, projectId: 'project-id', canEnablePublicLinks: true };
	const goLive = {
		isLive: true,
		isLiveTextDynamic: false,
		cacheSchedule: '0 9 * * 1',
		cacheScheduleDescription: null,
	};

	beforeEach(() => {
		mocks.listProjectStories.mockResolvedValue([
			projectStory('live'),
			projectStory('archived', { archivedAt: NOW, ownerId: 'other-owner-id' }),
		]);
	});

	it('archives the stories still in use, and stops the refreshes of every story', async () => {
		const result = await applyStoryAdminAction('project-id', ['live', 'archived'], { type: 'archive' }, admin);

		expect(result).toEqual({ updated: ['live', 'archived'], failed: [] });
		expect(mocks.archiveByStoryId.mock.calls).toEqual([['live']]);
		expect(mocks.unscheduleStoryRefreshJob.mock.calls).toEqual([['live'], ['archived']]);
	});

	it('turns off the public link of each story of the project, archived or not, as the acting admin', async () => {
		const result = await applyStoryAdminAction(
			'project-id',
			['live', 'archived', 'other-project'],
			{ type: 'disable_public_link' },
			{ ...admin, canEnablePublicLinks: false },
		);

		expect(result.updated).toEqual(['live', 'archived']);
		expect(mocks.turnOffStoryPublicLinks.mock.calls).toEqual([
			[['live'], { userId: 'admin-id', projectId: 'project-id' }],
			[['archived'], { userId: 'admin-id', projectId: 'project-id' }],
		]);
	});

	it.each([
		['the acting admin from Monitoring', admin, 1],
		['an admin through an MCP client', { ...admin, canEnablePublicLinks: false }, 0],
	])('turns on public links only for %s', async (_label, actor, calls) => {
		const result = await applyStoryAdminAction('project-id', ['live'], { type: 'enable_public_link' }, actor);

		expect(result.updated).toHaveLength(calls);
		expect(mocks.setStoryPublicLink).toHaveBeenCalledTimes(calls);
		if (calls) {
			expect(mocks.setStoryPublicLink).toHaveBeenCalledWith(expect.objectContaining({ id: 'live' }), actor, true);
		}
	});

	it('keeps a story archived when its restore fails halfway, so a retry starts again', async () => {
		mocks.syncStoryScheduledJobs.mockRejectedValueOnce(new Error('The job could not be saved.'));

		const result = await applyStoryAdminAction('project-id', ['archived'], { type: 'restore' }, admin);

		expect(result.failed).toEqual([
			{ storyId: 'archived', title: 'Story archived', error: 'The job could not be saved.' },
		]);
		expect(mocks.unarchiveByStoryId).not.toHaveBeenCalled();
	});

	it('restores an archived story to its owner and reschedules it, leaving the others in their folder', async () => {
		await applyStoryAdminAction('project-id', ['live', 'archived'], { type: 'restore' }, admin);

		expect(mocks.unarchiveByStoryId.mock.calls).toEqual([['archived']]);
		expect(mocks.rehomeUnarchivedStory.mock.calls).toEqual([['other-owner-id', 'project-id', 'archived']]);
		expect(mocks.syncStoryScheduledJobs.mock.calls).toEqual([['archived']]);
	});

	it('reports each story that refuses the change and still updates the others', async () => {
		mocks.updateStoryLiveSettings.mockImplementation(async (storyId: string) => {
			if (storyId === 'frozen') {
				throw new Error('This story has no saved queries to rerun.');
			}
		});
		mocks.listProjectStories.mockResolvedValue([
			projectStory('live'),
			projectStory('frozen'),
			projectStory('archived', { archivedAt: NOW }),
		]);

		const result = await applyStoryAdminAction(
			'project-id',
			['live', 'frozen', 'archived', 'other-project'],
			{ type: 'set_schedule', settings: goLive },
			admin,
		);

		expect(result).toEqual({
			updated: ['live'],
			failed: [
				{ storyId: 'frozen', title: 'Story frozen', error: 'This story has no saved queries to rerun.' },
				{
					storyId: 'archived',
					title: 'Story archived',
					error: 'An archived story cannot go live. Restore it first.',
				},
				{ storyId: 'other-project', title: null, error: 'Story not found.' },
			],
		});
	});

	it('sets the same daily cost limit on every story', async () => {
		await applyStoryAdminAction('project-id', ['live', 'archived'], { type: 'set_cost_limit', limitUsd: 5 }, admin);

		expect(mocks.updateStoryDailyCostLimit.mock.calls).toEqual([
			['live', 5],
			['archived', 5],
		]);
	});
});
