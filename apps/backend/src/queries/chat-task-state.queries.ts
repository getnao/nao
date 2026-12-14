import { eq, inArray, max } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';

export interface ChatTaskState {
	settledAt: number | null;
	snoozedUntil: number | null;
}

export const listChatTaskStates = async (userId: string): Promise<Map<string, ChatTaskState>> => {
	const rows = await db
		.select({
			chatId: s.chatTaskState.chatId,
			settledAt: s.chatTaskState.settledAt,
			snoozedUntil: s.chatTaskState.snoozedUntil,
		})
		.from(s.chatTaskState)
		.where(eq(s.chatTaskState.userId, userId))
		.execute();
	return new Map(
		rows.map((row) => [
			row.chatId,
			{ settledAt: row.settledAt?.getTime() ?? null, snoozedUntil: row.snoozedUntil?.getTime() ?? null },
		]),
	);
};

export const saveChatTaskState = async (
	userId: string,
	chatId: string,
	state: { settledAt: Date | null; snoozedUntil: Date | null },
): Promise<void> => {
	await db
		.insert(s.chatTaskState)
		.values({ userId, chatId, ...state })
		.onConflictDoUpdate({ target: [s.chatTaskState.userId, s.chatTaskState.chatId], set: state })
		.execute();
};

export const listLastMessageTimes = async (chatIds: string[]): Promise<Map<string, number>> => {
	if (chatIds.length === 0) {
		return new Map();
	}
	const rows = await db
		.select({ chatId: s.chatMessage.chatId, lastMessageAt: max(s.chatMessage.createdAt) })
		.from(s.chatMessage)
		.where(inArray(s.chatMessage.chatId, chatIds))
		.groupBy(s.chatMessage.chatId)
		.execute();
	return new Map(rows.map((row) => [row.chatId, row.lastMessageAt?.getTime() ?? 0]));
};

export const listShareTimes = async (shareIds: string[]): Promise<Map<string, number>> => {
	if (shareIds.length === 0) {
		return new Map();
	}
	const rows = await db
		.select({ id: s.sharedChat.id, createdAt: s.sharedChat.createdAt })
		.from(s.sharedChat)
		.where(inArray(s.sharedChat.id, shareIds))
		.execute();
	return new Map(rows.map((row) => [row.id, row.createdAt.getTime()]));
};
