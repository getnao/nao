import type { ChatReviewStatus, ChatReviewVerdict } from '@nao/shared/types';
import { and, asc, eq, getTableColumns, isNull, sql } from 'drizzle-orm';

import s, { DBChatReview, NewChatReview } from '../db/abstractSchema';
import { db } from '../db/db';

export type ChatReviewSubject = {
	chatId: string;
	chatTitle: string;
	projectId: string;
	ownerId: string;
	messageRole: string;
};

export type ChatReviewWithChat = DBChatReview & { projectId: string; chatTitle: string };

export type ChatReviewItem = DBChatReview & { requesterName: string | null; reviewerName: string | null };

/** Pending while a current answer of the chat waits for the data team, else the verdict of its latest review. */
export const chatReviewStatusExpr = sql<ChatReviewStatus | null>`coalesce(
	(select 'pending' from ${s.chatReview} where ${isReviewOfCurrentAnswerInChat()} and ${s.chatReview.status} = 'pending' limit 1),
	(select ${s.chatReview.status} from ${s.chatReview} where ${isReviewOfCurrentAnswerInChat()} and ${s.chatReview.status} <> 'pending' order by ${s.chatReview.reviewedAt} desc limit 1)
)`;

export const getChatReviewSubject = async (chatId: string, messageId: string): Promise<ChatReviewSubject | null> => {
	const [subject] = await db
		.select({
			chatId: s.chat.id,
			chatTitle: s.chat.title,
			projectId: s.chat.projectId,
			ownerId: s.chat.userId,
			messageRole: s.chatMessage.role,
		})
		.from(s.chat)
		.innerJoin(s.chatMessage, and(eq(s.chatMessage.chatId, s.chat.id), eq(s.chatMessage.id, messageId)))
		.where(and(eq(s.chat.id, chatId), isNull(s.chat.deletedAt), isNull(s.chatMessage.supersededAt)))
		.execute();
	return subject ?? null;
};

/** Null when the answer already waits for a review. */
export const createChatReview = async (review: NewChatReview): Promise<DBChatReview | null> => {
	const [created] = await db.insert(s.chatReview).values(review).onConflictDoNothing().returning().execute();
	return created ?? null;
};

export const getChatReview = async (reviewId: string): Promise<ChatReviewWithChat | null> => {
	const [row] = await db
		.select({ review: s.chatReview, projectId: s.chat.projectId, chatTitle: s.chat.title })
		.from(s.chatReview)
		.innerJoin(s.chat, eq(s.chat.id, s.chatReview.chatId))
		.innerJoin(s.chatMessage, eq(s.chatMessage.id, s.chatReview.messageId))
		.where(and(eq(s.chatReview.id, reviewId), isNull(s.chat.deletedAt), isNull(s.chatMessage.supersededAt)))
		.execute();
	return row ? { ...row.review, projectId: row.projectId, chatTitle: row.chatTitle } : null;
};

export const isChatReviewPending = async (reviewId: string): Promise<boolean> => {
	const [row] = await db
		.select({ id: s.chatReview.id })
		.from(s.chatReview)
		.where(and(eq(s.chatReview.id, reviewId), eq(s.chatReview.status, 'pending')))
		.execute();
	return Boolean(row);
};

/** Null when someone else decided first. */
export const decideChatReview = async (params: {
	reviewId: string;
	reviewerId: string;
	verdict: ChatReviewVerdict;
	comment: string | null;
}): Promise<DBChatReview | null> => {
	const [decided] = await db
		.update(s.chatReview)
		.set({ status: params.verdict, reviewerId: params.reviewerId, comment: params.comment, reviewedAt: new Date() })
		.where(and(eq(s.chatReview.id, params.reviewId), eq(s.chatReview.status, 'pending')))
		.returning()
		.execute();
	return decided ?? null;
};

/** Null when the data team decided first. */
export const deletePendingChatReview = async (reviewId: string, requesterId: string): Promise<DBChatReview | null> => {
	const [deleted] = await db
		.delete(s.chatReview)
		.where(
			and(
				eq(s.chatReview.id, reviewId),
				eq(s.chatReview.requesterId, requesterId),
				eq(s.chatReview.status, 'pending'),
			),
		)
		.returning()
		.execute();
	return deleted ?? null;
};

export const listChatReviews = async (chatId: string): Promise<ChatReviewItem[]> => {
	return db
		.select({
			...getTableColumns(s.chatReview),
			requesterName: userNameExpr(s.chatReview.requesterId),
			reviewerName: userNameExpr(s.chatReview.reviewerId),
		})
		.from(s.chatReview)
		.where(eq(s.chatReview.chatId, chatId))
		.orderBy(asc(s.chatReview.createdAt))
		.execute();
};

/** A replaced answer keeps its reviews, only hidden, since switching back to its version brings them back. */
function isReviewOfCurrentAnswerInChat() {
	return sql`${s.chatReview.chatId} = ${s.chat.id} and exists(select 1 from ${s.chatMessage} where ${s.chatMessage.id} = ${s.chatReview.messageId} and ${s.chatMessage.supersededAt} is null)`;
}

function userNameExpr(userId: typeof s.chatReview.requesterId | typeof s.chatReview.reviewerId) {
	return sql<string | null>`(select ${s.user.name} from ${s.user} where ${s.user.id} = ${userId})`;
}
