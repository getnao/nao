import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, max, or, type SQL, sql } from 'drizzle-orm';

import s, { DBTestRun, DBTestRunResult, NewTestRun, NewTestRunResult } from '../db/abstractSchema';
import { db, type DBTransaction } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';
import type { TestModel } from '../types/test-run';

const ACTIVE_STATUSES: DBTestRun['status'][] = ['queued', 'running'];

type TestRunWithAuthor = DBTestRun & { triggeredByName: string | null };
/**
 * The run as one process claimed it. Queuing a run again bumps its `resumeCount`, so the writes of a process that lost
 * the run match no row once another process claimed it.
 */
type RunClaim = Pick<DBTestRun, 'id' | 'resumeCount'>;
const DEFAULT_RUN_LIST_LIMIT = 50;

export async function createRun(input: NewTestRun): Promise<DBTestRun> {
	const [run] = await db
		.insert(s.testRun)
		.values({ ...input, status: 'queued', heartbeatAt: new Date() })
		.returning()
		.execute();
	return run;
}

/**
 * Starts the oldest queued run of the project when its threads fit next to those of the running runs, or when nothing
 * runs. Without `maxConcurrentThreads`, runs go one at a time. Returns null when the run must wait or none is queued.
 */
export async function claimNextQueuedRun(
	projectId: string,
	maxConcurrentThreads: number | null,
): Promise<DBTestRun | null> {
	const oldestQueuedRunId = db
		.select({ id: s.testRun.id })
		.from(s.testRun)
		.where(and(eq(s.testRun.projectId, projectId), eq(s.testRun.status, 'queued')))
		.orderBy(asc(s.testRun.createdAt), asc(s.testRun.id))
		.limit(1);
	const runningThreads = db
		.select({ total: sql`coalesce(sum(${s.testRun.threads}), 0)` })
		.from(s.testRun)
		.where(and(eq(s.testRun.projectId, projectId), eq(s.testRun.status, 'running')));
	const [run] = await db
		.update(s.testRun)
		.set({ status: 'running', startedAt: new Date(), heartbeatAt: new Date() })
		.where(
			and(
				eq(s.testRun.id, sql`(${oldestQueuedRunId})`),
				eq(s.testRun.status, 'queued'),
				sql`((${runningThreads}) = 0 or (${runningThreads}) + ${s.testRun.threads} <= ${maxConcurrentThreads ?? 0})`,
			),
		)
		.returning()
		.execute();
	return run ?? null;
}

export async function listProjectIdsWithQueuedRuns(): Promise<string[]> {
	const rows = await db
		.selectDistinct({ projectId: s.testRun.projectId })
		.from(s.testRun)
		.where(eq(s.testRun.status, 'queued'))
		.execute();
	return rows.map((row) => row.projectId);
}

/** The attempts a run already recorded, which a resumed run skips. */
export async function listRecordedAttempts(runId: string) {
	return db
		.select({
			testPath: s.testRunResult.testPath,
			llmProvider: s.testRunResult.llmProvider,
			llmModelId: s.testRunResult.llmModelId,
			llmConfigId: s.testRunResult.llmConfigId,
			reasoningEffort: s.testRunResult.reasoningEffort,
			contextVariant: s.testRunResult.contextVariant,
			attempt: s.testRunResult.attempt,
		})
		.from(s.testRunResult)
		.where(eq(s.testRunResult.runId, runId))
		.execute();
}

export async function getRun(projectId: string, runId: string): Promise<DBTestRun | null> {
	const [run] = await db
		.select()
		.from(s.testRun)
		.where(and(eq(s.testRun.id, runId), eq(s.testRun.projectId, projectId)))
		.limit(1)
		.execute();
	return run ?? null;
}

export async function getRunStatus(runId: string): Promise<DBTestRun['status'] | null> {
	const [run] = await db
		.select({ status: s.testRun.status })
		.from(s.testRun)
		.where(eq(s.testRun.id, runId))
		.limit(1)
		.execute();
	return run?.status ?? null;
}

/** The latest runs of the project, and every active run however old so the queue shows in full, newest first. */
export async function listRuns(projectId: string, limit = DEFAULT_RUN_LIST_LIMIT): Promise<TestRunWithAuthor[]> {
	const [latestRuns, activeRuns] = await Promise.all([
		selectRunsWithAuthor(eq(s.testRun.projectId, projectId), limit),
		selectRunsWithAuthor(and(eq(s.testRun.projectId, projectId), inArray(s.testRun.status, ACTIVE_STATUSES))),
	]);
	const latestRunIds = new Set(latestRuns.map((run) => run.id));
	return [...activeRuns.filter((run) => !latestRunIds.has(run.id)), ...latestRuns].sort(
		(left, right) => right.createdAt.getTime() - left.createdAt.getTime(),
	);
}

/**
 * Attempt counts of each test in the latest completed run that included it, one row per test, run, file hash
 * and model. Active, failed and cancelled runs are left out because their results are partial, and
 * draft runs because they ran content that is not in the context.
 */
export async function listLatestCompletedOutcomes(projectId: string, testPaths: string[]) {
	if (testPaths.length === 0) {
		return [];
	}
	const completedResults = and(
		eq(s.testRun.projectId, projectId),
		eq(s.testRun.status, 'completed'),
		eq(s.testRun.trigger, 'manual'),
		inArray(s.testRunResult.testPath, testPaths),
	);
	const latestRunByTest = db.$with('latest_run_by_test').as(
		db
			.select({
				testPath: s.testRunResult.testPath,
				runCreatedAt: max(s.testRun.createdAt).as('latest_run_created_at'),
			})
			.from(s.testRunResult)
			.innerJoin(s.testRun, eq(s.testRun.id, s.testRunResult.runId))
			.where(completedResults)
			.groupBy(s.testRunResult.testPath),
	);
	return db
		.with(latestRunByTest)
		.select({
			testPath: s.testRunResult.testPath,
			runId: s.testRun.id,
			runCreatedAt: s.testRun.createdAt,
			runModels: s.testRun.models,
			testHash: s.testRunResult.testHash,
			llmProvider: s.testRunResult.llmProvider,
			llmModelId: s.testRunResult.llmModelId,
			llmConfigId: s.testRunResult.llmConfigId,
			reasoningEffort: s.testRunResult.reasoningEffort,
			totalAttempts: sql<number>`count(*)`.mapWith(Number),
			passedAttempts: sql<number>`sum(case when ${s.testRunResult.passed} then 1 else 0 end)`.mapWith(Number),
		})
		.from(s.testRunResult)
		.innerJoin(s.testRun, eq(s.testRun.id, s.testRunResult.runId))
		.innerJoin(
			latestRunByTest,
			and(
				eq(latestRunByTest.testPath, s.testRunResult.testPath),
				eq(latestRunByTest.runCreatedAt, s.testRun.createdAt),
			),
		)
		.where(completedResults)
		.groupBy(
			s.testRunResult.testPath,
			s.testRun.id,
			s.testRun.createdAt,
			s.testRun.models,
			s.testRunResult.testHash,
			s.testRunResult.llmProvider,
			s.testRunResult.llmModelId,
			s.testRunResult.llmConfigId,
			s.testRunResult.reasoningEffort,
		)
		.orderBy(asc(s.testRunResult.llmModelId))
		.execute();
}

export async function listTestAttemptTotals(runIds: string[]) {
	if (runIds.length === 0) {
		return [];
	}
	return db
		.select({
			runId: s.testRunResult.runId,
			testPath: s.testRunResult.testPath,
			contextVariant: s.testRunResult.contextVariant,
			provider: s.testRunResult.llmProvider,
			modelId: s.testRunResult.llmModelId,
			llmConfigId: s.testRunResult.llmConfigId,
			reasoningEffort: s.testRunResult.reasoningEffort,
			totalAttempts: sql<number>`count(*)`.mapWith(Number),
			passedAttempts: sql<number>`sum(case when ${s.testRunResult.passed} then 1 else 0 end)`.mapWith(Number),
		})
		.from(s.testRunResult)
		.where(inArray(s.testRunResult.runId, runIds))
		.groupBy(
			s.testRunResult.runId,
			s.testRunResult.testPath,
			s.testRunResult.contextVariant,
			s.testRunResult.llmProvider,
			s.testRunResult.llmModelId,
			s.testRunResult.llmConfigId,
			s.testRunResult.reasoningEffort,
		)
		.execute();
}

export async function listRecentModelStats(projectId: string, since: Date) {
	return db
		.select({
			provider: s.testRunResult.llmProvider,
			modelId: s.testRunResult.llmModelId,
			llmConfigId: s.testRunResult.llmConfigId,
			attempts: sql<number>`count(*)`.mapWith(Number),
			averageCost: sql<number | null>`avg(${s.testRunResult.totalCost})`.mapWith(Number),
			averageDurationMs: sql<number | null>`avg(${s.testRunResult.durationMs})`.mapWith(Number),
		})
		.from(s.testRunResult)
		.innerJoin(s.testRun, eq(s.testRun.id, s.testRunResult.runId))
		.where(and(eq(s.testRun.projectId, projectId), gte(s.testRunResult.createdAt, since)))
		.groupBy(s.testRunResult.llmProvider, s.testRunResult.llmModelId, s.testRunResult.llmConfigId)
		.execute();
}

/** The results of a run without their stored details, which only the view of a single attempt shows. */
export async function listResultOutcomes(runId: string) {
	return db
		.select({
			id: s.testRunResult.id,
			testPath: s.testRunResult.testPath,
			testName: s.testRunResult.testName,
			tags: s.testRunResult.tags,
			llmProvider: s.testRunResult.llmProvider,
			llmModelId: s.testRunResult.llmModelId,
			llmConfigId: s.testRunResult.llmConfigId,
			reasoningEffort: s.testRunResult.reasoningEffort,
			contextVariant: s.testRunResult.contextVariant,
			passed: s.testRunResult.passed,
			message: s.testRunResult.message,
			errorMessage: s.testRunResult.errorMessage,
			totalTokens: s.testRunResult.totalTokens,
			totalCost: s.testRunResult.totalCost,
			durationMs: s.testRunResult.durationMs,
			toolCallCount: s.testRunResult.toolCallCount,
		})
		.from(s.testRunResult)
		.where(eq(s.testRunResult.runId, runId))
		.orderBy(
			asc(s.testRunResult.testPath),
			asc(s.testRunResult.llmModelId),
			asc(s.testRunResult.attempt),
			desc(s.testRunResult.contextVariant),
		)
		.execute();
}

/** The project's latest runs that selected a test, newest first, including those that recorded no result of it yet. */
export async function listRunsOfTest(projectId: string, testPath: string, limit: number): Promise<TestRunWithAuthor[]> {
	return selectRunsWithAuthor(and(eq(s.testRun.projectId, projectId), selectionIncludes(testPath)), limit);
}

export async function findRunOfTest(
	projectId: string,
	testPath: string,
	runId: string,
): Promise<TestRunWithAuthor | undefined> {
	const [run] = await selectRunsWithAuthor(
		and(eq(s.testRun.projectId, projectId), eq(s.testRun.id, runId), selectionIncludes(testPath)),
		1,
	);
	return run;
}

/**
 * The production attempts of some models on some tests, in the latest completed runs of the test suite created before
 * a date, newest run first.
 */
export async function listEarlierModelAttempts(input: {
	projectId: string;
	createdBefore: Date;
	testPaths: string[];
	models: TestModel[];
	scannedRuns: number;
}) {
	if (input.testPaths.length === 0 || input.models.length === 0) {
		return [];
	}
	const earlierRuns = db
		.select({ id: s.testRun.id })
		.from(s.testRun)
		.where(
			and(
				eq(s.testRun.projectId, input.projectId),
				eq(s.testRun.status, 'completed'),
				eq(s.testRun.trigger, 'manual'),
				lt(s.testRun.createdAt, input.createdBefore),
			),
		)
		.orderBy(desc(s.testRun.createdAt))
		.limit(input.scannedRuns);
	return db
		.select({
			runId: s.testRunResult.runId,
			runCreatedAt: s.testRun.createdAt,
			testPath: s.testRunResult.testPath,
			llmProvider: s.testRunResult.llmProvider,
			llmModelId: s.testRunResult.llmModelId,
			llmConfigId: s.testRunResult.llmConfigId,
			reasoningEffort: s.testRunResult.reasoningEffort,
			contextVariant: s.testRunResult.contextVariant,
			passed: s.testRunResult.passed,
			totalCost: s.testRunResult.totalCost,
			totalTokens: s.testRunResult.totalTokens,
			durationMs: s.testRunResult.durationMs,
			toolCallCount: s.testRunResult.toolCallCount,
		})
		.from(s.testRunResult)
		.innerJoin(s.testRun, eq(s.testRun.id, s.testRunResult.runId))
		.where(
			and(
				inArray(s.testRunResult.runId, earlierRuns),
				eq(s.testRunResult.contextVariant, 'production'),
				inArray(s.testRunResult.testPath, input.testPaths),
				or(
					...input.models.map((model) =>
						and(
							eq(s.testRunResult.llmProvider, model.provider),
							eq(s.testRunResult.llmModelId, model.modelId),
							model.llmConfigId
								? eq(s.testRunResult.llmConfigId, model.llmConfigId)
								: isNull(s.testRunResult.llmConfigId),
							model.reasoningEffort
								? eq(s.testRunResult.reasoningEffort, model.reasoningEffort)
								: isNull(s.testRunResult.reasoningEffort),
						),
					),
				),
			),
		)
		.orderBy(desc(s.testRun.createdAt))
		.execute();
}

export async function listResultsOfTest(runIds: string[], testPath: string): Promise<DBTestRunResult[]> {
	if (runIds.length === 0) {
		return [];
	}
	return db
		.select()
		.from(s.testRunResult)
		.where(and(inArray(s.testRunResult.runId, runIds), eq(s.testRunResult.testPath, testPath)))
		.orderBy(asc(s.testRunResult.llmModelId), asc(s.testRunResult.attempt), desc(s.testRunResult.contextVariant))
		.execute();
}

/**
 * Folds an attempt result into the run totals and stores it, unless the run stopped running meanwhile.
 *
 * The SQLite body is synchronous because Bun commits before an async body's awaited writes run, which would let the
 * totals count a result whose insert failed.
 */
export async function recordResultWhileRunning(result: NewTestRunResult, claim: RunClaim): Promise<boolean> {
	if (dbConfig.dialect === Dialect.Sqlite) {
		return db.transaction((t) => {
			const updated = foldResultIntoRun(t, result, claim).all();
			if (updated.length === 0) {
				return false;
			}
			t.insert(s.testRunResult).values(result).run();
			return true;
		});
	}
	return db.transaction(async (t) => {
		const updated = await foldResultIntoRun(t, result, claim).execute();
		if (updated.length === 0) {
			return false;
		}
		await t.insert(s.testRunResult).values(result).execute();
		return true;
	});
}

export async function completeRun(claim: RunClaim): Promise<void> {
	await db
		.update(s.testRun)
		.set({ status: 'completed', completedAt: new Date() })
		.where(isClaimedRun(claim))
		.execute();
}

export async function failRun(claim: RunClaim, errorMessage: string): Promise<void> {
	await db
		.update(s.testRun)
		.set({ status: 'failed', completedAt: new Date(), errorMessage })
		.where(isClaimedRun(claim))
		.execute();
}

/** Cancels the run while it has one of `statuses`, any active one by default. */
export async function cancelRun(runId: string, statuses = ACTIVE_STATUSES): Promise<boolean> {
	const rows = await db
		.update(s.testRun)
		.set({ status: 'cancelled', completedAt: new Date() })
		.where(and(eq(s.testRun.id, runId), inArray(s.testRun.status, statuses)))
		.returning({ id: s.testRun.id })
		.execute();
	return rows.length > 0;
}

/** Returns whether this process still runs the run, as another replica may have cancelled or queued it again. */
export async function recordHeartbeat(claim: RunClaim): Promise<boolean> {
	const rows = await db
		.update(s.testRun)
		.set({ heartbeatAt: new Date() })
		.where(isClaimedRun(claim))
		.returning({ id: s.testRun.id })
		.execute();
	return rows.length > 0;
}

/**
 * Queues again the running runs whose process stopped refreshing their heartbeat, such as runs left behind by a
 * restart, so that another process resumes them. Runs resumed `maxResumes` times already, or stored before runs kept
 * their plan, fail instead.
 */
export async function recoverStaleRuns(input: {
	staleAfterMs: number;
	maxResumes: number;
	errorMessage: string;
}): Promise<void> {
	const isStale = and(
		eq(s.testRun.status, 'running'),
		lte(s.testRun.heartbeatAt, new Date(Date.now() - input.staleAfterMs)),
	);
	await db
		.update(s.testRun)
		.set({ status: 'queued', resumeCount: sql`${s.testRun.resumeCount} + 1`, heartbeatAt: new Date() })
		.where(and(isStale, lt(s.testRun.resumeCount, input.maxResumes), isNotNull(s.testRun.plan)))
		.execute();
	await db
		.update(s.testRun)
		.set({ status: 'failed', completedAt: new Date(), errorMessage: input.errorMessage })
		.where(isStale)
		.execute();
}

function isClaimedRun(claim: RunClaim): SQL | undefined {
	return and(
		eq(s.testRun.id, claim.id),
		eq(s.testRun.status, 'running'),
		eq(s.testRun.resumeCount, claim.resumeCount),
	);
}

function foldResultIntoRun(t: DBTransaction, result: NewTestRunResult, claim: RunClaim) {
	return t
		.update(s.testRun)
		.set({
			completedAttempts: sql`${s.testRun.completedAttempts} + 1`,
			passedAttempts: sql`${s.testRun.passedAttempts} + ${result.passed ? 1 : 0}`,
			totalTokens: sql`${s.testRun.totalTokens} + ${result.totalTokens ?? 0}`,
			totalCost: sql`coalesce(${s.testRun.totalCost}, 0) + ${result.totalCost ?? 0}`,
		})
		.where(isClaimedRun(claim))
		.returning({ id: s.testRun.id });
}

function selectionIncludes(testPath: string): SQL {
	return dbConfig.dialect === Dialect.Postgres
		? sql`${s.testRun.selection} @> jsonb_build_array(${testPath}::text)`
		: sql`exists (select 1 from json_each(${s.testRun.selection}) where json_each.value = ${testPath})`;
}

/** All the matching runs without `limit`. */
async function selectRunsWithAuthor(where: SQL | undefined, limit?: number): Promise<TestRunWithAuthor[]> {
	const query = db
		.select({ run: s.testRun, triggeredByName: s.user.name })
		.from(s.testRun)
		.leftJoin(s.user, eq(s.user.id, s.testRun.triggeredByUserId))
		.where(where)
		.orderBy(desc(s.testRun.createdAt))
		.$dynamic();
	const rows = await (limit === undefined ? query : query.limit(limit)).execute();
	return rows.map(({ run, triggeredByName }) => ({ ...run, triggeredByName }));
}
