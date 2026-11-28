import type { StoryHealthNotificationPayload } from '@nao/shared/types';
import { and, count, desc, eq, gte, isNull } from 'drizzle-orm';

import s, { DBNotification, NewNotification } from '../db/abstractSchema';
import { db } from '../db/db';

export const createNotification = async (notification: NewNotification): Promise<DBNotification> => {
	const [created] = await db.insert(s.notification).values(notification).returning().execute();
	return created;
};

export const listNotifications = async (
	userId: string,
	projectId: string,
	limit: number,
): Promise<DBNotification[]> => {
	return db
		.select()
		.from(s.notification)
		.where(and(eq(s.notification.userId, userId), eq(s.notification.projectId, projectId)))
		.orderBy(desc(s.notification.createdAt))
		.limit(limit)
		.execute();
};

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
