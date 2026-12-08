import type { DBScheduledJob } from '../db/abstractSchema';
import { env } from '../env';
import * as activityQueries from '../queries/activity.queries';
import * as storyQueries from '../queries/story.queries';
import * as storyViewerDataCacheQueries from '../queries/story-viewer-data-cache.queries';
import { refreshStoryForActivity } from '../services/live-story';
import {
	NotificationChannelDeliveryError,
	notifyStoryRefreshed,
	notifyStoryRefreshFailed,
} from '../services/notification.service';
import { enqueueOnce, type JobScope } from '../services/scheduler.service';
import { warmStoryFilterOptionsByStoryId } from '../services/story-filter-options';
import { logAnalyticsEvent } from '../utils/analytics-event';
import { withKeyedLock } from '../utils/keyed-lock';
import { logger } from '../utils/logger';
import {
	deliverStoryOnRefresh,
	recordDeliverySkippedByRefresh,
	STORY_DELIVERY_JOB_NAME,
} from './story-delivery.handler';

export const STORY_REFRESH_JOB_NAME = 'story.refresh';
export const STORY_AUTO_FIX_JOB_NAME = 'story.auto_fix';

type StoryRefreshJobPayload = {
	storyId?: string;
};

export async function storyRefreshHandler(payload: StoryRefreshJobPayload, job?: DBScheduledJob): Promise<void> {
	const storyId = payload.storyId;
	if (!storyId) {
		throw new Error('storyId is required.');
	}
	try {
		await runScheduledStoryRefresh(storyId);
	} catch (error) {
		if (!job || job.attempts >= job.maxAttempts) {
			await enqueueStoryAutoFix(storyId, error).catch((enqueueError) =>
				logger.error(`Failed to enqueue the automatic fix of story ${storyId}: ${String(enqueueError)}`, {
					source: 'system',
				}),
			);
		}
		throw error;
	}
}

/** Once per failure streak: a story that has not refreshed since the last attempt is not tried again. */
async function enqueueStoryAutoFix(storyId: string, error: unknown): Promise<void> {
	const story = await storyQueries.getStoryById(storyId);
	if (!story?.autoFixRefreshFailures || !story.isLive || story.archivedAt) {
		return;
	}
	if (story.autoFixAttemptedAt) {
		const refreshedAt = await storyQueries.getStoryDataCachedAt(storyId);
		if (!refreshedAt || refreshedAt <= story.autoFixAttemptedAt) {
			return;
		}
	}
	await storyQueries.updateStoryAutoFix(storyId, { autoFixAttemptedAt: new Date() });
	await enqueueOnce({
		name: STORY_AUTO_FIX_JOB_NAME,
		payload: { storyId, errorMessage: error instanceof Error ? error.message : String(error) },
		maxAttempts: 1,
	});
}

export async function resolveStoryRefreshScope(payload: StoryRefreshJobPayload): Promise<JobScope> {
	if (!payload.storyId) {
		throw new Error('storyId is required.');
	}
	const story = await storyQueries.getStoryById(payload.storyId);
	if (!story) {
		throw new Error(`Story not found: ${payload.storyId}`);
	}
	const projectId = story.projectId ?? (await storyQueries.getStoryProjectId(story.id));
	if (!projectId) {
		throw new Error(`Story ${payload.storyId} is missing a project; cannot schedule refresh.`);
	}
	return { projectId, ownerId: story.userId ?? (await storyQueries.getStoryOwnerId(story.id)) };
}

/**
 * Runs a scheduled refresh for a live story and records the outcome as an
 * `activity` row so it surfaces in the activity feed.
 */
export async function runScheduledStoryRefresh(storyId: string): Promise<void> {
	await withKeyedLock(`story:${storyId}`, async () => {
		await runLockedScheduledStoryRefresh(storyId);
	});
}

async function runLockedScheduledStoryRefresh(storyId: string): Promise<void> {
	const story = await storyQueries.getStoryById(storyId);
	if (!story) {
		throw new Error(`Story not found: ${storyId}`);
	}
	if (!story.isLive || story.archivedAt) {
		return;
	}

	const projectId = story.projectId ?? (await storyQueries.getStoryProjectId(story.id));
	const userId = story.userId ?? (await storyQueries.getStoryOwnerId(story.id));
	if (!projectId || !userId) {
		throw new Error(`Story ${storyId} is missing project or user ownership; cannot schedule refresh.`);
	}
	const activity = await activityQueries.startStoryRefreshActivity({
		projectId,
		userId,
		storyId,
		chatId: story.chatId,
		trigger: 'schedule',
	});

	try {
		const { queryData, queriesRefreshed } = await refreshStoryForActivity(storyId, activity.id, {
			billingAccessVerifiedProjectId: projectId,
		});
		await storyViewerDataCacheQueries.deleteStoryViewerDataCache(story.id);
		await warmFilterOptionsAfterRefresh(projectId, storyId);
		if (queriesRefreshed > 0) {
			await notifyStoryRefreshed({
				projectId,
				ownerId: userId,
				storyId,
				storyTitle: story.title,
				queriesRefreshed,
				trigger: 'schedule',
			}).catch((notifyError) => {
				logger.error(`Failed to notify story refresh: ${String(notifyError)}`, {
					source: 'system',
					projectId,
					context: { storyId },
				});
			});
		}
		logAnalyticsEvent({
			projectId,
			type: 'refresh',
			assetType: 'story',
			actorUserId: userId,
			storyId,
			chatId: story.chatId,
			metadata: { type: 'refresh', trigger: 'scheduled', queriesRefreshed },
		});
		await deliverStoryOnRefresh(storyId, story.cacheSchedule, queryData).catch(async (error) => {
			logger.error(`Story delivery after scheduled refresh failed; enqueuing retry: ${String(error)}`, {
				source: 'system',
				projectId,
				context: { storyId },
			});
			await enqueueOnce({
				name: STORY_DELIVERY_JOB_NAME,
				payload: {
					storyId,
					skipDeliveries: error instanceof NotificationChannelDeliveryError ? error.succeeded : [],
				},
				uniqueKey: `story-delivery-retry:${activity.id}`,
			});
		});
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		logger.error(`Story refresh failed: ${message}`, {
			source: 'system',
			projectId,
			context: { storyId, activityId: activity.id },
		});
		await recordDeliverySkippedByRefresh(storyId, story.cacheSchedule, message).catch((recordError) => {
			logger.error(`Failed to record the delivery a failed refresh skipped: ${String(recordError)}`, {
				source: 'system',
				projectId,
				context: { storyId },
			});
		});
		await notifyStoryRefreshFailed({
			projectId,
			ownerId: userId,
			storyId,
			storyTitle: story.title,
			errorMessage: message,
			trigger: 'schedule',
		}).catch((notifyError) => {
			logger.error(`Failed to notify owner of refresh failure: ${String(notifyError)}`, {
				source: 'system',
				projectId,
				context: { storyId },
			});
		});
		throw err;
	}
}

async function warmFilterOptionsAfterRefresh(projectId: string, storyId: string) {
	if (!env.BETA_STORY_FILTERS_ENABLED) {
		return;
	}
	await warmStoryFilterOptionsByStoryId(storyId, { billingAccessVerifiedProjectId: projectId }).catch((error) => {
		logger.warn(`Failed to warm story filter options: ${String(error)}`, {
			source: 'system',
			projectId,
			context: { storyId },
		});
	});
}
