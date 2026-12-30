import { APICallError, RetryError } from 'ai';
import { CronExpressionParser } from 'cron-parser';
import { Effect } from 'effect';

import type { DBScheduledJob } from '../db/abstractSchema';
import * as scheduledJobQueries from '../queries/scheduled-job.queries';
import { fromPromise, repeatInBackground, withHeartbeat } from '../utils/effect-runtime';
import { BudgetExceededError, ManagedCreditsExhaustedError } from '../utils/error';
import { logger, serializeError } from '../utils/logger';
import { UnsafeUrlError } from '../utils/security-errors';
import { hasProjectCloudBillingAccess, isProjectUserReadOnly } from './cloud-billing-access.service';
import { notifyScheduledWorkPaused } from './seat-notification.service';

export type JobHandler<T = unknown> = (payload: T, job: DBScheduledJob) => Promise<void>;
/** `ownerId` is the person the job acts for: it is skipped while they have no seat. */
export type JobScope = { projectId: string; ownerId?: string };
export type JobScopeResolver<T = unknown> = (payload: T) => JobScope | null | Promise<JobScope | null>;

interface JobRegistration<T = unknown> {
	handler: JobHandler<T>;
	resolveScope?: JobScopeResolver<T>;
}

interface RegisterJobOptions<T> {
	resolveScope?: JobScopeResolver<T>;
}

/** Thrown by a handler to run its job again at `runAt` without spending an attempt, instead of holding the poll. */
export class DeferJobError extends Error {
	constructor(readonly runAt: Date) {
		super(`Job deferred until ${runAt.toISOString()}`);
	}
}

const POLL_INTERVAL_MS = 30_000;
const RECLAIM_INTERVAL_MS = 60_000;
const LEASE_DURATION_MS = 10 * 60_000;
const LEASE_RENEW_INTERVAL_MS = 30_000;
const CLAIM_BATCH_SIZE = 10;
const SKIPPED_ONE_OFF_DEFER_MS = 60 * 60_000;
const RETRY_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000, 600_000];

const handlers = new Map<string, JobRegistration>();
const instanceId = `worker-${crypto.randomUUID().slice(0, 8)}`;

let stopLoops: (() => Promise<void>) | null = null;

export function registerJob<T = unknown>(
	name: string,
	handler: JobHandler<T>,
	options: RegisterJobOptions<T> = {},
): void {
	handlers.set(name, {
		handler: handler as JobHandler,
		resolveScope: options.resolveScope as JobScopeResolver | undefined,
	});
}

export interface EnsureRecurringInput {
	name: string;
	cron: string;
	uniqueKey: string;
	payload?: Record<string, unknown>;
	maxAttempts?: number;
	/** When the job already exists, reset its `runAt` to the next cron tick. */
	resetRunAtOnConflict?: boolean;
}

/**
 * Idempotently register a recurring job in the database. Safe to call on every
 * boot — the row is created once and refreshed in place if the cron expression
 * changes in code.
 */
export async function ensureRecurring(input: EnsureRecurringInput): Promise<void> {
	const runAt = nextCronTick(input.cron, new Date());
	if (!runAt) {
		throw new Error(`Invalid cron expression for job '${input.name}': ${input.cron}`);
	}
	await scheduledJobQueries.upsertRecurringJob({
		name: input.name,
		cron: input.cron,
		uniqueKey: input.uniqueKey,
		payload: input.payload,
		runAt,
		maxAttempts: input.maxAttempts,
		resetRunAtOnConflict: input.resetRunAtOnConflict,
	});
}

export interface EnqueueOnceInput {
	name: string;
	payload?: Record<string, unknown>;
	runAt?: Date;
	uniqueKey?: string;
	maxAttempts?: number;
}

export async function enqueueOnce(input: EnqueueOnceInput): Promise<void> {
	await scheduledJobQueries.enqueueOnceJob(input);
}

export function startScheduler(): void {
	if (stopLoops) {
		return;
	}
	const stopPolling = repeatInBackground('Scheduler poll', pollDueJobs, POLL_INTERVAL_MS, { immediately: true });
	const stopReclaiming = repeatInBackground('Scheduler reclaim', reclaimStaleJobs, RECLAIM_INTERVAL_MS);
	stopLoops = async () => {
		await Promise.all([stopPolling(), stopReclaiming()]);
	};
}

/** Stops claiming jobs. The jobs already claimed still run to the end. */
export function stopScheduler(): Promise<void> {
	const stop = stopLoops;
	stopLoops = null;
	return stop ? stop() : Promise.resolve();
}

export async function __resetSchedulerForTesting(): Promise<void> {
	await stopScheduler();
	handlers.clear();
}

/** Uninterruptible, so that stopping the scheduler waits for the claimed jobs to be run and rescheduled. */
const pollDueJobs = Effect.gen(function* () {
	const jobs = yield* fromPromise(() => scheduledJobQueries.claimDueJobs(new Date(), CLAIM_BATCH_SIZE, instanceId));
	yield* Effect.forEach(jobs, runJob, { concurrency: 'unbounded', discard: true });
}).pipe(Effect.uninterruptible);

const reclaimStaleJobs = Effect.gen(function* () {
	const reclaimed = yield* fromPromise(() => scheduledJobQueries.reclaimStaleJobs(new Date(), LEASE_DURATION_MS));
	if (reclaimed > 0) {
		logger.warn(`Scheduler reclaimed ${reclaimed} stale job(s)`, { source: 'system' });
	}
});

function runJob(job: DBScheduledJob): Effect.Effect<void, unknown> {
	return fromPromise(() => executeJob(job)).pipe(
		withHeartbeat({
			name: `Lease renewal of job "${job.name}"`,
			beat: () => renewLease(job),
			every: LEASE_RENEW_INTERVAL_MS,
		}),
		Effect.withSpan('scheduler.job', {
			attributes: { 'job.id': job.id, 'job.name': job.name, 'job.attempts': job.attempts },
		}),
	);
}

async function renewLease(job: DBScheduledJob): Promise<void> {
	try {
		const renewed = await scheduledJobQueries.renewJobLease(job.id, instanceId);
		if (!renewed) {
			logger.warn(`Lost lease on job '${job.name}' while still running; another worker may have taken it over`, {
				source: 'system',
				context: { jobId: job.id, name: job.name },
			});
		}
	} catch (error) {
		logger.warn(`Failed to renew lease on job '${job.name}'`, {
			source: 'system',
			context: { jobId: job.id, name: job.name, error: serializeError(error) },
		});
	}
}

async function executeJob(job: DBScheduledJob): Promise<void> {
	const registration = handlers.get(job.name);
	if (!registration) {
		const canRetry = job.attempts < job.maxAttempts;
		const now = new Date();
		const nextTick = !canRetry && job.cron ? nextCronTick(job.cron, now) : null;
		if (nextTick) {
			await scheduledJobQueries.rescheduleJob(job.id, instanceId, nextTick);
		} else {
			await scheduledJobQueries.markJobFailed(
				job.id,
				instanceId,
				`No handler registered for '${job.name}'`,
				canRetry ? new Date(now.getTime() + RECLAIM_INTERVAL_MS) : null,
			);
		}
		logger.warn(
			`Scheduler ${canRetry || nextTick ? 'deferred' : 'dropped'} job '${job.name}': no handler registered`,
			{ source: 'system', context: { jobId: job.id, name: job.name } },
		);
		return;
	}

	try {
		const payload = job.payload ?? {};
		const scope = await registration.resolveScope?.(payload);
		if (scope && !(await hasProjectCloudBillingAccess(scope.projectId))) {
			logger.info(
				`Scheduler skipped job '${job.name}': the project is deactivated or its cloud billing access is restricted`,
				{
					source: 'system',
					context: { jobId: job.id, name: job.name, projectId: scope.projectId },
				},
			);
			await onJobSkipped(job);
			return;
		}
		if (scope?.ownerId && (await isProjectUserReadOnly(scope.projectId, scope.ownerId))) {
			logger.info(`Scheduler skipped job '${job.name}': its owner has no seat`, {
				source: 'system',
				context: { jobId: job.id, name: job.name, projectId: scope.projectId, ownerId: scope.ownerId },
			});
			await notifyScheduledWorkPaused(scope.projectId, scope.ownerId);
			await onJobSkipped(job);
			return;
		}
		await registration.handler(payload, job);
		await onJobSuccess(job);
	} catch (err) {
		if (err instanceof DeferJobError) {
			await scheduledJobQueries.rescheduleJob(job.id, instanceId, err.runAt);
			return;
		}
		await onJobFailure(job, err);
	}
}

/** A recurring job waits for its next tick; a one-off job is kept for when its project gets access back. */
async function onJobSkipped(job: DBScheduledJob): Promise<void> {
	if (job.cron) {
		await onJobSuccess(job);
		return;
	}
	await scheduledJobQueries.rescheduleJob(job.id, instanceId, new Date(Date.now() + SKIPPED_ONE_OFF_DEFER_MS));
}

async function onJobSuccess(job: DBScheduledJob): Promise<void> {
	// Re-read the row: the cron may have been edited (or the job promoted to one-off)
	// while it was running, and the next run must reflect the current definition.
	const current = (await scheduledJobQueries.getJobById(job.id)) ?? job;
	if (!current.cron) {
		await scheduledJobQueries.deleteJob(current.id, instanceId);
		return;
	}
	const next = nextCronTick(current.cron, new Date());
	if (!next) {
		await scheduledJobQueries.markJobFailed(
			current.id,
			instanceId,
			`Cron expression became invalid: ${current.cron}`,
			null,
		);
		return;
	}
	await scheduledJobQueries.rescheduleJob(current.id, instanceId, next);
}

async function onJobFailure(job: DBScheduledJob, err: unknown): Promise<void> {
	const message = err instanceof Error ? err.message : String(err);
	logger.error(`Scheduler job '${job.name}' failed: ${message}`, {
		source: 'system',
		context: { jobId: job.id, name: job.name, attempts: job.attempts, error: serializeError(err) },
	});

	if (job.attempts >= job.maxAttempts || isPermanentFailure(err)) {
		const cron = (await scheduledJobQueries.getJobById(job.id))?.cron ?? job.cron;
		if (cron) {
			const next = nextCronTick(cron, new Date());
			if (next) {
				await scheduledJobQueries.rescheduleJob(job.id, instanceId, next);
				return;
			}
		}
		await scheduledJobQueries.markJobFailed(job.id, instanceId, message, null);
		return;
	}

	const backoff = RETRY_BACKOFF_MS[Math.min(job.attempts - 1, RETRY_BACKOFF_MS.length - 1)];
	const nextRunAt = new Date(Date.now() + backoff);
	await scheduledJobQueries.markJobFailed(job.id, instanceId, message, nextRunAt);
}

export function nextCronTick(cron: string, after: Date): Date | null {
	try {
		const interval = CronExpressionParser.parse(cron, { currentDate: after });
		return interval.next().toDate();
	} catch {
		return null;
	}
}

/** A rejected key, model or region, exhausted credits or a blocked URL fails the same way on every retry. */
function isPermanentFailure(err: unknown): boolean {
	if (err instanceof Error && err.cause !== undefined && isPermanentFailure(err.cause)) {
		return true;
	}
	const providerError = RetryError.isInstance(err) ? err.lastError : err;
	if (APICallError.isInstance(providerError)) {
		return !providerError.isRetryable;
	}
	return (
		providerError instanceof ManagedCreditsExhaustedError ||
		providerError instanceof BudgetExceededError ||
		providerError instanceof UnsafeUrlError
	);
}
