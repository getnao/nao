import '../../src/env';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	cancelRun,
	claimNextQueuedRun,
	createRun,
	findRunOfTest,
	getRunStatus,
	listRecordedAttempts,
	listResultOutcomes,
	listRuns,
	listRunsOfTest,
	listTestAttemptTotals,
	recordHeartbeat,
	recordResultWhileRunning,
	recoverStaleRuns,
} from '../../src/queries/test-run.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const PROJECT_ID = 'test-run-project';
const STALE_AFTER_MS = 2 * 60_000;
const RUN_INPUT = {
	projectId: PROJECT_ID,
	models: [{ provider: 'openai' as const, modelId: 'gpt-4.1' }],
	totalAttempts: 1,
};
const STALE_INPUT = { staleAfterMs: STALE_AFTER_MS, maxResumes: 1, errorMessage: 'interrupted' };
const PLAN = { tests: [], verificationModel: null, tolerances: {}, variants: ['production'], draftFolder: null };

describe('test run queries', () => {
	beforeAll(async () => {
		await db.insert(s.project).values({ id: PROJECT_ID, name: 'Tests', type: 'local', path: '/tmp/tests' });
	});

	beforeEach(async () => {
		await db.delete(s.testRun).execute();
	});

	afterAll(() => {
		db.$client.close();
	});

	it.each([
		{ maxConcurrentThreads: null, threads: [1, 1], started: [true, false] },
		{ maxConcurrentThreads: 6, threads: [4, 2, 1], started: [true, true, false] },
		{ maxConcurrentThreads: 6, threads: [4, 3, 1], started: [true, false, false] },
		{ maxConcurrentThreads: 2, threads: [4, 1], started: [true, false] },
	])(
		'starts queued runs oldest first while their threads fit in $maxConcurrentThreads',
		async ({ maxConcurrentThreads, threads, started }) => {
			const runs = [];
			for (const [index, runThreads] of threads.entries()) {
				const run = await createRun({
					...RUN_INPUT,
					threads: runThreads,
					createdAt: new Date(Date.now() + index),
				});
				runs.push(run);
			}

			while (await claimNextQueuedRun(PROJECT_ID, maxConcurrentThreads)) {
				/* Claims until the next run has to wait. */
			}

			const statuses = await Promise.all(runs.map((run) => getRunStatus(run.id)));
			expect(statuses).toEqual(started.map((isStarted) => (isStarted ? 'running' : 'queued')));
		},
	);

	it('records results only while the run is running', async () => {
		const run = await createRunningRun();

		await expect(recordResultWhileRunning(attemptResult(run.id, 1), run)).resolves.toBe(true);
		await cancelRun(run.id);
		await expect(recordResultWhileRunning(attemptResult(run.id, 2), run)).resolves.toBe(false);

		const [stored] = await db.select().from(s.testRun).where(eq(s.testRun.id, run.id)).execute();
		expect(stored).toMatchObject({ completedAttempts: 1, passedAttempts: 1, totalTokens: 10 });
		expect(await listRecordedAttempts(run.id)).toEqual([expect.objectContaining({ attempt: 1 })]);
	});

	it('queues again the running runs whose process stopped refreshing their heartbeat, then fails them', async () => {
		const longAgo = new Date(Date.now() - STALE_AFTER_MS - 60_000);
		const live = await createRunningRun();
		const queued = await createRun({ ...RUN_INPUT, plan: PLAN, createdAt: new Date(Date.now() + 60_000) });
		const withoutPlan = await createRun(RUN_INPUT);
		await db.update(s.testRun).set({ status: 'running' }).where(eq(s.testRun.id, withoutPlan.id)).execute();
		await db.update(s.testRun).set({ heartbeatAt: longAgo }).execute();

		await expect(recordHeartbeat(live)).resolves.toBe(true);
		await recoverStaleRuns(STALE_INPUT);

		await expect(getRunStatus(queued.id)).resolves.toBe('queued');
		await expect(getRunStatus(live.id)).resolves.toBe('running');
		await expect(getRunStatus(withoutPlan.id)).resolves.toBe('failed');

		await db.update(s.testRun).set({ heartbeatAt: longAgo }).where(eq(s.testRun.id, live.id)).execute();
		await recoverStaleRuns(STALE_INPUT);
		await expect(getRunStatus(live.id)).resolves.toBe('queued');
		await expect(claimNextQueuedRun(PROJECT_ID, null)).resolves.toMatchObject({ id: live.id, resumeCount: 1 });
		await expect(recordHeartbeat(live)).resolves.toBe(false);
		await expect(recordResultWhileRunning(attemptResult(live.id, 1), live)).resolves.toBe(false);
		await expect(recordHeartbeat({ id: live.id, resumeCount: 1 })).resolves.toBe(true);

		await db
			.update(s.testRun)
			.set({ status: 'running', heartbeatAt: longAgo })
			.where(eq(s.testRun.id, live.id))
			.execute();
		await recoverStaleRuns(STALE_INPUT);
		await expect(getRunStatus(live.id)).resolves.toBe('failed');
	});

	it('lists the latest runs with every active run, however old', async () => {
		const oldQueued = await createRun({ ...RUN_INPUT, createdAt: new Date(Date.now() - 60_000) });
		const oldCancelled = await createRun({ ...RUN_INPUT, createdAt: new Date(Date.now() - 60_000) });
		await cancelRun(oldCancelled.id);
		const latest = await createRun(RUN_INPUT);
		await cancelRun(latest.id);

		const runs = await listRuns(PROJECT_ID, 1);

		expect(runs.map((run) => run.id)).toEqual([latest.id, oldQueued.id]);
	});

	it('lists the runs that selected a test, newest first, even before they recorded a result of it', async () => {
		const older = await createRun({ ...RUN_INPUT, selection: ['revenue.yml', 'orders.yml'] });
		await cancelRun(older.id);
		const other = await createRun({ ...RUN_INPUT, selection: ['orders.yml'] });
		await cancelRun(other.id);
		const newer = await createRun({ ...RUN_INPUT, selection: ['revenue.yml'] });
		await db
			.update(s.testRun)
			.set({ createdAt: new Date(Date.now() - 60_000) })
			.where(eq(s.testRun.id, older.id))
			.execute();

		const runs = await listRunsOfTest(PROJECT_ID, 'revenue.yml', 10);

		expect(runs.map((run) => run.id)).toEqual([newer.id, older.id]);
		expect(await listRunsOfTest(PROJECT_ID, 'revenue.yml', 1)).toHaveLength(1);
	});

	it('finds a run of a test by its id, only when the run selected that test', async () => {
		const run = await createRun({ ...RUN_INPUT, selection: ['revenue.yml', 'orders.yml'] });

		expect((await findRunOfTest(PROJECT_ID, 'revenue.yml', run.id))?.id).toBe(run.id);
		expect(await findRunOfTest(PROJECT_ID, 'churn.yml', run.id)).toBeUndefined();
		expect(await findRunOfTest('another-project', 'revenue.yml', run.id)).toBeUndefined();
	});

	it('totals the attempts of each test of a comparison run per context variant', async () => {
		const run = await createRunningRun({ trigger: 'comparison', totalAttempts: 3 });
		await recordResultWhileRunning(attemptResult(run.id, 1), run);
		await recordResultWhileRunning({ ...attemptResult(run.id, 1), contextVariant: 'draft' }, run);
		await recordResultWhileRunning({ ...attemptResult(run.id, 2), contextVariant: 'draft', passed: false }, run);

		const totals = await listTestAttemptTotals([run.id]);

		expect(totals).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					runId: run.id,
					contextVariant: 'production',
					passedAttempts: 1,
					totalAttempts: 1,
				}),
				expect.objectContaining({
					runId: run.id,
					contextVariant: 'draft',
					passedAttempts: 1,
					totalAttempts: 2,
				}),
			]),
		);
		expect((await listResultOutcomes(run.id)).map((result) => result.contextVariant)).toEqual([
			'production',
			'draft',
			'draft',
		]);
	});
});

async function createRunningRun(overrides: Partial<typeof RUN_INPUT> & { trigger?: 'comparison' } = {}) {
	await createRun({ ...RUN_INPUT, ...overrides, plan: PLAN });
	const run = await claimNextQueuedRun(PROJECT_ID, null);
	if (!run) {
		throw new Error('The run did not start.');
	}
	return run;
}

function attemptResult(runId: string, attempt: number) {
	return {
		runId,
		testPath: 'revenue.yml',
		testName: 'revenue',
		testHash: 'hash',
		llmProvider: 'openai',
		llmModelId: 'gpt-4.1',
		attempt,
		passed: true,
		message: 'match',
		totalTokens: 10,
	};
}
