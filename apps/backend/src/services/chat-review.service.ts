import type { ChatReviewVerdict, UserRole } from '@nao/shared/types';
import { isDataTeamRole } from '@nao/shared/types';
import { TRPCError } from '@trpc/server';
import { Effect } from 'effect';

import type { DBChatReview } from '../db/abstractSchema';
import * as chatQueries from '../queries/chat.queries';
import type { ChatReviewItem, ChatReviewWithChat } from '../queries/chat-review.queries';
import * as chatReviewQueries from '../queries/chat-review.queries';
import * as projectQueries from '../queries/project.queries';
import { fromPromise, runInBackground } from '../utils/effect-runtime';
import { logger } from '../utils/logger';
import { resolveSeatedProjectRole } from './cloud-billing-access.service';
import { notifyChatReviewDecided, notifyChatReviewRequested, withdrawChatReview } from './notification.service';

type Actor = { id: string; name: string };

export async function requestChatReview(params: {
	requester: Actor;
	chatId: string;
	messageId: string;
	note: string | null;
}): Promise<DBChatReview> {
	const subject = await chatReviewQueries.getChatReviewSubject(params.chatId, params.messageId);
	const role = subject && (await getSeatedRole(subject.projectId, params.requester.id));
	if (!subject || subject.ownerId !== params.requester.id || !role) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Answer not found.' });
	}
	if (role === 'viewer') {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Viewers cannot ask for a review.' });
	}
	if (subject.messageRole !== 'assistant') {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only an answer of nao can be reviewed.' });
	}
	const reviewerIds = await listReviewerIds(subject.projectId, params.requester.id);
	if (!reviewerIds.length) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'Nobody else in the data team can review this answer.' });
	}

	const review = await chatReviewQueries.createChatReview({
		chatId: subject.chatId,
		messageId: params.messageId,
		requesterId: params.requester.id,
		requestNote: params.note,
	});
	if (!review) {
		throw new TRPCError({ code: 'CONFLICT', message: 'This answer already waits for a review.' });
	}

	runInBackground(
		fromPromise(() =>
			notifyChatReviewRequested({
				projectId: subject.projectId,
				review,
				chatTitle: subject.chatTitle,
				requesterName: params.requester.name,
				reviewerIds,
			}),
		).pipe(Effect.catch((error) => Effect.sync(() => logNotificationFailure(error, subject.projectId)))),
	);
	return review;
}

export async function cancelChatReviewRequest(params: { requester: Actor; reviewId: string }): Promise<void> {
	const review = await chatReviewQueries.getChatReview(params.reviewId);
	const isRequester = review?.requesterId === params.requester.id;
	if (!review || !isRequester || !(await getSeatedRole(review.projectId, params.requester.id))) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Review request not found.' });
	}

	const cancelled = await chatReviewQueries.deletePendingChatReview(review.id, params.requester.id);
	if (!cancelled) {
		throw new TRPCError({ code: 'CONFLICT', message: 'This review request was already reviewed or withdrawn.' });
	}

	await withdrawChatReview(review.projectId, review.id).catch((error) =>
		logNotificationFailure(error, review.projectId),
	);
}

export async function decideChatReviewRequest(params: {
	reviewer: Actor;
	reviewId: string;
	verdict: ChatReviewVerdict;
	comment: string | null;
}): Promise<DBChatReview> {
	const review = await chatReviewQueries.getChatReview(params.reviewId);
	if (!review || !isDataTeamRole(await getSeatedRole(review.projectId, params.reviewer.id))) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Review request not found.' });
	}
	if (review.requesterId === params.reviewer.id) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Someone else of the data team must review your answer.' });
	}

	const decided = await chatReviewQueries.decideChatReview({
		reviewId: review.id,
		reviewerId: params.reviewer.id,
		verdict: params.verdict,
		comment: params.comment,
	});
	if (!decided) {
		throw new TRPCError({ code: 'CONFLICT', message: 'This review request was already reviewed or withdrawn.' });
	}

	await notifyVerdict(review, decided, params.reviewer.name).catch((error) =>
		logNotificationFailure(error, review.projectId),
	);
	return decided;
}

/** The owner follows their requests, and the data team reviews them: nobody else reads them. */
export async function listChatReviewsForUser(chatId: string, userId: string): Promise<ChatReviewItem[]> {
	const [projectId, ownerId] = await Promise.all([
		chatQueries.getActiveChatProjectId(chatId),
		chatQueries.getChatOwnerId(chatId),
	]);
	const role = projectId ? await getSeatedRole(projectId, userId) : null;
	if (!role || (ownerId !== userId && !isDataTeamRole(role))) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Chat not found.' });
	}
	return chatReviewQueries.listChatReviews(chatId);
}

async function getSeatedRole(projectId: string, userId: string): Promise<UserRole | null> {
	return resolveSeatedProjectRole(projectId, userId, await projectQueries.getUserRoleInProject(projectId, userId));
}

async function listReviewerIds(projectId: string, requesterId: string): Promise<string[]> {
	const candidates = (await projectQueries.listUsersWithProjectAccess(projectId)).filter(
		(member) => isDataTeamRole(member.role) && member.id !== requesterId,
	);
	const seatedRoles = await Promise.all(
		candidates.map((member) => resolveSeatedProjectRole(projectId, member.id, member.role)),
	);
	return candidates.filter((_, index) => isDataTeamRole(seatedRoles[index])).map((member) => member.id);
}

async function notifyVerdict(review: ChatReviewWithChat, decided: DBChatReview, reviewerName: string): Promise<void> {
	await notifyChatReviewDecided({
		projectId: review.projectId,
		review: decided,
		chatTitle: review.chatTitle,
		reviewerName,
		reviewerIds: await listReviewerIds(review.projectId, review.requesterId),
	});
}

function logNotificationFailure(error: unknown, projectId: string): void {
	logger.error(`Failed to notify about a chat review: ${String(error)}`, { source: 'system', projectId });
}
