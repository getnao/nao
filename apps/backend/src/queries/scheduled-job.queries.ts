import { and, eq, inArray, isNotNull, like, lte, ne, or, type SQL, sql } from 'drizzle-orm';

import s, { type DBScheduledJob, type NewScheduledJob } from '../db/abstractSchema';
import { db, type DBExecutor } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';

export interface UpsertRecurringInput {
	name: string;
	cron: string;
	uniqueKey: string;
	payload?: Record<string, unknown>;
	runAt: Date;
	status?: DBScheduledJob['status'];
	maxAttempts?: number;
	resetRunAtOnConflict?: boolean;
}

/**
 * Register a recurring job without resetting its cadence on boot, unless it
 * previously stopped in the failed state.
 */
export const upsertRecurringJob = async (input: UpsertRecurringInput): Promise<DBScheduledJob> => {
	const [existing] = await db
		.select()
		.from(s.scheduledJob)
		.where(eq(s.scheduledJob.uniqueKey, input.uniqueKey))
		.limit(1)
		.execute();

	if (existing?.status === 'running') {
		return refreshRunningJobDefinition(existing.id, input);
	}

	const values: NewScheduledJob = {
		name: input.name,
		cron: input.cron,
		uniqueKey: input.uniqueKey,
		payload: input.payload,
		runAt: input.runAt,
		status: input.status,
		maxAttempts: input.maxAttempts,
	};
	const updateValues: Partial<NewScheduledJob> = {
		cron: input.cron,
		name: input.name,
		payload: input.payload,
	};
	if (input.status) {
		updateValues.status = input.status;
	}
	if (input.maxAttempts !== undefined) {
		updateValues.maxAttempts = input.maxAttempts;
	}
	if (input.resetRunAtOnConflict) {
		Object.assign(updateValues, resetRunFields(input.runAt));
	}

	if (existing?.status === 'failed' && existing.cron) {
		const job = s.scheduledJob;
		const [recovered] = await db
			.update(job)
			.set({ ...updateValues, ...resetRunFields(input.runAt), status: input.status ?? 'pending' })
			.where(and(eq(job.id, existing.id), eq(job.status, 'failed'), isNotNull(job.cron)))
			.returning()
			.execute();
		if (recovered) {
			return recovered;
		}
	}

	const [row] = await db
		.insert(s.scheduledJob)
		.values(values)
		.onConflictDoUpdate({
			target: s.scheduledJob.uniqueKey,
			set: updateValues,
		})
		.returning()
		.execute();

	return row;
};

const refreshRunningJobDefinition = async (id: string, input: UpsertRecurringInput): Promise<DBScheduledJob> => {
	const set: Partial<NewScheduledJob> = {
		cron: input.cron,
		name: input.name,
		payload: input.payload,
	};
	if (input.maxAttempts !== undefined) {
		set.maxAttempts = input.maxAttempts;
	}

	const [row] = await db.update(s.scheduledJob).set(set).where(eq(s.scheduledJob.id, id)).returning().execute();
	return row;
};

export interface EnqueueOnceInput {
	name: string;
	payload?: Record<string, unknown>;
	runAt?: Date;
	uniqueKey?: string;
	maxAttempts?: number;
}

export const enqueueOnceJob = (
	input: EnqueueOnceInput,
	executor: DBExecutor = db,
): DBScheduledJob | null | Promise<DBScheduledJob | null> => {
	const values: NewScheduledJob = {
		name: input.name,
		payload: input.payload,
		runAt: input.runAt ?? new Date(),
		uniqueKey: input.uniqueKey,
		maxAttempts: input.maxAttempts,
	};

	if (!input.uniqueKey) {
		const query = executor.insert(s.scheduledJob).values(values).returning();
		if (dbConfig.dialect === Dialect.Postgres) {
			return query.execute().then(([row]) => row);
		}
		const row = query.all()[0];
		return executor === db ? Promise.resolve(row) : row;
	}

	const query = executor.insert(s.scheduledJob).values(values).onConflictDoNothing().returning();
	if (dbConfig.dialect === Dialect.Postgres) {
		return query.execute().then(([row]) => row ?? null);
	}
	const row = query.all()[0] ?? null;
	return executor === db ? Promise.resolve(row) : row;
};

/**
 * Claim up to `limit` due jobs and mark them `running`. Uses a select-then-update
 * pattern with optimistic concurrency: the `WHERE status='pending'` clause on
 * the UPDATE prevents two workers from claiming the same row. Cheaper than
 * `FOR UPDATE SKIP LOCKED` and works identically on SQLite and Postgres.
 */
export const claimDueJobs = async (now: Date, limit: number, lockedBy: string): Promise<DBScheduledJob[]> => {
	const candidates = await db
		.select({ id: s.scheduledJob.id, name: s.scheduledJob.name })
		.from(s.scheduledJob)
		.where(and(eq(s.scheduledJob.status, 'pending'), lte(s.scheduledJob.runAt, now)))
		.orderBy(s.scheduledJob.runAt)
		.limit(limit)
		.execute();

	const claimed: DBScheduledJob[] = [];
	for (const { id, name } of candidates) {
		const [row] = await db
			.update(s.scheduledJob)
			.set({
				status: 'running',
				lockedAt: new Date(),
				lockedBy,
				attempts: sql`${s.scheduledJob.attempts} + 1`,
			})
			.where(and(eq(s.scheduledJob.id, id), eq(s.scheduledJob.name, name), eq(s.scheduledJob.status, 'pending')))
			.returning()
			.execute();
		if (row) {
			claimed.push(row);
		}
	}
	return claimed;
};

/**
 * Reclaim jobs that crashed mid-run. A worker that picks up a `running` row
 * whose lease is older than `leaseDurationMs` resets it to `pending`, leaving
 * the existing `attempts` count so retry budget is preserved.
 */
export const reclaimStaleJobs = async (now: Date, leaseDurationMs: number): Promise<number> => {
	const cutoff = new Date(now.getTime() - leaseDurationMs);
	const result = await db
		.update(s.scheduledJob)
		.set({ status: 'pending', lockedAt: null, lockedBy: null })
		.where(and(eq(s.scheduledJob.status, 'running'), lte(s.scheduledJob.lockedAt, cutoff)))
		.returning({ id: s.scheduledJob.id })
		.execute();
	return result.length;
};

export const renewJobLease = async (id: string, lockedBy: string): Promise<boolean> => {
	const result = await db
		.update(s.scheduledJob)
		.set({ lockedAt: new Date() })
		.where(
			and(eq(s.scheduledJob.id, id), eq(s.scheduledJob.status, 'running'), eq(s.scheduledJob.lockedBy, lockedBy)),
		)
		.returning({ id: s.scheduledJob.id })
		.execute();
	return result.length > 0;
};

export const getJobById = async (id: string): Promise<DBScheduledJob | null> => {
	const [row] = await db.select().from(s.scheduledJob).where(eq(s.scheduledJob.id, id)).limit(1).execute();
	return row ?? null;
};

export const listJobsByUniqueKeyPrefix = async (prefix: string): Promise<DBScheduledJob[]> => {
	return db
		.select()
		.from(s.scheduledJob)
		.where(like(s.scheduledJob.uniqueKey, `${prefix}%`))
		.orderBy(s.scheduledJob.createdAt)
		.execute();
};

export const getJobByUniqueKey = async (uniqueKey: string): Promise<DBScheduledJob | null> => {
	const [row] = await db
		.select()
		.from(s.scheduledJob)
		.where(eq(s.scheduledJob.uniqueKey, uniqueKey))
		.limit(1)
		.execute();
	return row ?? null;
};

export const deleteJob = async (id: string, lockedBy?: string): Promise<void> => {
	await db
		.delete(s.scheduledJob)
		.where(and(eq(s.scheduledJob.id, id), lockedBy ? eq(s.scheduledJob.lockedBy, lockedBy) : undefined))
		.execute();
};

export const deleteJobByUniqueKey = async (uniqueKey: string): Promise<void> => {
	await db.delete(s.scheduledJob).where(eq(s.scheduledJob.uniqueKey, uniqueKey)).execute();
};

/** Drops every job of a project: the ones keyed on the project itself, its automations and its stories. */
export const deleteProjectJobs = async (projectId: string): Promise<void> => {
	const automationIds = db
		.select({ id: s.automation.id })
		.from(s.automation)
		.where(eq(s.automation.projectId, projectId));
	const storyIds = db
		.select({ id: s.story.id })
		.from(s.story)
		.leftJoin(s.chat, eq(s.chat.id, s.story.chatId))
		.where(or(eq(s.story.projectId, projectId), eq(s.chat.projectId, projectId)));
	await db
		.delete(s.scheduledJob)
		.where(
			or(
				eq(payloadField('projectId'), projectId),
				inArray(payloadField('automationId'), automationIds),
				inArray(payloadField('storyId'), storyIds),
			),
		)
		.execute();
};

export const rescheduleJob = async (id: string, lockedBy: string, runAt: Date): Promise<void> => {
	await updateJobUnlessPaused(id, lockedBy, { ...resetRunFields(runAt), status: 'pending' });
};

function resetRunFields(runAt: Date) {
	return { runAt, attempts: 0, lastError: null, lockedAt: null, lockedBy: null };
}

export const markJobFailed = async (
	id: string,
	lockedBy: string,
	error: string,
	nextRunAt: Date | null,
): Promise<void> => {
	await updateJobUnlessPaused(id, lockedBy, {
		status: nextRunAt ? 'pending' : 'failed',
		runAt: nextRunAt ?? sql`${s.scheduledJob.runAt}`,
		lastError: error,
		lockedAt: null,
		lockedBy: null,
	});
};

async function updateJobUnlessPaused(
	id: string,
	lockedBy: string,
	{
		status,
		...fields
	}: {
		status: DBScheduledJob['status'];
		runAt: Date | SQL;
		attempts?: number;
		lastError: string | null;
		lockedAt: Date | null;
		lockedBy: string | null;
	},
): Promise<void> {
	const ownedByWorker = and(eq(s.scheduledJob.id, id), eq(s.scheduledJob.lockedBy, lockedBy));
	const [updated] = await db
		.update(s.scheduledJob)
		.set({ status, ...fields })
		.where(and(ownedByWorker, ne(s.scheduledJob.status, 'paused')))
		.returning({ id: s.scheduledJob.id })
		.execute();
	if (updated) {
		return;
	}
	await db
		.update(s.scheduledJob)
		.set(fields)
		.where(and(ownedByWorker, eq(s.scheduledJob.status, 'paused')))
		.execute();
}

export const getActiveStoryJobStatus = async (
	name: string,
	storyId: string,
): Promise<DBScheduledJob['status'] | null> => {
	const [job] = await db
		.select({ status: s.scheduledJob.status })
		.from(s.scheduledJob)
		.where(
			and(
				eq(s.scheduledJob.name, name),
				eq(payloadField('storyId'), storyId),
				inArray(s.scheduledJob.status, ['pending', 'running']),
			),
		)
		.limit(1)
		.execute();
	return job?.status ?? null;
};

export const updateJobPayload = async (id: string, payload: Record<string, unknown>): Promise<void> => {
	await db.update(s.scheduledJob).set({ payload }).where(eq(s.scheduledJob.id, id)).execute();
};

function payloadField(field: string) {
	return dbConfig.dialect === Dialect.Postgres
		? sql<string | null>`${s.scheduledJob.payload}->>${field}`
		: sql<string | null>`json_extract(${s.scheduledJob.payload}, ${`$.${field}`})`;
}
