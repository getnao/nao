import type {
	ChatReviewNotificationPayload,
	ReviewNotificationPayload,
	ReviewRole,
	RowSecurityReviewNotificationPayload,
	SharedItemLabel,
	SharedNotificationPayload,
	ShareRole,
	StoryHealthNotificationPayload,
	StoryProblemFailure,
	StoryProblemProgress,
	StoryRefreshNotificationPayload,
	StorySharingChangeNotificationPayload,
	StorySubscriptionNotificationPayload,
	StoryTransferNotificationPayload,
	Visibility,
} from '@nao/shared/types';
import { isChatReviewPayload, isRowSecurityReviewPayload, NOTIFICATION_CHANNELS } from '@nao/shared/types';

import type { DBChatReview, DBNotification, DBTestRun, DBTestRunResult } from '../db/abstractSchema';
import { env } from '../env';
import * as chatReviewQueries from '../queries/chat-review.queries';
import * as notificationQueries from '../queries/notification.queries';
import * as projectQueries from '../queries/project.queries';
import * as sharedChatQueries from '../queries/shared-chat.queries';
import * as sharedStoryQueries from '../queries/shared-story.queries';
import * as storyQueries from '../queries/story.queries';
import * as userQueries from '../queries/user.queries';
import type {
	ChannelDeliveryAttempt,
	NotificationRecipient,
	NotifyInput,
	StoryProblemKind,
	StorySharingChange,
} from '../types/notification';
import { buildSharedItemEmail } from '../utils/email-builders';
import { withKeyedLock } from '../utils/keyed-lock';
import { describeError, logger } from '../utils/logger';
import { storyPath } from '../utils/story-links';
import { notificationChannels } from './notification-channels';
import { resolveDeliverySubscriberIds } from './story-recipients';

const EARLIER_FAILURES_KEPT = 10;

const sharedItemPaths: Record<SharedItemLabel, (itemId: string) => string> = {
	story: (storyId) => storyPath(storyId),
	chat: (shareId) => `/shared-chat/${shareId}`,
};

type CommittedShareAcl = { visibility: Visibility; allowedUserIds: string[] };

const sharedItemAcl: Record<SharedItemLabel, (itemId: string, projectId: string) => Promise<CommittedShareAcl | null>> =
	{
		story: async (storyId, projectId) => {
			const access = await sharedStoryQueries.getStoryShareAccess(storyId, projectId);
			if (!access) {
				return null;
			}
			return { visibility: access.visibility as Visibility, allowedUserIds: access.recipientUserIds };
		},
		chat: async (shareId) => {
			const share = await sharedChatQueries.getSharedChatVisibilityById(shareId);
			if (!share) {
				return null;
			}
			const visibility = share.visibility as Visibility;
			const allowedUserIds =
				visibility === 'specific' ? await sharedChatQueries.getSharedChatRecipientUserIds(shareId) : [];
			return { visibility, allowedUserIds };
		},
	};

export async function notify(input: NotifyInput): Promise<void> {
	const recipient = await resolveRecipient(input.userId);
	if (!recipient) {
		return;
	}
	await deliverToRecipient(recipient, input);
}

export async function notifyStoryRefreshed(params: {
	projectId: string;
	ownerId: string;
	storyId: string;
	storyTitle: string;
	queriesRefreshed: number;
	trigger: 'manual' | 'schedule';
}): Promise<void> {
	await resolveStoryProblem(params.storyId, 'refresh');
	if (params.queriesRefreshed === 0) {
		return;
	}
	const userIds = await resolveDeliverySubscriberIds(params.storyId);
	if (userIds.length === 0) {
		return;
	}
	const linkUrl = storyPath(params.storyId);
	const ownerName = await resolveOwnerName(params.ownerId);

	const payload: StoryRefreshNotificationPayload = {
		kind: 'story_refresh',
		storyId: params.storyId,
		status: 'refreshed',
		queriesRefreshed: params.queriesRefreshed,
		trigger: params.trigger,
		ownerName,
		storyTitle: params.storyTitle,
	};

	await notifyUsers(userIds, {
		category: 'story_refresh',
		title: params.storyTitle,
		body: `Re-ran ${params.queriesRefreshed} ${params.queriesRefreshed === 1 ? 'query' : 'queries'} against the latest data.`,
		linkUrl,
		ctaLabel: 'Open story',
		projectId: params.projectId,
		payload,
		channels: ['in_app'],
	});
}

export async function notifyStorySubscriptionAdded(params: {
	projectId: string;
	storyId: string;
	storyTitle: string;
	ownerName: string;
	addedUserIds: string[];
}): Promise<void> {
	if (params.addedUserIds.length === 0) {
		return;
	}
	const payload: StorySubscriptionNotificationPayload = {
		kind: 'story_subscription',
		storyId: params.storyId,
		storyTitle: params.storyTitle,
		ownerName: params.ownerName,
	};

	await notifyUsers(params.addedUserIds, {
		category: 'subscription',
		title: params.storyTitle,
		body: `${params.ownerName} subscribed you to the scheduled delivery for this story.`,
		linkUrl: storyPath(params.storyId),
		ctaLabel: 'Open story',
		projectId: params.projectId,
		payload,
		channels: ['in_app'],
	});
}

export async function notifyStoryTransfer(params: {
	projectId: string;
	recipientId: string;
	senderName: string;
	stories: Array<{ id: string; title: string }>;
	previousOwnerId?: string;
}): Promise<void> {
	const [story] = params.stories;
	const isSingleStory = params.stories.length === 1;
	const payload: StoryTransferNotificationPayload = {
		kind: 'story_transfer',
		senderName: params.senderName,
		storyCount: params.stories.length,
		storyId: isSingleStory ? story.id : null,
		storyTitle: isSingleStory ? story.title : null,
		previousOwnerName: params.previousOwnerId ? ((await resolveOwnerName(params.previousOwnerId)) ?? null) : null,
	};

	await notify({
		userId: params.recipientId,
		projectId: params.projectId,
		category: 'shared',
		title: isSingleStory ? story.title : `${params.stories.length} stories`,
		body: isSingleStory
			? `${params.senderName} made you the owner of this story.`
			: `${params.senderName} made you the owner of ${params.stories.length} stories.`,
		linkUrl: isSingleStory ? storyPath(story.id) : '/stories',
		ctaLabel: isSingleStory ? 'Open story' : 'Open stories',
		payload,
		channels: ['in_app', 'email'],
	});
}

/** A failed notification never undoes the sharing change it tells about. */
export function tellOwnerOfSharingChange(params: SharingChange): void {
	notifyOwnerOfSharingChange(params).catch((error) => {
		logger.error(`Failed to tell a story owner about a sharing change: ${String(error)}`, {
			source: 'system',
			projectId: params.projectId,
		});
	});
}

type SharingChange = { projectId: string; storyId: string; sharerId: string; change: StorySharingChange };

/** Admins can change who reaches anyone's story, so its owner hears about every change they did not make. */
export async function notifyOwnerOfSharingChange(params: SharingChange): Promise<void> {
	const [story, ownerId] = await Promise.all([
		storyQueries.getStoryById(params.storyId),
		storyQueries.getStoryOwnerId(params.storyId),
	]);
	if (!story || !ownerId || ownerId === params.sharerId) {
		return;
	}
	const sharerName = (await userQueries.getUserName(params.sharerId)) ?? 'An admin';
	const payload: StorySharingChangeNotificationPayload = {
		kind: 'story_sharing_change',
		storyId: story.id,
		storyTitle: story.title,
		sharerName,
	};

	await notify({
		userId: ownerId,
		projectId: params.projectId,
		category: 'shared',
		title: story.title,
		body: describeSharingChange(params.change, sharerName),
		linkUrl: storyPath(story.id),
		ctaLabel: 'Open story',
		payload,
		channels: ['in_app', 'email'],
	});
}

function describeSharingChange(change: StorySharingChange, sharerName: string): string {
	if (change.kind === 'public_link_on') {
		return `${sharerName} turned on the public link of your story, so anyone with the link can open it.`;
	}
	if (change.kind === 'public_link_off') {
		return `${sharerName} turned off the public link of your story.`;
	}
	return change.audience
		? `${sharerName} changed the sharing of your story. It is now shared with ${change.audience.toLowerCase()}.`
		: `${sharerName} stopped sharing your story with anyone.`;
}

/** A failed notification never undoes the share change that asked for the review. */
export function askAdminsToReviewRowSecurity(params: RowSecurityReviewRequest): void {
	notifyRowSecurityBypassRequested(params).catch((error) => {
		logger.error(`Failed to notify admins of a row-level data rights request: ${String(error)}`, {
			source: 'system',
			projectId: params.projectId,
		});
	});
}

type RowSecurityReviewRequest = { projectId: string; requesterId: string; storyIds: string[] };

/**
 * A request still waiting keeps whoever first asked, and reaches admins again only once the audience they would
 * approve has changed.
 */
export async function notifyRowSecurityBypassRequested(params: RowSecurityReviewRequest): Promise<void> {
	if (params.storyIds.length === 0) {
		return;
	}
	const members = await projectQueries.listUsersWithProjectAccess(params.projectId);
	for (const storyId of params.storyIds) {
		const [story, owner, audienceLabel, earlier] = await Promise.all([
			storyQueries.getStoryById(storyId),
			storyQueries.getStoryOwner(storyId),
			describeStoryAudience(params.projectId, storyId),
			listRowSecurityReviews(params.projectId, [storyId]),
		]);
		const waitingRequest = earlier.find((review) => review.payload.status === 'pending')?.payload;
		if (!story || !owner || waitingRequest?.audienceLabel === audienceLabel) {
			continue;
		}
		const requesterId = waitingRequest?.requesterId ?? params.requesterId;
		const requesterName =
			waitingRequest?.requesterName ?? (await userQueries.getUserName(requesterId)) ?? owner.name;
		const ownerRights = owner.id === requesterId ? 'their' : `${owner.name}'s`;
		const payload = {
			kind: 'row_security_review' as const,
			storyId,
			storyTitle: story.title,
			requesterId,
			requesterName,
			ownerName: owner.name,
			audienceLabel,
			status: 'pending' as const,
		};
		const title = `${requesterName} asks to share ${story.title} with ${ownerRights} row-level data rights`;
		const body = `Viewers would see ${owner.name}'s rows instead of their own.`;
		await replaceRowSecurityReviewNotifications({
			projectId: params.projectId,
			storyId,
			earlier,
			adminIds: members
				.filter((member) => member.role === 'admin' && member.id !== requesterId)
				.map((member) => member.id),
			requesterId,
			title,
			body,
			linkUrl: storyPath(storyId),
			payload,
		});
	}
}

/**
 * Admins' items turn into the decision where they are. Whoever asked, and the owner, get it as a new unread item:
 * they may have read their waiting copy long ago.
 */
export async function notifyRowSecurityBypassDecided(params: {
	projectId: string;
	reviewerId: string;
	reviewerName: string;
	storyId: string;
	storyTitle: string;
	isApproved: boolean;
	ownerId?: string;
	note?: string | null;
}): Promise<void> {
	const reviews = await listRowSecurityReviews(params.projectId, [params.storyId]);
	const toldUserIds = new Set(
		reviews.filter((review) => review.payload.role === 'requester').map((review) => review.userId),
	);
	if (params.ownerId) {
		toldUserIds.add(params.ownerId);
	}
	toldUserIds.delete(params.reviewerId);
	const decision = {
		status: params.isApproved ? ('approved' as const) : ('declined' as const),
		decidedByName: params.reviewerName,
		decidedById: params.reviewerId,
		note: params.note ?? null,
	};

	for (const review of reviews.filter((candidate) => !toldUserIds.has(candidate.userId))) {
		const payload: RowSecurityReviewNotificationPayload = { ...review.payload, ...decision };
		const rows = rowsOwnerFor(review.userId, params.ownerId, payload.ownerName);
		await notificationQueries.updateNotification(review.id, {
			title: decidedRowSecurityTitle(payload, params.reviewerName, params.isApproved, rows),
			body: decidedRowSecurityBody(payload, params.storyTitle, params.isApproved, rows),
			payload,
		});
	}
	await notificationQueries.deleteNotifications(
		reviews.filter((review) => toldUserIds.has(review.userId)).map((review) => review.id),
	);

	const request = reviews[0]?.payload;
	const { requesterId, requesterName, ownerName } = await namesForRowSecurityDecision(request, params.ownerId);
	const payload: RowSecurityReviewNotificationPayload = {
		kind: 'row_security_review',
		storyId: params.storyId,
		storyTitle: params.storyTitle,
		requesterId,
		requesterName,
		ownerName,
		audienceLabel: request?.audienceLabel ?? null,
		role: 'requester',
		...decision,
	};
	await Promise.all(
		[...toldUserIds].map((userId) => {
			const rows = rowsOwnerFor(userId, params.ownerId, payload.ownerName);
			return notify({
				userId,
				category: 'request',
				title: decidedRowSecurityTitle(payload, params.reviewerName, params.isApproved, rows),
				body: decidedRowSecurityBody(payload, params.storyTitle, params.isApproved, rows),
				linkUrl: storyPath(params.storyId),
				ctaLabel: 'Open story',
				projectId: params.projectId,
				payload,
			});
		}),
	);
}

/**
 * Once a story stops waiting for review without an admin's decision, its request leaves every inbox.
 * A failed cleanup never undoes the change that withdrew the request.
 */
export async function withdrawRowSecurityReviews(projectId: string, storyIds: string[]): Promise<void> {
	if (storyIds.length === 0) {
		return;
	}
	try {
		const reviews = await listRowSecurityReviews(projectId, storyIds);
		await notificationQueries.deleteNotifications(
			reviews.filter((review) => review.payload.status === 'pending').map((review) => review.id),
		);
	} catch (error) {
		logger.error(`Failed to withdraw a row-level data rights request: ${String(error)}`, {
			source: 'system',
			projectId,
		});
	}
}

type ChatReviewNotice = { projectId: string; review: DBChatReview; chatTitle: string };

/**
 * The data team sees the request in the Inbox at once, and by email or Slack only while it still waits on a current
 * answer. A verdict given while the items were being created leaves them waiting, so they are removed. The requester's
 * own item lands read, so only the verdict raises their unread count, which their open app watches.
 */
export async function notifyChatReviewRequested(
	params: ChatReviewNotice & { requesterName: string; reviewerIds: string[] },
): Promise<void> {
	const { projectId, review, chatTitle, requesterName, reviewerIds } = params;
	const body = review.requestNote ? `“${review.requestNote}”` : `In “${chatTitle}”.`;
	const reviewerItem: Omit<NotifyInput, 'userId'> = {
		category: 'request',
		title: `${requesterName} asks the data team to review an answer`,
		body,
		linkUrl: chatReviewReplayPath(review),
		ctaLabel: 'Review the answer',
		projectId,
		payload: toChatReviewPayload(review, chatTitle, requesterName, 'approver'),
	};
	await notifyUsers(reviewerIds, { ...reviewerItem, channels: ['in_app'] });
	await notify({
		userId: review.requesterId,
		projectId,
		category: 'request',
		title: `Waiting for the data team · ${chatTitle}`,
		body,
		linkUrl: `/${review.chatId}`,
		ctaLabel: 'Open chat',
		payload: toChatReviewPayload(review, chatTitle, requesterName, 'requester'),
		channels: ['in_app'],
		isRead: true,
	});
	if ((await chatReviewQueries.getChatReview(review.id))?.status === 'pending') {
		await notifyUsers(reviewerIds, { ...reviewerItem, channels: ['email', 'slack'] });
		return;
	}
	if (!(await chatReviewQueries.isChatReviewPending(review.id))) {
		await withdrawChatReview(projectId, review.id);
	}
}

/** A request that stops waiting without a verdict leaves every inbox, the requester's included. */
export async function withdrawChatReview(projectId: string, reviewId: string): Promise<void> {
	const notices = await listChatReviewNotifications(projectId, reviewId);
	await notificationQueries.deleteNotifications(
		notices.filter((notice) => notice.payload.status === 'pending').map((notice) => notice.id),
	);
}

/**
 * The current data team's items turn into the verdict where they are, and those of members who left it are removed;
 * the requester gets the verdict as a new unread item, unless they left the project.
 */
export async function notifyChatReviewDecided(
	params: ChatReviewNotice & { reviewerName: string; reviewerIds: string[] },
): Promise<void> {
	const { projectId, review, chatTitle, reviewerName, reviewerIds } = params;
	const notices = await listChatReviewNotifications(projectId, review.id);
	const isApproved = review.status === 'approved';
	const decision = {
		status: review.status,
		decidedByName: reviewerName,
		decidedById: review.reviewerId ?? undefined,
		note: review.comment,
	};

	const isCurrentReviewerCopy = (notice: (typeof notices)[number]) =>
		notice.payload.role === 'approver' && reviewerIds.includes(notice.userId);

	for (const notice of notices.filter(isCurrentReviewerCopy)) {
		await notificationQueries.updateNotification(notice.id, {
			title: `${isApproved ? 'Approved' : 'Needs changes'} · ${reviewerName}`,
			body: review.comment ? `“${review.comment}”` : `In “${chatTitle}”.`,
			payload: { ...notice.payload, ...decision },
		});
	}
	await notificationQueries.deleteNotifications(
		notices.filter((notice) => !isCurrentReviewerCopy(notice)).map((notice) => notice.id),
	);
	if (!(await projectQueries.getUserRoleInProject(projectId, review.requesterId))) {
		return;
	}

	const requesterName = notices[0]?.payload.requesterName ?? (await resolveOwnerName(review.requesterId)) ?? '';
	await notify({
		userId: review.requesterId,
		projectId,
		category: 'request',
		title: isApproved
			? `${reviewerName} approved an answer in ${chatTitle}`
			: `${reviewerName} says an answer in ${chatTitle} needs changes`,
		body: review.comment ? `“${review.comment}”` : undefined,
		linkUrl: `/${review.chatId}`,
		ctaLabel: 'Open chat',
		payload: { ...toChatReviewPayload(review, chatTitle, requesterName, 'requester'), ...decision },
	});
}

function toChatReviewPayload(
	review: DBChatReview,
	chatTitle: string,
	requesterName: string,
	role: ReviewRole,
): ChatReviewNotificationPayload {
	return {
		kind: 'chat_review',
		reviewId: review.id,
		chatId: review.chatId,
		messageId: review.messageId,
		chatTitle,
		requesterId: review.requesterId,
		requesterName,
		requestNote: review.requestNote,
		status: review.status,
		role,
	};
}

function chatReviewReplayPath(review: DBChatReview): string {
	return `/settings/usage/replay/${review.chatId}?targetId=${encodeURIComponent(review.messageId)}`;
}

export async function notifyStoryRefreshFailed(params: {
	projectId: string;
	ownerId: string;
	storyId: string;
	storyTitle: string;
	errorMessage: string;
	trigger: 'manual' | 'schedule';
}): Promise<void> {
	const payload: StoryRefreshNotificationPayload = {
		kind: 'story_refresh',
		storyId: params.storyId,
		status: 'failed',
		trigger: params.trigger,
	};
	const title =
		params.trigger === 'schedule'
			? `Scheduled refresh failed: ${params.storyTitle}`
			: `Refresh failed: ${params.storyTitle}`;
	await reportStoryProblem('refresh', {
		userId: params.ownerId,
		projectId: params.projectId,
		category: 'story_refresh',
		title,
		body: params.errorMessage,
		linkUrl: storyPath(params.storyId),
		ctaLabel: 'Open story',
		payload,
	});
}

/** Tells the owner, on the item of the failed refresh, what an automatic fix found and did. */
export async function notifyStoryAutoFix(params: {
	projectId: string;
	ownerId: string;
	storyId: string;
	storyTitle: string;
	errorMessage: string;
	trigger: 'manual' | 'schedule';
	outcome: 'fixed' | 'still_failing' | 'not_fixed';
	summary: string;
}): Promise<void> {
	const payload: StoryRefreshNotificationPayload = {
		kind: 'story_refresh',
		storyId: params.storyId,
		status: 'failed',
		trigger: params.trigger,
		...(params.outcome === 'fixed' && { resolvedAt: new Date().toISOString() }),
	};
	const titles: Record<typeof params.outcome, string> = {
		fixed: `nao fixed ${params.storyTitle}`,
		still_failing: `nao changed ${params.storyTitle}, but its refresh still fails`,
		not_fixed: `nao could not fix ${params.storyTitle}`,
	};
	await reportStoryProblem(
		'refresh',
		{
			userId: params.ownerId,
			projectId: params.projectId,
			category: 'story_refresh',
			title: titles[params.outcome],
			body: `The ${params.trigger === 'manual' ? 'manual' : 'scheduled'} refresh failed: ${params.errorMessage}\n\n${params.summary}`,
			linkUrl: storyPath(params.storyId),
			ctaLabel: 'Open story',
			payload,
			channels: ['in_app', 'email'],
		},
		{ isNewFailure: false },
	);
}

/** Tells the story owner, once a day at most, that the story's model calls went over its daily cost limit. */
export async function notifyStoryCostOverLimit(params: {
	projectId: string;
	ownerId: string;
	storyId: string;
	storyTitle: string;
	costUsd: number;
	limitUsd: number;
	refreshes: number;
	day: string;
}): Promise<void> {
	const payload: StoryHealthNotificationPayload = {
		kind: 'story_health',
		storyId: params.storyId,
		reason: 'cost',
		day: params.day,
	};
	const when = params.day === new Date().toISOString().slice(0, 10) ? 'today' : `on ${params.day}`;
	await notify({
		userId: params.ownerId,
		projectId: params.projectId,
		category: 'story_health',
		title: `${params.storyTitle} cost ${formatUsd(params.costUsd)} ${when}`,
		body: `Above its ${formatUsd(params.limitUsd)} daily limit after ${params.refreshes} refresh${params.refreshes === 1 ? '' : 'es'}. Rewriting the live text on every refresh costs the most: a sparser schedule or static text lowers it.`,
		linkUrl: storyPath(params.storyId),
		ctaLabel: 'Open story',
		payload,
	});
}

export async function notifyStoryDeliveryFailed(params: {
	projectId: string;
	ownerId: string;
	storyId: string;
	storyTitle: string;
	errorMessage: string;
}): Promise<void> {
	const payload: StoryHealthNotificationPayload = {
		kind: 'story_health',
		storyId: params.storyId,
		reason: 'delivery',
	};
	await reportStoryProblem('delivery', {
		userId: params.ownerId,
		projectId: params.projectId,
		category: 'story_health',
		title: `Delivery failed: ${params.storyTitle}`,
		body: params.errorMessage,
		linkUrl: storyPath(params.storyId),
		ctaLabel: 'Open story',
		payload,
	});
}

/** A story that works again resolves its problem for everyone who has it, so it stops waiting in their Inbox. */
export async function resolveStoryProblem(storyId: string, kind: StoryProblemKind): Promise<void> {
	const problems = await notificationQueries.listOpenStoryProblems(storyId, kind);
	const resolvedAt = new Date().toISOString();
	await Promise.all(
		problems.map((problem) =>
			notificationQueries.updateNotification(problem.id, { payload: { ...problem.payload, resolvedAt } }),
		),
	);
}

/**
 * A broken story is one item per person: each failure updates it, keeping the last ones it replaces, and brings it
 * back unread on top. Only a problem that starts, or starts again once resolved, reaches email and Slack, so an hourly
 * failure is not an hourly email. An item from before failures were counted was never resolved, so it starts a new
 * problem. What explains a failure, like an automatic fix, updates the item without counting as another failure.
 */
async function reportStoryProblem(
	kind: StoryProblemKind,
	input: NotifyInput & { payload: StoryRefreshNotificationPayload | StoryHealthNotificationPayload },
	{ isNewFailure }: { isNewFailure: boolean } = { isNewFailure: true },
): Promise<void> {
	const { storyId } = input.payload;
	await withKeyedLock(`story-problem:${kind}:${storyId}:${input.userId}`, async () => {
		const existing = await notificationQueries.findStoryProblem(input.userId, storyId, kind);
		const previous = existing?.payload as StoryProblemProgress | undefined;
		const isOngoing = Boolean(previous?.failures && !previous.resolvedAt);
		const failures = previous?.failures ?? 1;
		const payload = {
			...input.payload,
			failures: !isNewFailure ? failures : isOngoing ? failures + 1 : 1,
			resolvedAt: isNewFailure ? undefined : (input.payload.resolvedAt ?? previous?.resolvedAt),
			earlierFailures: !isNewFailure
				? previous?.earlierFailures
				: isOngoing && existing
					? keepEarlierFailure(existing, previous?.earlierFailures)
					: undefined,
		};
		if (!existing) {
			await notify({ ...input, payload });
			return;
		}
		await notificationQueries.updateNotification(existing.id, {
			title: input.title,
			body: input.body ?? null,
			payload,
			readAt: null,
			createdAt: new Date(),
		});
		if (isNewFailure && isOngoing) {
			return;
		}
		const outsideChannels = (input.channels ?? NOTIFICATION_CHANNELS).filter((channel) => channel !== 'in_app');
		await notify({ ...input, payload, channels: outsideChannels });
	});
}

function keepEarlierFailure(
	problem: DBNotification,
	earlierFailures: StoryProblemFailure[] = [],
): StoryProblemFailure[] {
	const failure = { failedAt: problem.createdAt.toISOString(), title: problem.title, body: problem.body };
	return [failure, ...earlierFailures].slice(0, EARLIER_FAILURES_KEPT);
}

function formatUsd(value: number): string {
	return `$${value.toFixed(2)}`;
}

type ScheduledTestRun = Pick<
	DBTestRun,
	'id' | 'projectId' | 'triggeredByUserId' | 'status' | 'errorMessage' | 'passedAttempts' | 'totalAttempts'
>;

type ScheduledTestResult = Pick<
	DBTestRunResult,
	'testPath' | 'testName' | 'llmProvider' | 'llmModelId' | 'reasoningEffort' | 'passed' | 'message' | 'errorMessage'
>;

const MAX_LISTED_FAILED_TESTS = 5;
const MAX_FAILURE_REASON_LENGTH = 150;
const SCHEDULED_TEST_TABLE_HEADERS = ['Test', 'Model', 'Result', 'Why'];

/** Tells who scheduled the tests that a scheduled run broke or did not pass, as nobody watches these runs. */
export async function notifyScheduledTestsFailed(run: ScheduledTestRun, results: ScheduledTestResult[]): Promise<void> {
	const failure = describeScheduledRunFailure(run, results);
	if (!run.triggeredByUserId || !failure) {
		return;
	}
	await notify({
		userId: run.triggeredByUserId,
		projectId: run.projectId,
		category: 'test_run',
		...failure,
		linkUrl: `/context-hub?testRun=${run.id}`,
		ctaLabel: 'Open the run',
	});
}

/** A run that broke is told apart from one whose tests failed, tabled with why. Null for a run with nothing to report. */
function describeScheduledRunFailure(
	run: ScheduledTestRun,
	results: ScheduledTestResult[],
): Pick<NotifyInput, 'title' | 'body' | 'table'> | null {
	if (run.status === 'failed') {
		return {
			title: 'Scheduled tests could not run',
			body: run.errorMessage ?? 'The run stopped before it finished.',
		};
	}
	const outcomes = groupResultsByTestAndModel(results);
	const failedOutcomes = outcomes.filter((outcome) => outcome.failures.length > 0);
	const failedTestLabels = [...new Set(failedOutcomes.map((outcome) => outcome.testLabel))];
	if (run.status !== 'completed' || failedTestLabels.length === 0) {
		return null;
	}
	const testCount = new Set(outcomes.map((outcome) => outcome.testLabel)).size;
	return {
		title: `Scheduled tests: ${failedTestLabels.length} of ${testCount} failed`,
		body: `Failed: ${listTestLabels(failedTestLabels)}`,
		table: {
			headers: SCHEDULED_TEST_TABLE_HEADERS,
			rows: [...failedOutcomes, ...outcomes.filter((outcome) => outcome.failures.length === 0)].map(toTableRow),
		},
	};
}

type TestOutcome = { testLabel: string; model: string; attemptCount: number; failures: ScheduledTestResult[] };

/** One outcome per test file and model setting, as tests of different folders can share a name. */
function groupResultsByTestAndModel(results: ScheduledTestResult[]): TestOutcome[] {
	const testLabels = labelTests(results);
	const outcomes = new Map<string, TestOutcome>();
	for (const result of results) {
		const model = describeModelSetting(result);
		const key = [result.testPath, result.llmProvider, model].join('\u0000');
		const outcome = outcomes.get(key) ?? {
			testLabel: testLabels.get(result.testPath) ?? result.testName,
			model,
			attemptCount: 0,
			failures: [],
		};
		outcome.attemptCount++;
		if (!result.passed) {
			outcome.failures.push(result);
		}
		outcomes.set(key, outcome);
	}
	return [...outcomes.values()];
}

/** A test is shown by its name, or by its path when another test file has the same name. */
function labelTests(results: ScheduledTestResult[]): Map<string, string> {
	const pathsByName = new Map<string, Set<string>>();
	for (const { testName, testPath } of results) {
		pathsByName.set(testName, (pathsByName.get(testName) ?? new Set()).add(testPath));
	}
	return new Map(
		results.map(({ testName, testPath }) => [
			testPath,
			(pathsByName.get(testName)?.size ?? 0) > 1 ? testPath : testName,
		]),
	);
}

function describeModelSetting(result: ScheduledTestResult): string {
	return result.reasoningEffort ? `${result.llmModelId} (${result.reasoningEffort})` : result.llmModelId;
}

function listTestLabels(testLabels: string[]): string {
	const listed = testLabels.slice(0, MAX_LISTED_FAILED_TESTS).join(', ');
	const unlistedCount = testLabels.length - MAX_LISTED_FAILED_TESTS;
	return unlistedCount > 0 ? `${listed} and ${unlistedCount} more` : listed;
}

function toTableRow(outcome: TestOutcome): string[] {
	const passedCount = outcome.attemptCount - outcome.failures.length;
	const verdict = outcome.failures.length > 0 ? '❌ Failed' : '✅ Passed';
	const share = outcome.attemptCount > 1 ? ` (${passedCount}/${outcome.attemptCount})` : '';
	const reason = outcome.failures.length > 0 ? describeFailureReason(outcome.failures[0]) : '';
	return [outcome.testLabel, outcome.model, `${verdict}${share}`, reason];
}

function describeFailureReason(result: ScheduledTestResult): string {
	const reason = result.errorMessage
		? `Error: ${result.errorMessage}`
		: (result.message ?? 'No verdict').split('; ').map(explainVerdict).join('; ');
	const singleLineReason = reason.replace(/\s+/g, ' ').trim();
	return singleLineReason.length > MAX_FAILURE_REASON_LENGTH
		? `${singleLineReason.slice(0, MAX_FAILURE_REASON_LENGTH - 1)}…`
		: singleLineReason;
}

function explainVerdict(verdict: string): string {
	const rowCount = verdict.match(/^row count: (\d+) vs (\d+)$/);
	if (rowCount) {
		return `${rowCount[1]} rows instead of ${rowCount[2]}`;
	}
	if (verdict === 'values differ') {
		return 'Other values than the reference SQL';
	}
	if (verdict === 'actual is empty') {
		return 'No data returned';
	}
	return verdict.replace(/^missing columns: /, 'Missing the columns ');
}

export class NotificationChannelDeliveryError extends Error {
	readonly succeeded: ChannelDeliveryAttempt[];
	readonly failed: ChannelDeliveryAttempt[];

	constructor(succeeded: ChannelDeliveryAttempt[], failed: ChannelDeliveryAttempt[]) {
		super(
			`Failed to deliver notification on ${failed.length} channel(s): ${failed
				.map((attempt) => `${attempt.userId}:${attempt.channel}`)
				.join('; ')}`,
		);
		this.name = 'NotificationChannelDeliveryError';
		this.succeeded = succeeded;
		this.failed = failed;
	}
}

export async function notifyUsers(
	userIds: string[],
	input: Omit<NotifyInput, 'userId'>,
	options: DeliveryOptions = {},
): Promise<RecipientDeliveryReport> {
	if (userIds.length === 0) {
		return { succeeded: [], failed: [] };
	}
	const recipients = await userQueries.getUsersByIds(userIds);
	const succeeded: ChannelDeliveryAttempt[] = [];
	const failed: ChannelDeliveryAttempt[] = [];

	await Promise.all(
		recipients.map(async (recipient) => {
			const report = await deliverToRecipient(recipient, { ...input, userId: recipient.id }, options);
			succeeded.push(...report.succeeded);
			failed.push(...report.failed);
		}),
	);

	if (options.throwOnChannelError && failed.length > 0) {
		throw new NotificationChannelDeliveryError(succeeded, failed);
	}
	return { succeeded, failed };
}

export async function notifySharedItem(params: {
	projectId: string;
	sharerId: string;
	sharerName: string;
	itemId: string;
	itemLabel: SharedItemLabel;
	itemTitle: string;
	visibility: Visibility;
	allowedUserIds?: string[];
	deliverExternally?: boolean;
	role?: ShareRole;
	isRoleChange?: boolean;
}): Promise<void> {
	const recipientIds = await resolveSharedItemRecipientIds(params);
	if (recipientIds.length === 0) {
		return;
	}

	const linkUrl = sharedItemPaths[params.itemLabel](params.itemId);
	const itemUrl = toAbsoluteShareUrl(linkUrl);

	const payload: SharedNotificationPayload = {
		kind: 'shared',
		sharerName: params.sharerName,
		itemLabel: params.itemLabel,
		itemTitle: params.itemTitle,
		...(params.itemLabel === 'story' && { storyId: params.itemId }),
		visibility: params.visibility,
		...(params.role && { role: params.role }),
		...(params.isRoleChange && { isRoleChange: true }),
	};

	await notifyUsers(recipientIds, {
		category: 'shared',
		title: describeSharedItemTitle(params),
		body: `"${params.itemTitle}"`,
		linkUrl,
		ctaLabel: `Open ${params.itemLabel}`,
		projectId: params.projectId,
		payload,
		channels: params.deliverExternally === false || params.isRoleChange ? ['in_app'] : ['in_app', 'email'],
		emailOverride: (recipient, unsubscribeUrl) =>
			buildSharedItemEmail(
				recipient,
				{
					sharerName: params.sharerName,
					itemLabel: params.itemLabel,
					itemTitle: params.itemTitle,
					itemUrl,
					role: params.role,
				},
				unsubscribeUrl,
			),
	});
}

function describeSharedItemTitle(params: {
	sharerName: string;
	itemLabel: SharedItemLabel;
	role?: ShareRole;
	isRoleChange?: boolean;
}): string {
	if (params.isRoleChange) {
		return params.role === 'viewer'
			? `${params.sharerName} changed your access to a ${params.itemLabel} to view only`
			: `${params.sharerName} gave you edit rights on a ${params.itemLabel}`;
	}
	const rights = params.role === 'editor' ? ', with edit rights' : '';
	return `${params.sharerName} shared a ${params.itemLabel} with you${rights}`;
}

async function resolveOwnerName(ownerId: string): Promise<string | undefined> {
	return (await userQueries.getUserName(ownerId)) ?? undefined;
}

async function namesForRowSecurityDecision(
	request: RowSecurityReviewNotificationPayload | undefined,
	ownerId: string | undefined,
): Promise<{ requesterId: string; requesterName: string; ownerName: string }> {
	const ownerName = request?.ownerName || (ownerId ? ((await resolveOwnerName(ownerId)) ?? '') : '');
	const requesterId = request?.requesterId || ownerId || '';
	if (request?.requesterName) {
		return { requesterId, requesterName: request.requesterName, ownerName };
	}
	if (requesterId && requesterId !== ownerId) {
		return {
			requesterId,
			requesterName: (await userQueries.getUserName(requesterId)) ?? ownerName,
			ownerName,
		};
	}
	return { requesterId, requesterName: ownerName, ownerName };
}

async function resolveSharedItemRecipientIds(params: {
	projectId: string;
	sharerId: string;
	itemId: string;
	itemLabel: SharedItemLabel;
	visibility: Visibility;
	allowedUserIds?: string[];
}): Promise<string[]> {
	const acl = await sharedItemAcl[params.itemLabel](params.itemId, params.projectId);
	if (!acl) {
		return [];
	}

	const hasCurrentAccess = buildShareAccessPredicate(acl);
	const intendedUserIds = params.visibility === 'specific' ? new Set(params.allowedUserIds ?? []) : null;

	const members = await projectQueries.listUsersWithProjectAccess(params.projectId);
	return members
		.filter((member) => member.id !== params.sharerId)
		.filter((member) => hasCurrentAccess(member.id))
		.filter((member) => intendedUserIds === null || intendedUserIds.has(member.id))
		.map((member) => member.id);
}

function buildShareAccessPredicate(acl: CommittedShareAcl): (userId: string) => boolean {
	if (acl.visibility === 'project') {
		return () => true;
	}
	const allowed = new Set(acl.allowedUserIds);
	return (userId) => allowed.has(userId);
}

function toAbsoluteShareUrl(linkUrl: string): string {
	return `${env.BETTER_AUTH_URL.replace(/\/$/, '')}${linkUrl}`;
}

/** A new request replaces the story's earlier items, so it reaches everyone again: unread, on top and by email. */
async function replaceRowSecurityReviewNotifications(params: {
	projectId: string;
	storyId: string;
	earlier: RowSecurityReview[];
	adminIds: string[];
	requesterId: string;
	title: string;
	body: string;
	linkUrl: string;
	payload: Omit<RowSecurityReviewNotificationPayload, 'role'>;
}): Promise<void> {
	if (!(await isWaitingForRowSecurityReview(params.projectId, params.storyId))) {
		return;
	}
	await notificationQueries.deleteNotifications(params.earlier.map((review) => review.id));
	const approverItem: Omit<NotifyInput, 'userId'> = {
		category: 'request',
		title: params.title,
		body: params.body,
		linkUrl: params.linkUrl,
		ctaLabel: 'Review sharing',
		projectId: params.projectId,
		payload: { ...params.payload, role: 'approver' } satisfies RowSecurityReviewNotificationPayload,
	};
	await notifyUsers(params.adminIds, { ...approverItem, channels: ['in_app'] });
	await notify({
		userId: params.requesterId,
		projectId: params.projectId,
		category: 'request',
		title: requesterPendingTitle(params.payload.storyTitle),
		body: params.body,
		linkUrl: params.linkUrl,
		ctaLabel: 'Open story',
		payload: { ...params.payload, role: 'requester' } satisfies RowSecurityReviewNotificationPayload,
		channels: ['in_app'],
	});
	if (!(await isWaitingForRowSecurityReview(params.projectId, params.storyId))) {
		await withdrawRowSecurityReviews(params.projectId, [params.storyId]);
		return;
	}
	await notifyUsers(params.adminIds, { ...approverItem, channels: ['email', 'slack'] });
}

async function isWaitingForRowSecurityReview(projectId: string, storyId: string): Promise<boolean> {
	const share = await sharedStoryQueries.getSharedStoryInfo(storyId, projectId);
	return share?.rowSecurityBypass === 'pending';
}

type ReviewNotification<T extends ReviewNotificationPayload> = DBNotification & { payload: T };
type RowSecurityReview = ReviewNotification<RowSecurityReviewNotificationPayload>;

function listRowSecurityReviews(projectId: string, storyIds: string[]): Promise<RowSecurityReview[]> {
	return listReviewNotifications(
		projectId,
		(payload): payload is RowSecurityReviewNotificationPayload =>
			isRowSecurityReviewPayload(payload) && storyIds.includes(payload.storyId),
	);
}

function listChatReviewNotifications(
	projectId: string,
	reviewId: string,
): Promise<ReviewNotification<ChatReviewNotificationPayload>[]> {
	return listReviewNotifications(
		projectId,
		(payload): payload is ChatReviewNotificationPayload =>
			isChatReviewPayload(payload) && payload.reviewId === reviewId,
	);
}

async function listReviewNotifications<T extends ReviewNotificationPayload>(
	projectId: string,
	isMatch: (payload: unknown) => payload is T,
): Promise<ReviewNotification<T>[]> {
	const requests = await notificationQueries.listByProjectAndCategory(projectId, 'request');
	return requests.filter((notification): notification is ReviewNotification<T> => isMatch(notification.payload));
}

export async function describeStoryAudience(projectId: string, storyId: string): Promise<string | null> {
	const access = await sharedStoryQueries.getStoryShareAccess(storyId, projectId);
	if (!access) {
		return null;
	}
	if (access.visibility === 'project') {
		return 'Everyone in the project';
	}
	const guests = await sharedStoryQueries.listSharedStoryGuests(access.shareId);
	const people = access.recipientUserIds.length + guests.length;
	if (people === 0 && access.allowedGroupIds.length > 0) {
		const groups = access.allowedGroupIds.length;
		return groups === 1 ? '1 group' : `${groups} groups`;
	}
	return people === 1 ? '1 person' : `${people} people`;
}

function requesterPendingTitle(storyTitle: string): string {
	return `Waiting for an admin · ${storyTitle}`;
}

/** The owner reads about their own rows, anyone else about the owner's. */
function rowsOwnerFor(userId: string, ownerId: string | undefined, ownerName: string): string {
	return userId === ownerId ? 'your' : `${ownerName}'s`;
}

function decidedRowSecurityTitle(
	payload: Pick<RowSecurityReviewNotificationPayload, 'role'>,
	reviewerName: string,
	isApproved: boolean,
	rows: string,
): string {
	if (payload.role === 'requester') {
		return isApproved
			? `${reviewerName} approved sharing a story with ${rows} row-level data rights`
			: `${reviewerName} declined sharing a story with ${rows} row-level data rights`;
	}
	return isApproved ? `Approved by ${reviewerName}` : `Declined by ${reviewerName}`;
}

function decidedRowSecurityBody(
	payload: RowSecurityReviewNotificationPayload,
	storyTitle: string,
	isApproved: boolean,
	rows: string,
): string {
	const note = payload.note?.trim();
	if (payload.role === 'requester' && !isApproved && note) {
		return `Viewers of "${storyTitle}" keep seeing their own rows. ${payload.decidedByName}: ${note}`;
	}
	return isApproved
		? `Viewers of "${storyTitle}" now see ${rows} rows.`
		: `Viewers of "${storyTitle}" keep seeing their own rows.`;
}

type DeliveryOptions = {
	throwOnChannelError?: boolean;
	skipDeliveries?: ChannelDeliveryAttempt[];
};

type RecipientDeliveryReport = {
	succeeded: ChannelDeliveryAttempt[];
	failed: ChannelDeliveryAttempt[];
};

async function deliverToRecipient(
	recipient: NotificationRecipient,
	input: NotifyInput,
	options: DeliveryOptions = {},
): Promise<RecipientDeliveryReport> {
	const skip = new Set(
		(options.skipDeliveries ?? [])
			.filter((attempt) => attempt.userId === recipient.id)
			.map((attempt) => attempt.channel),
	);
	const targets = notificationChannels.filter((channel) => {
		if (skip.has(channel.id)) {
			return false;
		}
		if (input.channels && !input.channels.includes(channel.id)) {
			return false;
		}
		return channel.isEnabled();
	});

	const results = await Promise.allSettled(
		targets.map((channel) =>
			channel.deliver(
				recipient,
				{
					category: input.category,
					title: input.title,
					body: input.body,
					linkUrl: input.linkUrl,
					ctaLabel: input.ctaLabel,
					payload: input.payload,
					projectId: input.projectId,
					isRead: input.isRead,
					emailAttachments: input.emailAttachments,
					emailBodyHtml: input.emailBodyHtml,
					table: input.table,
					emailOverride: input.emailOverride,
				},
				{ propagateErrors: options.throwOnChannelError },
			),
		),
	);

	const succeeded: ChannelDeliveryAttempt[] = [];
	const failed: ChannelDeliveryAttempt[] = [];
	results.forEach((result, index) => {
		const attempt = { userId: recipient.id, channel: targets[index].id };
		if (result.status === 'fulfilled') {
			succeeded.push(attempt);
			return;
		}
		failed.push({ ...attempt, error: describeError(result.reason) });
		logger.error(
			`Failed to deliver ${input.category} notification via ${targets[index].id}: ${String(result.reason)}`,
			{
				source: 'system',
				context: { userId: recipient.id, channel: targets[index].id },
			},
		);
	});

	return { succeeded, failed };
}

async function resolveRecipient(userId: string): Promise<NotificationRecipient | null> {
	const user = await userQueries.getUser({ id: userId });
	return user ? { id: user.id, name: user.name, email: user.email } : null;
}
