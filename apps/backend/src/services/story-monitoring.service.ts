import * as notificationQueries from '../queries/notification.queries';
import * as storyQueries from '../queries/story.queries';
import * as storyDeliveryQueries from '../queries/story-delivery.queries';
import * as storyFolderQueries from '../queries/story-folder.queries';
import * as monitoringQueries from '../queries/story-monitoring.queries';
import * as storyPublicLinkQueries from '../queries/story-public-link.queries';
import * as userPreferenceQueries from '../queries/user-preference.queries';
import type {
	StoriesMonitoring,
	StoryAdminAction,
	StoryAdminActionResult,
	StoryDeliveryActivityPayload,
	StoryDeliveryRun,
	StoryMonitoring,
	StoryMonitoringDay,
	StoryMonitoringRow,
	StoryMonitoringTab,
	StoryRefreshActivityPayload,
	StoryRefreshRun,
} from '../types/story-monitoring';
import { DEFAULT_STORY_DAILY_COST_LIMIT_USD } from '../types/story-monitoring';
import { durationBetween, listUtcDays, percentile, ratio, startOfUtcDay } from '../utils/monitoring-stats';
import { notifyStoryCostOverLimit } from './notification.service';
import { nextCronTick } from './scheduler.service';
import type { PublicLinkActor } from './story-public-link.service';
import { setStoryPublicLink } from './story-public-link.service';
import { syncStoryScheduledJobs, unscheduleStoryRefreshJob, updateStoryLiveSettings } from './story-refresh.service';

const DAY_MS = 24 * 60 * 60_000;
const PERIOD_DAYS = 14;
const DELIVERY_RUN_LIMIT = 12;
/** A scheduled refresh may start this late before its slot counts as missed. */
const MISSED_GRACE_MS = 2 * 60_000;
const MAX_CRON_TICKS = 2_000;

type ActivityRow = Awaited<ReturnType<typeof monitoringQueries.listStoryActivities>>[number];

/** What the story's editor sees in its monitoring panel: refreshes, deliveries, cost and what failed since they looked. */
export async function getStoryMonitoring(storyId: string, userId: string, now = new Date()): Promise<StoryMonitoring> {
	const story = await storyQueries.getStoryById(storyId);
	const projectId = story && (story.projectId ?? (await storyQueries.getStoryProjectId(storyId)));
	if (!story || !projectId) {
		throw new Error(`Story not found: ${storyId}`);
	}
	const cron = story.isLive && !story.archivedAt ? story.cacheSchedule : null;
	const runsPerDay = cron ? countRunsPerDay(cron, now) : 0;
	const windowStart = new Date(now.getTime() - runWindowDays(runsPerDay) * DAY_MS);
	const previousSince = startOfUtcDay(now.getTime() - (2 * PERIOD_DAYS - 1) * DAY_MS);

	const [runs, refreshTimes, deliveries, costs, delivery, unseen] = await Promise.all([
		monitoringQueries.listStoryActivities(storyId, 'story.refreshed', windowStart),
		monitoringQueries.listStoryRefreshTimes(storyId, previousSince),
		monitoringQueries.listStoryActivities(storyId, 'story.delivered', previousSince, DELIVERY_RUN_LIMIT),
		monitoringQueries.listStoryCostByDay(projectId, previousSince, storyId),
		storyDeliveryQueries.getByStoryId(storyId),
		getUnseenTabs(storyId, userId, now),
	]);
	const runCosts = await monitoringQueries.getActivityCosts(
		projectId,
		runs.map((run) => run.id),
	);
	const days = buildDays(previousSince, now, refreshTimes, costs);
	const deliveryCron = delivery?.cron ?? cron;
	const lastRefreshAt = refreshTimes.reduce<Date | null>(
		(latest, run) => (!latest || run.startedAt > latest ? run.startedAt : latest),
		null,
	);

	return {
		title: story.title,
		isLive: story.isLive && !story.archivedAt,
		dailyCostLimitUsd: story.dailyCostLimitUsd ?? DEFAULT_STORY_DAILY_COST_LIMIT_USD,
		refresh: {
			cron,
			scheduleDescription: cron ? story.cacheScheduleDescription : null,
			runsPerDay,
			lastAt: lastRefreshAt,
			nextAt: cron ? nextCronTick(cron, now) : null,
			windowStart,
			runs: withMissedRuns(
				runs.map((run) => toRefreshRun(run, runCosts.get(run.id))),
				cron,
				now,
			),
		},
		delivery: delivery && {
			enabled: delivery.enabled,
			cron: delivery.cron,
			scheduleDescription: delivery.scheduleDescription,
			channels: delivery.channels,
			lastAt: deliveries.at(-1)?.startedAt ?? null,
			nextAt: delivery.enabled && deliveryCron ? nextCronTick(deliveryCron, now) : null,
			runs: deliveries.map(toDeliveryRun),
		},
		days: days.slice(PERIOD_DAYS),
		previousDays: days.slice(0, PERIOD_DAYS),
		unseen,
	};
}

/** Whether a refresh or delivery failed since the user last opened that tab of the story's panel. */
export async function getUnseenTabs(
	storyId: string,
	userId: string,
	now = new Date(),
): Promise<Record<StoryMonitoringTab, boolean>> {
	const seenAt = (await userPreferenceQueries.getUserPreferences(userId)).storyMonitoringSeenAt?.[storyId] ?? {};
	const oldestNews = now.getTime() - PERIOD_DAYS * DAY_MS;
	const [refreshFailedAt, deliveryFailedAt] = await Promise.all([
		monitoringQueries.getLatestStoryActivityStart(storyId, 'story.refreshed', 'failed'),
		monitoringQueries.getLatestStoryActivityStart(storyId, 'story.delivered', 'failed'),
	]);
	const isNews = (failedAt: Date | null, tab: StoryMonitoringTab) =>
		!!failedAt && failedAt.getTime() > Math.max(seenAt[tab] ?? 0, oldestNews);
	return {
		refreshes: isNews(refreshFailedAt, 'refreshes'),
		deliveries: isNews(deliveryFailedAt, 'deliveries'),
	};
}

export async function markStoryMonitoringSeen(storyId: string, userId: string, tab: StoryMonitoringTab) {
	await userPreferenceQueries.mutateUserPreferences(userId, (current) => ({
		...current,
		storyMonitoringSeenAt: {
			...current.storyMonitoringSeenAt,
			[storyId]: { ...current.storyMonitoringSeenAt?.[storyId], [tab]: Date.now() },
		},
	}));
}

/** Null goes back to the default limit. */
export async function setStoryDailyCostLimit(storyId: string, limitUsd: number | null): Promise<void> {
	await monitoringQueries.updateStoryDailyCostLimit(storyId, limitUsd);
}

/** MCP clients may turn public links off but never on, so they can't make stories public. */
export type StoryAdminActor = PublicLinkActor & { canEnablePublicLinks: boolean };

/** One admin change on several stories of the project; a story that refuses it does not stop the others. */
export async function applyStoryAdminAction(
	projectId: string,
	storyIds: string[],
	action: StoryAdminAction,
	actor: StoryAdminActor,
): Promise<StoryAdminActionResult> {
	const stories = new Map((await monitoringQueries.listProjectStories(projectId)).map((story) => [story.id, story]));
	const result: StoryAdminActionResult = { updated: [], failed: [] };
	for (const storyId of new Set(storyIds)) {
		const story = stories.get(storyId);
		try {
			if (!story) {
				throw new Error('Story not found.');
			}
			await applyActionToStory(projectId, story, action, actor);
			result.updated.push(storyId);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			result.failed.push({ storyId, title: story?.title ?? null, error: message });
		}
	}
	return result;
}

/**
 * Tells each story's owner, once per UTC day, when the story's model cost that day went over its daily limit.
 * Yesterday is checked too, so spend after the last hourly check of a day still raises its alert.
 */
export async function alertStoriesOverCostLimit(now = new Date()): Promise<void> {
	const yesterday = startOfUtcDay(now.getTime() - DAY_MS);
	for (const projectId of await monitoringQueries.listProjectsWithStoryInferences(yesterday)) {
		const costs = await monitoringQueries.listStoryCostByDay(projectId, yesterday);
		const stories = new Map(
			(await monitoringQueries.listProjectStories(projectId)).map((story) => [story.id, story]),
		);
		const refreshes = await monitoringQueries.countProjectRefreshes(projectId, yesterday);
		for (const { storyId, day, costUsd } of costs) {
			const story = stories.get(storyId);
			const limitUsd = story?.dailyCostLimitUsd ?? DEFAULT_STORY_DAILY_COST_LIMIT_USD;
			if (!story?.ownerId || costUsd <= limitUsd) {
				continue;
			}
			if (await notificationQueries.hasStoryHealthAlert(story.ownerId, storyId, 'cost', day)) {
				continue;
			}
			await notifyStoryCostOverLimit({
				projectId,
				ownerId: story.ownerId,
				storyId,
				storyTitle: story.title,
				costUsd,
				limitUsd,
				day,
				refreshes: refreshes
					.filter((row) => row.storyId === storyId && row.day === day)
					.reduce((total, row) => total + Number(row.runs), 0),
			});
		}
	}
}

/** Every story of the project over the last 14 days: who reads it, how its refreshes go and what it costs. */
export async function getStoriesMonitoring(projectId: string, now = new Date()): Promise<StoriesMonitoring> {
	const since = startOfUtcDay(now.getTime() - (PERIOD_DAYS - 1) * DAY_MS);
	const previousSince = new Date(since.getTime() - PERIOD_DAYS * DAY_MS);
	const [stories, refreshes, costs, readers, previousReaders, viewsByDay, lastViews, publicLinkStoryIds] =
		await Promise.all([
			monitoringQueries.listProjectStories(projectId),
			monitoringQueries.countProjectRefreshes(projectId, previousSince),
			monitoringQueries.listStoryCostByDay(projectId, previousSince),
			monitoringQueries.countStoryViewsByReader(projectId, since),
			monitoringQueries.countStoryViewsByReader(projectId, previousSince, since),
			monitoringQueries.countStoryViewsByDay(projectId, previousSince),
			monitoringQueries.getLastStoryViews(projectId),
			storyPublicLinkQueries.listProjectPublicLinkStoryIds(projectId),
		]);
	const publicStoryIds = new Set(publicLinkStoryIds);
	const days = listUtcDays(previousSince, now);
	const currentDays = new Set(days.slice(PERIOD_DAYS));
	const daily = days.map((day) => ({ day, views: 0, readers: 0, refreshes: 0, failedRefreshes: 0, costUsd: 0 }));
	const dailyByDay = new Map(daily.map((entry) => [entry.day, entry]));
	for (const row of viewsByDay) {
		const entry = dailyByDay.get(row.day);
		if (entry) {
			entry.views = Number(row.views);
			entry.readers = Number(row.readers);
		}
	}
	for (const row of refreshes) {
		const entry = dailyByDay.get(row.day);
		if (entry) {
			entry.refreshes += Number(row.runs);
			entry.failedRefreshes += row.status === 'failed' ? Number(row.runs) : 0;
		}
	}
	for (const row of costs) {
		const entry = dailyByDay.get(row.day);
		if (entry) {
			entry.costUsd += row.costUsd;
		}
	}
	const sumOver = (entries: typeof daily, key: 'views' | 'refreshes' | 'failedRefreshes' | 'costUsd') =>
		entries.reduce((total, entry) => total + entry[key], 0);
	const current = daily.slice(PERIOD_DAYS);
	const previous = daily.slice(0, PERIOD_DAYS);
	const countReaders = (rows: typeof readers) => new Set(rows.map((row) => row.readerId).filter(Boolean)).size;
	const currentRefreshes = groupByStory(refreshes.filter((row) => currentDays.has(row.day)));
	const costsByStory = groupByStory(costs);
	const readersByStory = groupByStory(readers);

	return {
		kpis: {
			views: { current: sumOver(current, 'views'), previous: sumOver(previous, 'views') },
			readers: { current: countReaders(readers), previous: countReaders(previousReaders) },
			refreshes: { current: sumOver(current, 'refreshes'), previous: sumOver(previous, 'refreshes') },
			failedRefreshes: {
				current: sumOver(current, 'failedRefreshes'),
				previous: sumOver(previous, 'failedRefreshes'),
			},
			costUsd: { current: sumOver(current, 'costUsd'), previous: sumOver(previous, 'costUsd') },
		},
		daily: current,
		stories: stories.map((story) =>
			buildStoryRow(story, {
				days: [...currentDays],
				refreshes: currentRefreshes.get(story.id) ?? [],
				costs: costsByStory.get(story.id) ?? [],
				readers: readersByStory.get(story.id) ?? [],
				lastReadAt: lastViews.get(story.id) ?? null,
				hasPublicLink: publicStoryIds.has(story.id),
			}),
		),
	};
}

async function applyActionToStory(
	projectId: string,
	story: monitoringQueries.MonitoredStoryRow,
	action: StoryAdminAction,
	actor: StoryAdminActor,
): Promise<void> {
	switch (action.type) {
		case 'archive':
			return archiveStory(story);
		case 'restore':
			return restoreArchivedStory(projectId, story);
		case 'set_schedule':
			if (action.settings.isLive && story.archivedAt) {
				throw new Error('An archived story cannot go live. Restore it first.');
			}
			return updateStoryLiveSettings(story.id, action.settings);
		case 'set_cost_limit':
			return monitoringQueries.updateStoryDailyCostLimit(story.id, action.limitUsd);
		case 'enable_public_link':
			return enablePublicLink(story, actor);
		case 'disable_public_link':
			return storyPublicLinkQueries.turnOffStoryPublicLinks([story.id], { userId: actor.id, projectId });
	}
}

async function enablePublicLink(story: monitoringQueries.MonitoredStoryRow, actor: StoryAdminActor) {
	if (!actor.canEnablePublicLinks) {
		throw new Error('Public links can only be turned on from nao.');
	}
	await setStoryPublicLink(story, actor, true);
}

/** Unscheduling runs on an archived story too, so a retry finishes an archive that failed halfway. */
async function archiveStory(story: monitoringQueries.MonitoredStoryRow): Promise<void> {
	if (!story.archivedAt) {
		await storyQueries.archiveByStoryId(story.id);
	}
	await unscheduleStoryRefreshJob(story.id);
}

/**
 * The story goes back to its owner's stories, and a live one gets its refresh schedule back.
 * It stays archived until both are done, so a retry starts again from a restore that failed halfway.
 */
export async function restoreArchivedStory(
	projectId: string,
	story: Pick<monitoringQueries.MonitoredStoryRow, 'id' | 'ownerId' | 'archivedAt'>,
): Promise<void> {
	if (!story.archivedAt) {
		return;
	}
	if (story.ownerId) {
		await storyFolderQueries.rehomeUnarchivedStory(story.ownerId, projectId, story.id);
	}
	await syncStoryScheduledJobs(story.id);
	await storyQueries.unarchiveByStoryId(story.id);
}

function buildStoryRow(
	story: monitoringQueries.MonitoredStoryRow,
	usage: {
		days: string[];
		refreshes: Awaited<ReturnType<typeof monitoringQueries.countProjectRefreshes>>;
		costs: monitoringQueries.StoryCostRow[];
		readers: Awaited<ReturnType<typeof monitoringQueries.countStoryViewsByReader>>;
		lastReadAt: Date | null;
		hasPublicLink: boolean;
	},
): StoryMonitoringRow {
	const costByDay = new Map(usage.costs.map((row) => [row.day, row.costUsd]));
	const dailyCost = usage.days.map((day) => costByDay.get(day) ?? 0);
	const runs = usage.refreshes.reduce((total, row) => total + Number(row.runs), 0);
	const failed = usage.refreshes
		.filter((row) => row.status === 'failed')
		.reduce((total, row) => total + Number(row.runs), 0);
	const status = story.archivedAt ? 'archived' : story.isLive ? 'live' : 'not_live';
	return {
		id: story.id,
		slug: story.slug,
		chatId: story.chatId,
		title: story.title,
		owner: story.ownerName ?? 'Unknown',
		status,
		schedule: status === 'live' ? (story.cacheScheduleDescription ?? story.cacheSchedule ?? 'Manual') : '—',
		hasPublicLink: usage.hasPublicLink,
		views: usage.readers.reduce((total, row) => total + Number(row.views), 0),
		readers: usage.readers.filter((row) => row.readerId).length,
		lastReadAt: usage.lastReadAt,
		refreshes: runs,
		failureRate: ratio(failed, runs),
		costPerDay: dailyCost.slice(-7).reduce((total, cost) => total + cost, 0) / 7,
		limit: story.dailyCostLimitUsd ?? DEFAULT_STORY_DAILY_COST_LIMIT_USD,
		dailyCost,
	};
}

function groupByStory<T extends { storyId: string | null }>(rows: T[]): Map<string, T[]> {
	const groups = new Map<string, T[]>();
	for (const row of rows) {
		if (row.storyId) {
			groups.set(row.storyId, [...(groups.get(row.storyId) ?? []), row]);
		}
	}
	return groups;
}

function toRefreshRun(run: ActivityRow, cost?: { costUsd: number; tokens: number }): StoryRefreshRun {
	const payload = run.payload as StoryRefreshActivityPayload | null;
	return {
		id: run.id,
		status: run.status,
		trigger: run.trigger,
		actorName: run.trigger === 'manual' ? run.actorName : null,
		startedAt: run.startedAt,
		durationMs: durationBetween(run.startedAt, run.completedAt),
		costUsd: cost?.costUsd ?? 0,
		tokens: cost?.tokens ?? 0,
		steps: payload?.steps ?? [],
		error: run.errorMessage,
	};
}

function toDeliveryRun(run: ActivityRow): StoryDeliveryRun {
	const payload = run.payload as StoryDeliveryActivityPayload | null;
	const channels = payload?.channels ?? [];
	const reachedSome = channels.some((channel) => channel.sent > 0);
	const failedSome = channels.some((channel) => channel.failed > 0);
	return {
		id: run.id,
		status:
			(run.status === 'failed' && reachedSome) || (run.status === 'completed' && failedSome)
				? 'partial'
				: run.status,
		startedAt: run.startedAt,
		recipients: payload?.recipients ?? 0,
		channels,
		refreshFailed: payload?.refreshFailed ?? false,
		error: run.errorMessage,
	};
}

/** Scheduled slots no refresh started in, from the first scheduled refresh shown onwards. */
function withMissedRuns(runs: StoryRefreshRun[], cron: string | null, now: Date): StoryRefreshRun[] {
	const scheduledStarts = runs.filter((run) => run.trigger === 'schedule').map((run) => run.startedAt.getTime());
	if (!cron || scheduledStarts.length === 0) {
		return runs;
	}
	const slots = listCronTicks(cron, new Date(scheduledStarts[0]), new Date(now.getTime() - MISSED_GRACE_MS));
	const missed = slots.filter((slot, index) => {
		const slotEnd = slots[index + 1]?.getTime() ?? Infinity;
		return !scheduledStarts.some((start) => start >= slot.getTime() && start < slotEnd);
	});
	return [...runs, ...missed.map(missedRun)].sort(
		(left, right) => left.startedAt.getTime() - right.startedAt.getTime(),
	);
}

function missedRun(startedAt: Date): StoryRefreshRun {
	return {
		id: `missed:${startedAt.toISOString()}`,
		status: 'missed',
		trigger: 'schedule',
		actorName: null,
		startedAt,
		durationMs: null,
		costUsd: 0,
		tokens: 0,
		steps: [],
		error: null,
	};
}

function buildDays(
	since: Date,
	now: Date,
	refreshes: Awaited<ReturnType<typeof monitoringQueries.listStoryRefreshTimes>>,
	costs: monitoringQueries.StoryCostRow[],
): StoryMonitoringDay[] {
	const costByDay = new Map(costs.map((row) => [row.day, row]));
	return listUtcDays(since, now).map((day) => {
		const dayRuns = refreshes.filter((run) => run.startedAt.toISOString().startsWith(day));
		const durations = dayRuns.flatMap((run) => durationBetween(run.startedAt, run.completedAt) ?? []);
		return {
			day,
			costUsd: costByDay.get(day)?.costUsd ?? 0,
			tokens: costByDay.get(day)?.tokens ?? 0,
			refreshes: dayRuns.length,
			failedRefreshes: dayRuns.filter((run) => run.status === 'failed').length,
			durationP50Ms: percentile(durations, 0.5),
		};
	});
}

function countRunsPerDay(cron: string, now: Date): number {
	return listCronTicks(cron, now, new Date(now.getTime() + 7 * DAY_MS)).length / 7;
}

/** Cron slots after `after` up to `until`, capped so a every-minute schedule stays cheap. */
function listCronTicks(cron: string, after: Date, until: Date): Date[] {
	const ticks: Date[] = [];
	for (let tick = nextCronTick(cron, after); tick && tick <= until && ticks.length < MAX_CRON_TICKS; ) {
		ticks.push(tick);
		tick = nextCronTick(cron, tick);
	}
	return ticks;
}

/** Keeps a few hundred runs in view: a day of a dense schedule, eight weeks of a daily one. */
function runWindowDays(runsPerDay: number): number {
	if (runsPerDay > 24) {
		return 1;
	}
	return runsPerDay >= 2 || runsPerDay === 0 ? PERIOD_DAYS : 56;
}
