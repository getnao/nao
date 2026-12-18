import type { StoryHealthNotificationPayload } from '@nao/shared/types';
import { isWaitingNotification } from '@nao/shared/types';
import { and, count, desc, eq, gte, inArray, isNull, or } from 'drizzle-orm';

import s, { DBNotification, NewNotification } from '../db/abstractSchema';
import { db } from '../db/db';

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
	const [newest, candidates] = await Promise.all([
		listNewestNotifications(userId, projectId, limit),
		listWaitingCandidates(userId, projectId),
	]);
	const newestIds = new Set(newest.map((notification) => notification.id));
	const olderWaiting = candidates.filter(
		(notification) => !newestIds.has(notification.id) && isWaitingNotification(notification),
	);
	return [...newest, ...olderWaiting];
};

const listNewestNotifications = (userId: string, projectId: string, limit: number) =>
	db
		.select()
		.from(s.notification)
		.where(and(eq(s.notification.userId, userId), eq(s.notification.projectId, projectId)))
		.orderBy(desc(s.notification.createdAt))
		.limit(limit)
		.execute();

const listWaitingCandidates = (userId: string, projectId: string) =>
	db
		.select()
		.from(s.notification)
		.where(
			and(
				eq(s.notification.userId, userId),
				eq(s.notification.projectId, projectId),
				or(
					eq(s.notification.category, 'request'),
					and(
						inArray(s.notification.category, ['story_health', 'story_refresh']),
						isNull(s.notification.readAt),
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
	change: Partial<Pick<DBNotification, 'title' | 'body' | 'payload'>>,
): Promise<void> => {
	await db.update(s.notification).set(change).where(eq(s.notification.id, id)).execute();
};

export const deleteNotifications = async (ids: string[]): Promise<void> => {
	if (ids.length === 0) {
		return;
	}
	await db.delete(s.notification).where(inArray(s.notification.id, ids)).execute();
};

/** Story health alerts go out once a day at most per story and reason. */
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
