import type { StoryHealthNotificationPayload } from '@nao/shared/types';
import { and, count, desc, eq, exists, gte, inArray, isNull, or, sql } from 'drizzle-orm';

import s, { DBNotification, NewNotification } from '../db/abstractSchema';
import { db } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';
import type { StoryProblemKind } from '../types/notification';

export const createNotification = async (notification: NewNotification): Promise<DBNotification> => {
	const [created] = await db.insert(s.notification).values(notification).returning().execute();
	return created;
};

/** The newest notifications, plus older ones still waiting for the user so they never fall out of the Inbox. */
export const listNotifications = async (
	userId: string,
	projectId: string,
	limit: number,
): Promise<DBNotification[]> => {
	const [newest, waiting] = await Promise.all([
		listNewestNotifications(userId, projectId, limit),
		listWaitingNotifications(userId, projectId),
	]);
	const newestIds = new Set(newest.map((notification) => notification.id));
	return [...newest, ...waiting.filter((notification) => !newestIds.has(notification.id))];
};

const listNewestNotifications = (userId: string, projectId: string, limit: number) =>
	db
		.select()
		.from(s.notification)
		.where(
			and(eq(s.notification.userId, userId), eq(s.notification.projectId, projectId), isNotAboutDeletedSubject()),
		)
		.orderBy(desc(s.notification.createdAt))
		.limit(limit)
		.execute();

/** Mirrors `isWaitingNotification` in SQL, so finished requests and successful refreshes are never loaded. */
const listWaitingNotifications = (userId: string, projectId: string) =>
	db
		.select()
		.from(s.notification)
		.where(
			and(
				eq(s.notification.userId, userId),
				eq(s.notification.projectId, projectId),
				isNotAboutDeletedSubject(),
				or(
					and(
						eq(s.notification.category, 'request'),
						eq(payloadField('role'), 'approver'),
						eq(payloadField('status'), 'pending'),
					),
					and(
						eq(s.notification.category, 'story_health'),
						isNull(s.notification.readAt),
						isNull(payloadField('resolvedAt')),
					),
					and(
						eq(s.notification.category, 'story_refresh'),
						eq(payloadField('status'), 'failed'),
						isNull(s.notification.readAt),
						isNull(payloadField('resolvedAt')),
					),
				),
			),
		)
		.orderBy(desc(s.notification.createdAt))
		.execute();

export const countUnread = async (userId: string, projectId: string): Promise<number> => {
	const [row] = await db
		.select({ value: count() })
		.from(s.notification)
		.where(
			and(
				eq(s.notification.userId, userId),
				eq(s.notification.projectId, projectId),
				isNull(s.notification.readAt),
				isNotAboutDeletedSubject(),
			),
		)
		.execute();
	return row?.value ?? 0;
};

export const markRead = async (userId: string, notificationId: string, read = true): Promise<void> => {
	await db
		.update(s.notification)
		.set({ readAt: read ? new Date() : null })
		.where(and(eq(s.notification.id, notificationId), eq(s.notification.userId, userId)))
		.execute();
};

export const markAllRead = async (userId: string, projectId: string): Promise<void> => {
	await db
		.update(s.notification)
		.set({ readAt: new Date() })
		.where(
			and(
				eq(s.notification.userId, userId),
				eq(s.notification.projectId, projectId),
				isNull(s.notification.readAt),
			),
		)
		.execute();
};

export const listByProjectAndCategory = async (
	projectId: string,
	category: DBNotification['category'],
): Promise<DBNotification[]> => {
	return db
		.select()
		.from(s.notification)
		.where(and(eq(s.notification.projectId, projectId), eq(s.notification.category, category)))
		.execute();
};

export const updateNotification = async (
	id: string,
	change: Partial<Pick<DBNotification, 'title' | 'body' | 'payload' | 'readAt' | 'createdAt'>>,
): Promise<void> => {
	await db.update(s.notification).set(change).where(eq(s.notification.id, id)).execute();
};

export const deleteNotifications = async (ids: string[]): Promise<void> => {
	if (ids.length === 0) {
		return;
	}
	await db.delete(s.notification).where(inArray(s.notification.id, ids)).execute();
};

/** Checks the status as it deletes, as a decision can turn an item into its verdict after it was listed. */
export const deletePendingNotifications = async (ids: string[]): Promise<void> => {
	if (ids.length === 0) {
		return;
	}
	await db
		.delete(s.notification)
		.where(and(inArray(s.notification.id, ids), eq(payloadField('status'), 'pending')))
		.execute();
};

/** The user's item about a broken story, resolved or not, so a new failure updates it instead of adding another. */
export const findStoryProblem = async (
	userId: string,
	storyId: string,
	kind: StoryProblemKind,
): Promise<DBNotification | null> => {
	const [problem] = await db
		.select()
		.from(s.notification)
		.where(and(eq(s.notification.userId, userId), isStoryProblem(storyId, kind)))
		.orderBy(desc(s.notification.createdAt))
		.limit(1)
		.execute();
	return problem ?? null;
};

/** Every person's open item about the story, as the story may have changed owner since it broke. */
export const listOpenStoryProblems = async (storyId: string, kind: StoryProblemKind): Promise<DBNotification[]> => {
	return db
		.select()
		.from(s.notification)
		.where(and(isStoryProblem(storyId, kind), isNull(payloadField('resolvedAt'))))
		.execute();
};

/** Whether the user was already alerted about the story for the given UTC day (`YYYY-MM-DD`, today by default). */
export const hasStoryHealthAlert = async (
	userId: string,
	storyId: string,
	reason: StoryHealthNotificationPayload['reason'],
	day = new Date().toISOString().slice(0, 10),
): Promise<boolean> => {
	const startOfDay = new Date(`${day}T00:00:00.000Z`);
	const rows = await db
		.select({ payload: s.notification.payload, createdAt: s.notification.createdAt })
		.from(s.notification)
		.where(
			and(
				eq(s.notification.userId, userId),
				eq(s.notification.category, 'story_health'),
				gte(s.notification.createdAt, startOfDay),
			),
		)
		.execute();
	return rows.some(({ payload, createdAt }) => {
		const health = payload as Partial<StoryHealthNotificationPayload> | null;
		const alertDay = health?.day ?? createdAt.toISOString().slice(0, 10);
		return health?.storyId === storyId && health.reason === reason && alertDay === day;
	});
};

/**
 * An item about a story or an answer only makes sense with it, and both can be deleted, or an answer replaced by an
 * edit, by many paths without clearing the items about them.
 */
function isNotAboutDeletedSubject() {
	return and(isNotAboutDeletedStory(), isNotAboutDeletedAnswer());
}

function isNotAboutDeletedStory() {
	return or(
		isNull(payloadField('storyId')),
		exists(
			db
				.select({ id: s.story.id })
				.from(s.story)
				.where(eq(s.story.id, payloadField('storyId'))),
		),
	);
}

function isNotAboutDeletedAnswer() {
	return or(
		isNull(payloadField('messageId')),
		exists(
			db
				.select({ id: s.chatMessage.id })
				.from(s.chatMessage)
				.innerJoin(s.chat, eq(s.chat.id, s.chatMessage.chatId))
				.where(
					and(
						eq(s.chatMessage.id, payloadField('messageId')),
						isNull(s.chatMessage.supersededAt),
						isNull(s.chat.deletedAt),
					),
				),
		),
	);
}

function isStoryProblem(storyId: string, kind: StoryProblemKind) {
	return and(
		eq(payloadField('storyId'), storyId),
		kind === 'refresh'
			? and(eq(s.notification.category, 'story_refresh'), eq(payloadField('status'), 'failed'))
			: and(eq(s.notification.category, 'story_health'), eq(payloadField('reason'), 'delivery')),
	);
}

function payloadField(field: 'kind' | 'role' | 'status' | 'storyId' | 'messageId' | 'reason' | 'resolvedAt') {
	return dbConfig.dialect === Dialect.Postgres
		? sql<string | null>`${s.notification.payload}->>${field}`
		: sql<string | null>`json_extract(${s.notification.payload}, ${`$.${field}`})`;
}
