import { eq, inArray } from 'drizzle-orm';

import s, { type DBStoryDelivery, type NewStoryDelivery } from '../db/abstractSchema';
import { db, type DBExecutor, type DBTransaction, type Lockable } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';

export const getByStoryId = async (storyId: string, executor: DBExecutor = db): Promise<DBStoryDelivery | null> => {
	const [row] = await selectByStoryId(storyId, executor).execute();
	return row ?? null;
};

/** Locks the delivery row on PostgreSQL until the transaction ends, so a concurrent change cannot interleave. */
export const getByStoryIdForUpdate = async (storyId: string, executor: DBExecutor): Promise<DBStoryDelivery | null> => {
	const [row] = await lockForUpdate(selectByStoryId(storyId, executor)).execute();
	return row ?? null;
};

export const getByStoryIdSqlite = (storyId: string, transaction: DBTransaction): DBStoryDelivery | null => {
	return selectByStoryId(storyId, transaction).get() ?? null;
};

export const upsert = async (input: Omit<NewStoryDelivery, 'scheduledJobId'>): Promise<DBStoryDelivery> => {
	const [row] = await db
		.insert(s.storyDelivery)
		.values(input)
		.onConflictDoUpdate({
			target: s.storyDelivery.storyId,
			set: {
				enabled: input.enabled,
				cron: input.cron,
				scheduleDescription: input.scheduleDescription,
				channels: input.channels,
				recipientMode: input.recipientMode,
				recipientUserIds: input.recipientUserIds,
				recipientGroupIds: input.recipientGroupIds,
				projectId: input.projectId,
				updatedAt: new Date(),
			},
		})
		.returning()
		.execute();
	return row;
};

export const setEnabled = async (storyId: string, enabled: boolean): Promise<void> => {
	await db
		.update(s.storyDelivery)
		.set({ enabled, updatedAt: new Date() })
		.where(eq(s.storyDelivery.storyId, storyId))
		.execute();
};

export const disableAndResetRecipients = async (storyIds: string[], executor: DBExecutor = db): Promise<void> => {
	if (storyIds.length === 0) {
		return;
	}
	await updateToDisabledWithoutRecipients(storyIds, executor).execute();
};

export const disableAndResetRecipientsSqlite = (storyIds: string[], transaction: DBTransaction): void => {
	if (storyIds.length === 0) {
		return;
	}
	updateToDisabledWithoutRecipients(storyIds, transaction).run();
};

export const setRecipients = async (
	storyId: string,
	recipients: { userIds: string[]; groupIds: string[] },
	executor: DBExecutor = db,
): Promise<void> => {
	await updateRecipients(storyId, recipients, executor).execute();
};

export const setRecipientsSqlite = (
	storyId: string,
	recipients: { userIds: string[]; groupIds: string[] },
	transaction: DBTransaction,
): void => {
	updateRecipients(storyId, recipients, transaction).run();
};

export const setScheduledJobId = async (storyId: string, scheduledJobId: string | null): Promise<void> => {
	await db.update(s.storyDelivery).set({ scheduledJobId }).where(eq(s.storyDelivery.storyId, storyId)).execute();
};

function selectByStoryId(storyId: string, executor: DBExecutor) {
	return executor.select().from(s.storyDelivery).where(eq(s.storyDelivery.storyId, storyId)).limit(1);
}

function lockForUpdate<Query extends { execute(): unknown }>(query: Query): Query {
	return dbConfig.dialect === Dialect.Postgres ? (query as Query & Lockable<Query>).for('update') : query;
}

function updateToDisabledWithoutRecipients(storyIds: string[], executor: DBExecutor) {
	return executor
		.update(s.storyDelivery)
		.set({
			enabled: false,
			recipientMode: 'specific',
			recipientUserIds: [],
			recipientGroupIds: [],
			updatedAt: new Date(),
		})
		.where(inArray(s.storyDelivery.storyId, storyIds));
}

function updateRecipients(
	storyId: string,
	recipients: { userIds: string[]; groupIds: string[] },
	executor: DBExecutor,
) {
	return executor
		.update(s.storyDelivery)
		.set({ recipientUserIds: recipients.userIds, recipientGroupIds: recipients.groupIds, updatedAt: new Date() })
		.where(eq(s.storyDelivery.storyId, storyId));
}
