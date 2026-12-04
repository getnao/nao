import { and, asc, eq, gte, inArray, isNull, lt } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import type { MessageSource } from '../types/chat';
import { MESSAGE_SENDER_EXPR } from './usage.queries';

/** Sources where a human typed the prompt; the others are written by automations, other AIs or canned buttons. */
const HUMAN_PROMPT_SOURCES: MessageSource[] = [
	'web',
	'slack',
	'teams',
	'telegram',
	'mattermost',
	'discord',
	'whatsapp',
];

export interface PromptWindow {
	start: Date;
	end: Date;
}

export const listOrgPromptSenders = async (orgId: string, window: PromptWindow): Promise<string[]> => {
	const rows = await db
		.selectDistinct({ userId: MESSAGE_SENDER_EXPR })
		.from(s.chatMessage)
		.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
		.innerJoin(s.project, eq(s.chat.projectId, s.project.id))
		.where(humanPromptsOfOrg(orgId, window));
	return rows.map((row) => row.userId);
};

/** One text per prompt, its text parts joined in order. */
export const getUserPromptTexts = async (orgId: string, userId: string, window: PromptWindow): Promise<string[]> => {
	const rows = await db
		.select({ messageId: s.messagePart.messageId, text: s.messagePart.text })
		.from(s.messagePart)
		.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
		.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
		.innerJoin(s.project, eq(s.chat.projectId, s.project.id))
		.where(and(humanPromptsOfOrg(orgId, window), eq(MESSAGE_SENDER_EXPR, userId), eq(s.messagePart.type, 'text')))
		.orderBy(asc(s.chatMessage.createdAt), asc(s.messagePart.order));

	const partsByMessage = new Map<string, string[]>();
	for (const row of rows) {
		partsByMessage.set(row.messageId, [...(partsByMessage.get(row.messageId) ?? []), row.text ?? '']);
	}
	return [...partsByMessage.values()].map((parts) => parts.join('\n'));
};

function humanPromptsOfOrg(orgId: string, window: PromptWindow) {
	return and(
		eq(s.project.orgId, orgId),
		eq(s.chatMessage.role, 'user'),
		inArray(s.chatMessage.source, HUMAN_PROMPT_SOURCES),
		isNull(s.chatMessage.supersededAt),
		isNull(s.chat.deletedAt),
		gte(s.chatMessage.createdAt, window.start),
		lt(s.chatMessage.createdAt, window.end),
	);
}
