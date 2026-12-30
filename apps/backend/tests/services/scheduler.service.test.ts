import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	claimDueJobs: vi.fn(),
	deleteJob: vi.fn(),
	enqueueOnceJob: vi.fn(),
	getJobById: vi.fn(),
	hasProjectCloudBillingAccess: vi.fn(),
	isProjectUserReadOnly: vi.fn(),
	markJobFailed: vi.fn(),
	notifyScheduledWorkPaused: vi.fn(),
	reclaimStaleJobs: vi.fn(),
	renewJobLease: vi.fn(),
	rescheduleJob: vi.fn(),
	upsertRecurringJob: vi.fn(),
}));

vi.mock('../../src/queries/scheduled-job.queries', () => mocks);
vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await vi.importActual<typeof InMemoryDb>('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});
vi.mock('../../src/services/cloud-billing-access.service', () => ({
	hasProjectCloudBillingAccess: mocks.hasProjectCloudBillingAccess,
	isProjectUserReadOnly: mocks.isProjectUserReadOnly,
}));
vi.mock('../../src/services/seat-notification.service', () => ({
	notifyScheduledWorkPaused: mocks.notifyScheduledWorkPaused,
}));

vi.mock('../../src/utils/logger', () => ({
	logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
	serializeError: (error: unknown) => ({ error: String(error) }),
}));

import { APICallError } from 'ai';

import { db } from '../../src/db/db';
import type * as ScheduledJobQueries from '../../src/queries/scheduled-job.queries';
import {
	__resetSchedulerForTesting,
	DeferJobError,
	registerJob,
	startScheduler,
} from '../../src/services/scheduler.service';
import { ManagedCreditsExhaustedError } from '../../src/utils/error';
import type * as InMemoryDb from '../helpers/in-memory-db';

describe('scheduler', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-09-28T10:00:00.000Z'));
		vi.clearAllMocks();
		mocks.getJobById.mockResolvedValue(null);
		mocks.hasProjectCloudBillingAccess.mockResolvedValue(true);
		mocks.isProjectUserReadOnly.mockResolvedValue(false);
		mocks.reclaimStaleJobs.mockResolvedValue(0);
	});

	afterEach(async () => {
		await __resetSchedulerForTesting();
		vi.useRealTimers();
	});

	afterAll(async () => {
		await __resetSchedulerForTesting();
		db.$client.close();
	});

	it.each([
		{ attempts: 1, nextRunAt: new Date('2026-09-28T10:01:00.000Z') },
		{ attempts: 10, nextRunAt: null },
	])('defers unhandled jobs until attempts are exhausted ($attempts)', async ({ attempts, nextRunAt }) => {
		mocks.claimDueJobs.mockResolvedValueOnce([
			{
				id: 'billing-job',
				name: 'stripe.webhook',
				payload: { eventId: 'evt_cloud' },
				runAt: new Date(),
				cron: null,
				status: 'running',
				attempts,
				maxAttempts: 10,
			},
		]);

		startScheduler();
		await vi.advanceTimersByTimeAsync(0);

		expect(mocks.markJobFailed).toHaveBeenCalledWith(
			'billing-job',
			expect.any(String),
			"No handler registered for 'stripe.webhook'",
			nextRunAt,
		);
		expect(mocks.rescheduleJob).not.toHaveBeenCalled();
	});

	it('keeps an unhandled recurring job on the calendar after its retries are exhausted', async () => {
		mocks.claimDueJobs.mockResolvedValueOnce([
			{
				id: 'cleanup-job',
				name: 'workspace.cleanup',
				cron: '0 * * * *',
				status: 'running',
				attempts: 5,
				maxAttempts: 5,
			},
		]);

		startScheduler();
		await vi.advanceTimersByTimeAsync(0);

		expect(mocks.rescheduleJob).toHaveBeenCalledWith(
			'cleanup-job',
			expect.any(String),
			new Date('2026-09-28T11:00:00.000Z'),
		);
		expect(mocks.markJobFailed).not.toHaveBeenCalled();
	});

	it('claims due jobs without filtering handler names', async () => {
		mocks.claimDueJobs.mockResolvedValueOnce([]);

		startScheduler();
		await vi.advanceTimersByTimeAsync(0);

		expect(mocks.claimDueJobs).toHaveBeenCalledWith(new Date('2026-09-28T10:00:00.000Z'), 10, expect.any(String));
	});

	it.each([
		{ hasAccess: false, ownerReadOnly: false, expectedCalls: 0 },
		{ hasAccess: true, ownerReadOnly: true, expectedCalls: 0 },
		{ hasAccess: true, ownerReadOnly: false, expectedCalls: 1 },
	])(
		'checks project access and owner seat before running a registered handler ($hasAccess, $ownerReadOnly)',
		async ({ hasAccess, ownerReadOnly, expectedCalls }) => {
			const handler = vi.fn().mockResolvedValue(undefined);
			const resolveScope = vi.fn().mockResolvedValue({ projectId: 'project-1', ownerId: 'owner-1' });
			registerJob('story.refresh', handler, { resolveScope });
			mocks.hasProjectCloudBillingAccess.mockResolvedValue(hasAccess);
			mocks.isProjectUserReadOnly.mockResolvedValue(ownerReadOnly);
			mocks.claimDueJobs.mockResolvedValueOnce([
				{
					id: 'story-job',
					name: 'story.refresh',
					payload: { storyId: 'story-1' },
					runAt: new Date(),
					cron: '0 * * * *',
					status: 'running',
					attempts: 1,
					maxAttempts: 10,
				},
			]);

			startScheduler();
			await vi.advanceTimersByTimeAsync(0);

			expect(resolveScope).toHaveBeenCalledTimes(1);
			expect(mocks.hasProjectCloudBillingAccess).toHaveBeenCalledOnce();
			expect(mocks.hasProjectCloudBillingAccess).toHaveBeenCalledWith('project-1');
			expect(handler).toHaveBeenCalledTimes(expectedCalls);
			expect(mocks.notifyScheduledWorkPaused).toHaveBeenCalledTimes(hasAccess && ownerReadOnly ? 1 : 0);
			expect(mocks.rescheduleJob).toHaveBeenCalledWith(
				'story-job',
				expect.any(String),
				new Date('2026-09-28T11:00:00.000Z'),
			);
			expect(mocks.markJobFailed).not.toHaveBeenCalled();
		},
	);

	it.each([
		{ error: providerError(401), retried: false },
		{ error: new Error('Model error: invalid x-api-key', { cause: providerError(404) }), retried: false },
		{ error: new ManagedCreditsExhaustedError(1), retried: false },
		{ error: providerError(529), retried: true },
		{ error: new Error('connection reset'), retried: true },
	])('retries a failed job only when a retry can succeed ($error.message)', async ({ error, retried }) => {
		registerJob('context.recommendations', vi.fn().mockRejectedValue(error));
		mocks.claimDueJobs.mockResolvedValueOnce([
			{
				id: 'recommendations-job',
				name: 'context.recommendations',
				payload: {},
				runAt: new Date(),
				cron: '0 * * * *',
				status: 'running',
				attempts: 1,
				maxAttempts: 5,
			},
		]);

		startScheduler();
		await vi.advanceTimersByTimeAsync(0);

		expect(mocks.markJobFailed).toHaveBeenCalledTimes(retried ? 1 : 0);
		expect(mocks.rescheduleJob).toHaveBeenCalledTimes(retried ? 0 : 1);
		if (!retried) {
			expect(mocks.rescheduleJob).toHaveBeenCalledWith(
				'recommendations-job',
				expect.any(String),
				new Date('2026-09-28T11:00:00.000Z'),
			);
		}
	});

	it('keeps a one-off job of a project without access for a later run', async () => {
		const handler = vi.fn().mockResolvedValue(undefined);
		registerJob('story.delivery', handler, { resolveScope: () => ({ projectId: 'project-1' }) });
		mocks.hasProjectCloudBillingAccess.mockResolvedValue(false);
		mocks.claimDueJobs.mockResolvedValueOnce([
			{
				id: 'delivery-retry',
				name: 'story.delivery',
				payload: { storyId: 'story-1' },
				runAt: new Date(),
				cron: null,
				status: 'running',
				attempts: 1,
				maxAttempts: 10,
			},
		]);

		startScheduler();
		await vi.advanceTimersByTimeAsync(0);

		expect(handler).not.toHaveBeenCalled();
		expect(mocks.deleteJob).not.toHaveBeenCalled();
		expect(mocks.rescheduleJob).toHaveBeenCalledWith(
			'delivery-retry',
			expect.any(String),
			new Date('2026-09-28T11:00:00.000Z'),
		);
	});

	it('runs a deferred one-off job again later, without spending its only attempt', async () => {
		const runAt = new Date('2026-09-28T10:01:00.000Z');
		registerJob('story.auto_fix', vi.fn().mockRejectedValue(new DeferJobError(runAt)));
		mocks.claimDueJobs.mockResolvedValueOnce([
			{
				id: 'fix-job',
				name: 'story.auto_fix',
				payload: {},
				runAt: new Date(),
				cron: null,
				attempts: 1,
				maxAttempts: 1,
			},
		]);

		startScheduler();
		await vi.advanceTimersByTimeAsync(0);

		expect(mocks.rescheduleJob).toHaveBeenCalledWith('fix-job', expect.any(String), runAt);
		expect(mocks.markJobFailed).not.toHaveBeenCalled();
		expect(mocks.deleteJob).not.toHaveBeenCalled();
	});

	it('waits for an active poll before resetting scheduler state', async () => {
		let finishClaim: (jobs: []) => void = () => undefined;
		mocks.claimDueJobs
			.mockImplementationOnce(
				() =>
					new Promise<[]>((resolve) => {
						finishClaim = resolve;
					}),
			)
			.mockResolvedValueOnce([]);
		startScheduler();

		let resetFinished = false;
		const resetPromise = __resetSchedulerForTesting().then(() => {
			resetFinished = true;
		});
		await Promise.resolve();
		const resetFinishedWhilePollActive = resetFinished;
		finishClaim([]);
		await resetPromise;

		expect(resetFinishedWhilePollActive).toBe(false);

		startScheduler();
		await vi.advanceTimersByTimeAsync(0);

		expect(mocks.claimDueJobs).toHaveBeenLastCalledWith(
			new Date('2026-09-28T10:00:00.000Z'),
			10,
			expect.any(String),
		);
	});

	describe('with the real job queries', () => {
		let queries: typeof ScheduledJobQueries;
		let finishRun: () => void;
		const handler = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					finishRun = resolve;
				}),
		);
		const delegatedMocks = [
			mocks.claimDueJobs,
			mocks.deleteJob,
			mocks.getJobById,
			mocks.markJobFailed,
			mocks.reclaimStaleJobs,
			mocks.renewJobLease,
			mocks.rescheduleJob,
		];

		beforeEach(async () => {
			queries = await vi.importActual<typeof ScheduledJobQueries>('../../src/queries/scheduled-job.queries');
			mocks.claimDueJobs.mockImplementation(queries.claimDueJobs);
			mocks.deleteJob.mockImplementation(queries.deleteJob);
			mocks.getJobById.mockImplementation(queries.getJobById);
			mocks.markJobFailed.mockImplementation(queries.markJobFailed);
			mocks.reclaimStaleJobs.mockImplementation(queries.reclaimStaleJobs);
			mocks.renewJobLease.mockImplementation(queries.renewJobLease);
			mocks.rescheduleJob.mockImplementation(queries.rescheduleJob);
			registerJob('long.job', handler);
		});

		afterEach(async () => {
			finishRun();
			await __resetSchedulerForTesting();
			for (const mock of delegatedMocks) {
				mock.mockReset();
			}
		});

		it('keeps the lease of a job that runs longer than the lease duration', async () => {
			await queries.enqueueOnceJob({ name: 'long.job', uniqueKey: 'long-job-lease' });

			startScheduler();
			await vi.advanceTimersByTimeAsync(11 * 60_000);

			expect(handler).toHaveBeenCalledOnce();
			expect(await queries.claimDueJobs(new Date(), 10, 'worker-other')).toEqual([]);
		});

		it('leaves a job to the worker that took it over', async () => {
			await queries.enqueueOnceJob({ name: 'long.job', uniqueKey: 'long-job-takeover' });
			startScheduler();
			await vi.advanceTimersByTimeAsync(0);
			await queries.reclaimStaleJobs(new Date(), 0);
			const [takenOver] = await queries.claimDueJobs(new Date(), 10, 'worker-other');

			finishRun();
			await vi.advanceTimersByTimeAsync(0);

			expect(await queries.getJobById(takenOver.id)).toMatchObject({
				status: 'running',
				lockedBy: 'worker-other',
			});
		});
	});
});

function providerError(statusCode: number): APICallError {
	return new APICallError({
		message: `Provider answered ${statusCode}`,
		url: 'https://api.example.com',
		requestBodyValues: {},
		statusCode,
	});
}
