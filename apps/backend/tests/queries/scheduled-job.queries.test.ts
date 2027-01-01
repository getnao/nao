import '../../src/env';

import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	getActiveStoryJobStatus,
	getJobById,
	markJobFailed,
	rescheduleJob,
	upsertRecurringJob,
} from '../../src/queries/scheduled-job.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const UNIQUE_KEY = 'automation:pause-while-running';
const NEXT_RUN_AT = new Date('2026-09-28T11:00:00.000Z');
const WORKER_ID = 'worker-1';

describe('upsertRecurringJob', () => {
	beforeEach(async () => {
		await db.delete(s.scheduledJob).execute();
	});

	it.each(['paused', 'pending'] as const)(
		'keeps a running job running when asked to set it %s, so a resume cannot start a second run',
		async (status) => {
			await insertJob({ status: 'running' });

			const job = await upsertRecurringJob({
				name: 'automation.run',
				cron: '0 9 * * *',
				uniqueKey: UNIQUE_KEY,
				payload: { automationId: 'automation-1' },
				runAt: NEXT_RUN_AT,
				status,
				resetRunAtOnConflict: true,
			});

			expect(job.status).toBe('running');
			expect(job.cron).toBe('0 9 * * *');
			expect(job.attempts).toBe(1);
		},
	);

	it.each(['failed', 'pending', 'paused'] as const)(
		'only resets the schedule of failed jobs (%s)',
		async (status) => {
			const previous = await insertJob({ status });
			const job = await upsertRecurringJob({
				name: previous.name,
				cron: '0 9 * * *',
				uniqueKey: UNIQUE_KEY,
				runAt: NEXT_RUN_AT,
			});

			expect(job.cron).toBe('0 9 * * *');
			if (status === 'failed') {
				expect(job).toMatchObject({
					id: previous.id,
					status: 'pending',
					runAt: NEXT_RUN_AT,
					attempts: 0,
					lastError: null,
					lockedAt: null,
					lockedBy: null,
				});
			} else {
				expect(job).toMatchObject({ status, runAt: previous.runAt, attempts: previous.attempts });
			}
		},
	);
});

describe('rescheduleJob', () => {
	beforeEach(async () => {
		await db.delete(s.scheduledJob).execute();
	});

	it('keeps a job paused when its run ends after it was paused', async () => {
		const { id } = await insertJob({ status: 'paused' });

		await rescheduleJob(id, WORKER_ID, NEXT_RUN_AT);

		const job = await getJobById(id);
		expect(job).toMatchObject({
			status: 'paused',
			runAt: NEXT_RUN_AT,
			attempts: 0,
			lockedAt: null,
			lockedBy: null,
		});
	});

	it('puts a finished running job back on the calendar', async () => {
		const { id } = await insertJob({ status: 'running' });

		await rescheduleJob(id, WORKER_ID, NEXT_RUN_AT);

		await expect(getJobById(id)).resolves.toMatchObject({ status: 'pending', runAt: NEXT_RUN_AT });
	});
});

describe('markJobFailed', () => {
	beforeEach(async () => {
		await db.delete(s.scheduledJob).execute();
	});

	it.each([
		{ nextRunAt: NEXT_RUN_AT, otherwise: 'pending' },
		{ nextRunAt: null, otherwise: 'failed' },
	] as const)('keeps a paused job paused instead of marking it $otherwise', async ({ nextRunAt }) => {
		const { id } = await insertJob({ status: 'paused' });

		await markJobFailed(id, WORKER_ID, 'the run failed', nextRunAt);

		const job = await getJobById(id);
		expect(job).toMatchObject({ status: 'paused', lastError: 'the run failed', lockedAt: null, lockedBy: null });
	});
});

describe('getActiveStoryJobStatus', () => {
	beforeEach(async () => {
		await db.delete(s.scheduledJob).execute();
	});

	it.each([
		['pending', 'story.auto_fix', 'story-1', 'pending'],
		['running', 'story.auto_fix', 'story-1', 'running'],
		['failed', 'story.auto_fix', 'story-1', null],
		['running', 'story.refresh', 'story-1', null],
		['running', 'story.auto_fix', 'story-2', null],
	] as const)('finds a %s %s job of %s: %s', async (status, name, storyId, expected) => {
		await db.insert(s.scheduledJob).values({ name, payload: { storyId }, runAt: NEXT_RUN_AT, status });

		await expect(getActiveStoryJobStatus('story.auto_fix', 'story-1')).resolves.toBe(expected);
	});
});

async function insertJob({ status }: { status: 'running' | 'paused' | 'failed' | 'pending' }) {
	await db.insert(s.scheduledJob).values({
		id: 'job-1',
		name: 'automation.run',
		cron: '0 * * * *',
		uniqueKey: UNIQUE_KEY,
		payload: { automationId: 'automation-1' },
		runAt: new Date('2026-09-28T10:00:00.000Z'),
		status,
		attempts: status === 'failed' ? 5 : 1,
		lastError: status === 'failed' ? "No handler registered for 'automation.run'" : null,
		lockedAt: new Date('2026-09-28T10:00:00.000Z'),
		lockedBy: WORKER_ID,
	});
	const [job] = await db.select().from(s.scheduledJob).where(eq(s.scheduledJob.id, 'job-1'));
	return job;
}
