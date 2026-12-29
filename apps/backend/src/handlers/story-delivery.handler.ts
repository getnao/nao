import type { StoryNarratives } from '@nao/shared/story-app';
import { prepareRestrictedStoryCode } from '@nao/shared/story-viewer-restrictions';
import {
	NOTIFICATION_CHANNELS,
	type NotificationChannel,
	type StoryRefreshNotificationPayload,
} from '@nao/shared/types';

import type { DBScheduledJob, DBStory, DBStoryDelivery } from '../db/abstractSchema';
import * as activityQueries from '../queries/activity.queries';
import * as projectQueries from '../queries/project.queries';
import * as scheduledJobQueries from '../queries/scheduled-job.queries';
import * as sharedStoryQueries from '../queries/shared-story.queries';
import * as storyQueries from '../queries/story.queries';
import * as storyDeliveryQueries from '../queries/story-delivery.queries';
import * as storyFolderQueries from '../queries/story-folder.queries';
import * as userQueries from '../queries/user.queries';
import { renderCustomStoryPdf } from '../services/custom-story-export';
import { omitAccessDeniedQueries, refreshStoryById, refreshStoryForViewer } from '../services/live-story';
import {
	askAdminsToReviewRowSecurity,
	NotificationChannelDeliveryError,
	notifyStoryDeliveryFailed,
	notifyUsers,
	resolveStoryProblem,
} from '../services/notification.service';
import type { JobScope } from '../services/scheduler.service';
import { borrowsOwnerRows } from '../services/shared-story.service';
import { resolveDeliveryRecipientUserIds } from '../services/story-recipients';
import { readsAppDatabase } from '../services/story-sql-queries';
import { getWarehouseRestrictions, readsOwnerCopy } from '../services/user-group-context-access.service';
import type { EmailAttachment } from '../types/email';
import type { ChannelDeliveryAttempt } from '../types/notification';
import type { StoryDeliveryActivityPayload } from '../types/story-monitoring';
import { withKeyedLock } from '../utils/keyed-lock';
import { describeError, logger } from '../utils/logger';
import { buildStoryEmailHtml, buildStoryPdfAttachment } from '../utils/story-email';
import { storyPath } from '../utils/story-links';

export const STORY_DELIVERY_JOB_NAME = 'story.deliver';

type StoryQueryData = Record<string, { data: unknown[]; columns: string[] }>;

type StoryDeliveryJobPayload = {
	storyId?: string;
	skipDeliveries?: ChannelDeliveryAttempt[];
};

type DeliveryContext = {
	delivery: DBStoryDelivery;
	story: DBStory;
	projectId: string;
	recipientUserIds: string[];
};

/** What a delivery shows; the latest version's code and the story's cached narratives unless given. */
type DeliveryContent = {
	queryData: StoryQueryData;
	code?: string;
	narratives?: StoryNarratives;
};

export async function storyDeliveryHandler(payload: StoryDeliveryJobPayload, job?: DBScheduledJob): Promise<void> {
	if (!payload.storyId) {
		throw new Error('storyId is required.');
	}
	const storyId = payload.storyId;
	const previousSkips = parseSkipDeliveries(payload.skipDeliveries);
	try {
		await runScheduledStoryDelivery(storyId, previousSkips);
	} catch (error) {
		const isLastAttempt = !!job && job.attempts >= job.maxAttempts;
		const succeeded = error instanceof NotificationChannelDeliveryError ? error.succeeded : [];
		await saveRetrySkips(job, storyId, isLastAttempt ? [] : mergeSkipDeliveries(previousSkips, succeeded));
		throw error;
	}
	if (previousSkips.length > 0) {
		await saveRetrySkips(job, storyId, []);
	}
}

/**
 * What a run already sent is skipped by its retries only. The payload belongs to the recurring job, so the list is
 * cleared once the run succeeds or gives up, or every later run would skip the same recipients.
 */
async function saveRetrySkips(
	job: DBScheduledJob | undefined,
	storyId: string,
	skipDeliveries: ChannelDeliveryAttempt[],
): Promise<void> {
	if (job) {
		await scheduledJobQueries.updateJobPayload(
			job.id,
			skipDeliveries.length > 0 ? { storyId, skipDeliveries } : { storyId },
		);
	}
}

export async function resolveStoryDeliveryScope(payload: StoryDeliveryJobPayload): Promise<JobScope | null> {
	if (!payload.storyId) {
		throw new Error('storyId is required.');
	}
	const story = await storyQueries.getStoryById(payload.storyId);
	if (!story) {
		return null;
	}
	const projectId = story.projectId ?? (await storyQueries.getStoryProjectId(story.id));
	if (!projectId) {
		throw new Error(`Story ${payload.storyId} is missing a project; cannot deliver.`);
	}
	return { projectId, ownerId: story.userId ?? (await storyQueries.getStoryOwnerId(story.id)) };
}

export async function runScheduledStoryDelivery(
	storyId: string,
	skipDeliveries: ChannelDeliveryAttempt[] = [],
): Promise<void> {
	await withKeyedLock(`story:${storyId}`, async () => {
		const context = await loadDeliveryContext(storyId);
		if (!context) {
			return;
		}
		await recordDelivery(context, async () => {
			const { queryData } = await refreshStoryById(storyId, {
				billingAccessVerifiedProjectId: context.projectId,
			});
			return deliverToRecipients(context, queryData, skipDeliveries);
		});
	});
}

export async function deliverStoryOnRefresh(
	storyId: string,
	refreshCron: string | null,
	queryData: StoryQueryData,
): Promise<void> {
	const context = await loadRefreshDeliveryContext(storyId, refreshCron);
	if (context) {
		await recordDelivery(context, () => deliverToRecipients(context, queryData));
	}
}

/** A delivery that waits for a refresh shows as failed when the refresh does, so its editor sees nothing went out. */
export async function recordDeliverySkippedByRefresh(
	storyId: string,
	refreshCron: string | null,
	refreshError: string,
): Promise<void> {
	const context = await loadRefreshDeliveryContext(storyId, refreshCron);
	if (!context) {
		return;
	}
	const activity = await startDeliveryActivity(context);
	await activityQueries.failActivity(activity.id, `Not sent, the refresh failed: ${refreshError}`, {
		...summarizeDelivery(context, NOTHING_DELIVERED),
		refreshFailed: true,
	});
}

async function loadRefreshDeliveryContext(storyId: string, refreshCron: string | null) {
	const delivery = await storyDeliveryQueries.getByStoryId(storyId);
	if (!delivery || !delivery.enabled) {
		return null;
	}
	const deliversOnRefresh = delivery.cron === null || delivery.cron === refreshCron;
	return deliversOnRefresh ? loadDeliveryContext(storyId) : null;
}

/**
 * Keeps each send as a `story.delivered` activity with what every channel reached, and alerts the owner on failure
 * until a send works again.
 */
async function recordDelivery(context: DeliveryContext, send: () => Promise<DeliveryOutcome>): Promise<void> {
	const activity = await startDeliveryActivity(context);
	let outcome: DeliveryOutcome;
	try {
		outcome = await send();
	} catch (error) {
		const message = describeDeliveryFailure(error);
		const partial = error instanceof NotificationChannelDeliveryError ? error : NOTHING_DELIVERED;
		await activityQueries
			.failActivity(activity.id, message, summarizeDelivery(context, partial))
			.catch((recordError) => logRecordError(context, recordError));
		await alertOwnerOfFailedDelivery(context, message);
		throw error;
	}
	await activityQueries
		.completeActivity(activity.id, summarizeDelivery(context, outcome))
		.catch((recordError) => logRecordError(context, recordError));
	await resolveStoryProblem(context.story.id, 'delivery').catch((resolveError) =>
		logRecordError(context, resolveError),
	);
}

/** Losing the history of a send must not fail it, or the retry would send it again. */
function logRecordError({ story, projectId }: DeliveryContext, error: unknown): void {
	logger.error(`Failed to record a story delivery: ${describeError(error)}`, {
		source: 'system',
		projectId,
		context: { storyId: story.id },
	});
}

function startDeliveryActivity({ story, projectId }: DeliveryContext) {
	return activityQueries.createActivity({
		projectId,
		userId: story.userId,
		type: 'story.delivered',
		status: 'running',
		trigger: 'schedule',
		storyId: story.id,
		chatId: story.chatId,
	});
}

function summarizeDelivery(
	{ delivery, recipientUserIds }: DeliveryContext,
	outcome: DeliveryOutcome,
): StoryDeliveryActivityPayload {
	return {
		recipients: recipientUserIds.length,
		channels: delivery.channels.map((channel) => {
			const failed = outcome.failed.filter((attempt) => attempt.channel === channel);
			return {
				channel,
				sent: outcome.succeeded.filter((attempt) => attempt.channel === channel).length,
				failed: failed.length,
				error: failed.find((attempt) => attempt.error)?.error,
			};
		}),
	};
}

function describeDeliveryFailure(error: unknown): string {
	if (!(error instanceof NotificationChannelDeliveryError)) {
		return describeError(error);
	}
	const reasons = new Set(error.failed.map((attempt) => `${attempt.channel}: ${attempt.error ?? 'failed'}`));
	return [...reasons].join('\n');
}

async function alertOwnerOfFailedDelivery({ story, projectId }: DeliveryContext, errorMessage: string): Promise<void> {
	const ownerId = story.userId ?? (await storyQueries.getStoryOwnerId(story.id));
	if (!ownerId) {
		return;
	}
	await notifyStoryDeliveryFailed({
		projectId,
		ownerId,
		storyId: story.id,
		storyTitle: story.title,
		errorMessage,
	}).catch((notifyError) => {
		logger.error(`Failed to alert the owner of a failed delivery: ${describeError(notifyError)}`, {
			source: 'system',
			projectId,
			context: { storyId: story.id },
		});
	});
}

async function loadDeliveryContext(storyId: string): Promise<DeliveryContext | null> {
	const delivery = await storyDeliveryQueries.getByStoryId(storyId);
	if (!delivery || !delivery.enabled) {
		return null;
	}

	const story = await storyQueries.getStoryById(storyId);
	if (!story || story.archivedAt) {
		return null;
	}

	const projectId = story.projectId ?? (await storyQueries.getStoryProjectId(storyId));
	if (!projectId) {
		throw new Error(`Story ${storyId} is missing a project; cannot deliver.`);
	}

	const recipientUserIds = await filterCurrentProjectMembers(
		projectId,
		await resolveDeliveryRecipientUserIds(delivery, storyId, projectId, story.userId ?? null),
	);
	if (recipientUserIds.length === 0) {
		return null;
	}

	return { delivery, story, projectId, recipientUserIds };
}

/**
 * Recipients who read the story with its owner's access share the copy that was just refreshed. One whose warehouse
 * access is restricted gets a copy rebuilt with their own, with the owner's rows once an admin approved sharing them,
 * and a failure for one recipient does not hold back the rest.
 */
async function deliverToRecipients(
	context: DeliveryContext,
	queryData: StoryQueryData,
	skipDeliveries: ChannelDeliveryAttempt[] = [],
): Promise<DeliveryOutcome> {
	const ownerId = context.story.userId ?? (await storyQueries.getStoryOwnerId(context.story.id)) ?? null;
	const openingRecipientUserIds = await ensureRecipientsCanOpenStory(context, ownerId);
	if (openingRecipientUserIds.length === 0) {
		return NOTHING_DELIVERED;
	}
	const openingContext = { ...context, recipientUserIds: openingRecipientUserIds };
	const share = await sharedStoryQueries.getSharedStoryInfo(context.story.id, context.projectId);
	const access = {
		storyId: context.story.id,
		projectId: context.projectId,
		rowSecurityBypass: share?.rowSecurityBypass,
		ownerUserId: ownerId,
	};
	const borrowsRows = await Promise.all(openingRecipientUserIds.map((userId) => borrowsOwnerRows(access, userId)));
	const borrowingUserIds = openingRecipientUserIds.filter((_userId, index) => borrowsRows[index]);
	const copyBorrowingUserIds = (await readsAppDatabase(context.story)) ? [] : borrowingUserIds;
	const restrictedUserIds = await listRestrictedRecipientIds(openingContext, ownerId, copyBorrowingUserIds);
	if (restrictedUserIds.length === 0) {
		return deliver(openingContext, { queryData }, skipDeliveries);
	}

	const unrestrictedUserIds = openingRecipientUserIds.filter((userId) => !restrictedUserIds.includes(userId));
	const outcomes = [
		await attemptDelivery(openingContext, unrestrictedUserIds, skipDeliveries, async () => ({ queryData })),
	];
	for (const userId of restrictedUserIds) {
		outcomes.push(
			await attemptDelivery(openingContext, [userId], skipDeliveries, () =>
				buildRestrictedRecipientContent(
					openingContext,
					userId,
					borrowingUserIds.includes(userId) ? (ownerId ?? undefined) : undefined,
				),
			),
		);
	}

	const succeeded = outcomes.flatMap((outcome) => outcome.succeeded);
	const failed = outcomes.flatMap((outcome) => outcome.failed);
	if (failed.length > 0) {
		throw new NotificationChannelDeliveryError(succeeded, failed);
	}
	return { succeeded, failed };
}

async function listRestrictedRecipientIds(
	context: DeliveryContext,
	ownerId: string | null,
	borrowingUserIds: string[],
): Promise<string[]> {
	const isRestricted = await Promise.all(
		context.recipientUserIds.map(
			async (userId) =>
				userId !== ownerId &&
				!readsOwnerCopy(
					await getWarehouseRestrictions(context.projectId, userId),
					borrowingUserIds.includes(userId),
				),
		),
	);
	return context.recipientUserIds.filter((_userId, index) => isRestricted[index]);
}

async function buildRestrictedRecipientContent(
	context: DeliveryContext,
	userId: string,
	rowSecurityUserId: string | undefined,
): Promise<DeliveryContent> {
	const snapshot = await refreshStoryForViewer(context.story, userId, {
		billingAccessVerifiedProjectId: context.projectId,
		rowSecurityUserId,
	});
	return {
		queryData: omitAccessDeniedQueries(snapshot.queryData),
		code: prepareRestrictedStoryCode(snapshot.code).code,
		narratives: snapshot.narratives,
	};
}

type DeliveryOutcome = Pick<NotificationChannelDeliveryError, 'succeeded' | 'failed'>;

const NOTHING_DELIVERED: DeliveryOutcome = { succeeded: [], failed: [] };

async function attemptDelivery(
	context: DeliveryContext,
	recipientUserIds: string[],
	skipDeliveries: ChannelDeliveryAttempt[],
	buildContent: () => Promise<DeliveryContent>,
): Promise<DeliveryOutcome> {
	const skipped = new Set(skipDeliveries.map(deliveryAttemptKey));
	const pending = recipientUserIds
		.flatMap((userId) => context.delivery.channels.map((channel) => ({ userId, channel })))
		.filter((attempt) => !skipped.has(deliveryAttemptKey(attempt)));
	if (pending.length === 0) {
		return NOTHING_DELIVERED;
	}
	try {
		return await deliver({ ...context, recipientUserIds }, await buildContent(), skipDeliveries);
	} catch (error) {
		logger.error(`Failed to deliver story to ${recipientUserIds.length} recipient(s): ${String(error)}`, {
			source: 'system',
			projectId: context.projectId,
			context: { storyId: context.story.id, recipientUserIds },
		});
		const reason = describeError(error);
		return error instanceof NotificationChannelDeliveryError
			? error
			: { succeeded: [], failed: pending.map((attempt) => ({ ...attempt, error: reason })) };
	}
}

async function deliver(
	context: DeliveryContext,
	content: DeliveryContent,
	skipDeliveries: ChannelDeliveryAttempt[] = [],
): Promise<DeliveryOutcome> {
	const { delivery, story, projectId, recipientUserIds } = context;
	const { queryData, narratives } = content;

	const version = await storyQueries.getLatestVersionByStoryId(story.id);
	if (!version) {
		throw new Error(`Story ${story.id} has no version to deliver.`);
	}

	const ownerId = story.userId ?? (await storyQueries.getStoryOwnerId(story.id)) ?? null;
	const ownerName = ownerId ? await userQueries.getUserName(ownerId) : null;
	const linkUrl = storyPath(story.id);
	const isCustom = story.format === 'custom';
	const renderedCode = content.code ?? version.code;
	const [attachments, storyEmail] = await Promise.all([
		isCustom
			? buildCustomStoryPdfAttachment(story, queryData, projectId, narratives)
			: buildStoryPdfAttachment(version.title, renderedCode, queryData, projectId, story.id),
		isCustom ? undefined : buildStoryEmailHtml(version.title, renderedCode, queryData, projectId, story.id),
	]);

	const payload: StoryRefreshNotificationPayload = {
		kind: 'story_refresh',
		storyId: story.id,
		status: 'refreshed',
		ownerName: ownerName ?? undefined,
		storyTitle: version.title,
	};

	const currentRecipientUserIds = await filterCurrentProjectMembers(projectId, recipientUserIds);
	if (currentRecipientUserIds.length === 0) {
		return NOTHING_DELIVERED;
	}
	const report = await notifyUsers(
		currentRecipientUserIds,
		{
			category: 'story_refresh',
			title: version.title,
			body: ownerName
				? `The latest version of "${version.title}" by ${ownerName} is ready.`
				: `The latest version of the story "${version.title}" is ready.`,
			linkUrl,
			ctaLabel: 'Open story',
			channels: delivery.channels,
			projectId,
			emailAttachments: storyEmail ? [...attachments, ...storyEmail.images] : attachments,
			emailBodyHtml: storyEmail?.html,
			payload,
		},
		{ throwOnChannelError: true, skipDeliveries },
	);

	logger.info(`Delivered story ${story.id} to ${currentRecipientUserIds.length} recipient(s).`, {
		source: 'system',
		projectId,
		context: { storyId: story.id },
	});
	return report;
}

async function filterCurrentProjectMembers(projectId: string, userIds: string[]): Promise<string[]> {
	const roles = await Promise.all(userIds.map((userId) => projectQueries.getUserRoleInProject(projectId, userId)));
	return userIds.filter((_userId, index) => roles[index] !== null);
}

async function buildCustomStoryPdfAttachment(
	story: DBStory,
	queryData: StoryQueryData,
	projectId: string,
	narratives?: StoryNarratives,
): Promise<EmailAttachment[]> {
	try {
		const { filename, buffer } = await renderCustomStoryPdf(story.id, queryData, narratives);
		return [{ filename, content: buffer, contentType: 'application/pdf' }];
	} catch (error) {
		logger.error(`Failed to build custom story PDF attachment: ${String(error)}`, {
			source: 'system',
			projectId,
			context: { storyId: story.id },
		});
		return [];
	}
}

/**
 * A delivery shares the story with its recipients, except in a team folder: there the folder decides who sees the
 * story, so the delivery reaches only the people who can already open it, checked right before sending.
 */
async function ensureRecipientsCanOpenStory(context: DeliveryContext, ownerId: string | null): Promise<string[]> {
	const { story, projectId, recipientUserIds } = context;
	const storyId = story.id;
	if (await isFiledInTeamFolder(storyId)) {
		return listRecipientsWhoCanOpenStory(storyId, ownerId, recipientUserIds);
	}
	const access = await sharedStoryQueries.getStoryShareAccess(storyId, projectId);
	if (access) {
		const isPendingReview = await grantShareAccessToRecipients(
			access,
			{ storyId, projectId, ownerId },
			recipientUserIds,
		);
		if (isPendingReview && ownerId) {
			askAdminsToReviewRowSecurity({ projectId, requesterId: ownerId, storyIds: [storyId] });
		}
		return recipientUserIds;
	}
	if (ownerId) {
		await sharedStoryQueries.createSharedStory(
			{ storyId, projectId, userId: ownerId, visibility: 'specific' },
			{ userIds: recipientUserIds },
		);
	}
	return recipientUserIds;
}

async function isFiledInTeamFolder(storyId: string): Promise<boolean> {
	const folderItem = await storyFolderQueries.getStoryFolderItem(storyId);
	return folderItem !== null && (await storyFolderQueries.findTeamFolderOf(folderItem.folderId)) !== null;
}

async function listRecipientsWhoCanOpenStory(
	storyId: string,
	ownerId: string | null,
	recipientUserIds: string[],
): Promise<string[]> {
	const canOpen = await Promise.all(
		recipientUserIds.map(
			async (userId) =>
				userId === ownerId || (await sharedStoryQueries.getStoryShareRole(storyId, userId)) !== null,
		),
	);
	return recipientUserIds.filter((_userId, index) => canOpen[index]);
}

/** The owner already opens their story, so naming them never counts as sharing it with someone new. */
async function grantShareAccessToRecipients(
	access: sharedStoryQueries.StoryShareAccess,
	story: { storyId: string; projectId: string; ownerId: string | null },
	recipientUserIds: string[],
): Promise<boolean> {
	if (access.visibility !== 'specific') {
		return false;
	}
	const missing = recipientUserIds.filter((id) => id !== story.ownerId && !access.recipientUserIds.includes(id));
	if (missing.length === 0) {
		return false;
	}
	const ownerRole = story.ownerId ? await projectQueries.getUserRoleInProject(story.projectId, story.ownerId) : null;
	const share = { id: access.shareId, storyId: story.storyId, projectId: story.projectId };
	return sharedStoryQueries.addSharedStoryAllowedUsers(share, missing, { isAdmin: ownerRole === 'admin' });
}

function parseSkipDeliveries(skipDeliveries: ChannelDeliveryAttempt[] | undefined): ChannelDeliveryAttempt[] {
	if (!Array.isArray(skipDeliveries)) {
		return [];
	}
	const channels = new Set<NotificationChannel>(NOTIFICATION_CHANNELS);
	return skipDeliveries.filter(
		(entry): entry is ChannelDeliveryAttempt =>
			!!entry && typeof entry === 'object' && typeof entry.userId === 'string' && channels.has(entry.channel),
	);
}

function mergeSkipDeliveries(
	previous: ChannelDeliveryAttempt[],
	newlySucceeded: ChannelDeliveryAttempt[],
): ChannelDeliveryAttempt[] {
	const merged = new Map<string, ChannelDeliveryAttempt>();
	for (const attempt of [...previous, ...newlySucceeded]) {
		merged.set(deliveryAttemptKey(attempt), attempt);
	}
	return [...merged.values()];
}

function deliveryAttemptKey(attempt: ChannelDeliveryAttempt): string {
	return `${attempt.userId}:${attempt.channel}`;
}
