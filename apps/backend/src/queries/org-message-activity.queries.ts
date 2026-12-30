import { and, type Column, desc, eq, exists, gte, inArray, lte, type SQL } from 'drizzle-orm';
import type { SQLiteSelect } from 'drizzle-orm/sqlite-core';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import { CHAT_ACTIVITY_SOURCES } from '../types/chat';

const RECENT_ORG_MESSAGE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export async function hasRecentOrgMessages(orgId: string, now = new Date()): Promise<boolean> {
	const [message] = await selectOrgActivityMessages(orgId, orgMessageWindowStart(now), now).limit(1);
	return message !== undefined;
}

export function orgMessageWindowStart(now: Date): Date {
	return new Date(now.getTime() - RECENT_ORG_MESSAGE_WINDOW_MS);
}

export function orgHasMessagesSince(orgId: Column, since: Date, until?: Date): SQL {
	return exists(selectOrgActivityMessages(orgId, since, until));
}

export function selectLatestOrgActivityMessage(orgId: string | Column, since: Date, until?: Date) {
	return selectOrgActivityMessages(orgId, since, until).orderBy(desc(s.chatMessage.createdAt)).limit(1);
}

export function selectOrgUserMessages<T extends SQLiteSelect>(
	query: T,
	orgId: string | Column,
	since: Date,
	filter?: SQL,
) {
	return query
		.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
		.innerJoin(s.project, eq(s.chat.projectId, s.project.id))
		.where(
			and(
				eq(s.project.orgId, orgId),
				eq(s.chatMessage.role, 'user'),
				gte(s.chatMessage.createdAt, since),
				filter,
			),
		);
}

function selectOrgActivityMessages(orgId: string | Column, since: Date, until?: Date) {
	return selectOrgUserMessages(
		db.select({ createdAt: s.chatMessage.createdAt }).from(s.chatMessage).$dynamic(),
		orgId,
		since,
		and(inArray(s.chatMessage.source, CHAT_ACTIVITY_SOURCES), until && lte(s.chatMessage.createdAt, until)),
	);
}
