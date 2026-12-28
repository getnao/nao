import '../../src/env';

import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	getLatestOutcomesByTest,
	getPreviousModelSummaries,
	getTestHistory,
	listRunsWithTestTotals,
} from '../../src/services/test-history.service';
import type { ActiveEffort } from '../../src/types/llm';
import {
	DEFAULT_TEST_COMPARISON_TOLERANCES,
	type TestContextVariant,
	type TestDefinition,
	type TestRunStatus,
	type TestRunTrigger,
} from '../../src/types/test-run';

const GPT_4_1_OUTCOME = { provider: 'openai', modelId: 'gpt-4.1', reasoningEffort: null, runIndex: 0, colorIndex: 0 };

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const PROJECT_ID = 'history-project';
const LATEST_RUN_AT = new Date('2026-10-26T10:00:00Z');
const PREVIOUS_RUN_AT = new Date('2026-10-25T10:00:00Z');
const ACTIVE_RUN_AT = new Date('2026-10-27T10:00:00Z');

beforeAll(async () => {
	await db.insert(s.project).values({ id: PROJECT_ID, name: 'History', type: 'local', path: '/tmp/history' });
});

beforeEach(async () => {
	await db.delete(s.testRun).execute();
});

afterAll(() => {
	db.$client.close();
});

describe('getLatestOutcomesByTest', () => {
	it('counts the attempts of the latest completed run that included each test', async () => {
		await insertRun('run-1', PREVIOUS_RUN_AT, 'completed', [
			['revenue.yml', 'hash-revenue', true],
			['orders.yml', 'hash-orders', true],
		]);
		await insertRun('run-2', LATEST_RUN_AT, 'completed', [
			['revenue.yml', 'hash-revenue', true],
			['revenue.yml', 'hash-revenue', false],
		]);
		await insertRun('run-3', ACTIVE_RUN_AT, 'running', [['revenue.yml', 'hash-revenue', true]]);

		const outcomes = await getLatestOutcomesByTest(PROJECT_ID, [
			testDefinition('revenue.yml', 'hash-revenue'),
			testDefinition('orders.yml', 'hash-orders'),
		]);

		expect(outcomes).toEqual({
			'revenue.yml': {
				runId: 'run-2',
				runCreatedAt: LATEST_RUN_AT,
				passedAttempts: 1,
				totalAttempts: 2,
				models: [{ ...GPT_4_1_OUTCOME, passedAttempts: 1, totalAttempts: 2 }],
				isOutdated: false,
			},
			'orders.yml': {
				runId: 'run-1',
				runCreatedAt: PREVIOUS_RUN_AT,
				passedAttempts: 1,
				totalAttempts: 1,
				models: [{ ...GPT_4_1_OUTCOME, passedAttempts: 1, totalAttempts: 1 }],
				isOutdated: false,
			},
		});
	});

	it('ignores draft runs, which ran content that is not in the context', async () => {
		await insertRun('run-1', PREVIOUS_RUN_AT, 'completed', [['revenue.yml', 'hash-revenue', true]]);
		await insertRun('run-2', LATEST_RUN_AT, 'completed', [['revenue.yml', 'draft-hash', false]], 'draft');

		const outcomes = await getLatestOutcomesByTest(PROJECT_ID, [testDefinition('revenue.yml', 'hash-revenue')]);

		expect(outcomes['revenue.yml']).toMatchObject({ runId: 'run-1', passedAttempts: 1, isOutdated: false });
	});

	it('flags outcomes of tests edited since, and ignores tests that no longer exist', async () => {
		await insertRun('run-1', LATEST_RUN_AT, 'completed', [
			['revenue.yml', 'old-hash', true],
			['deleted.yml', 'hash-deleted', true],
		]);

		const outcomes = await getLatestOutcomesByTest(PROJECT_ID, [testDefinition('revenue.yml', 'new-hash')]);

		expect(Object.keys(outcomes)).toEqual(['revenue.yml']);
		expect(outcomes['revenue.yml'].isOutdated).toBe(true);
	});
});

describe('getLatestOutcomesByTest with several models', () => {
	it("splits the outcome of the latest run by model, in the order of the run's models", async () => {
		await insertModelRun('run-1', LATEST_RUN_AT, [
			['revenue.yml', 'claude-sonnet-4-5', true],
			['revenue.yml', 'claude-haiku-4-5', false],
			['revenue.yml', 'claude-sonnet-4-5', true],
		]);

		const outcomes = await getLatestOutcomesByTest(PROJECT_ID, [testDefinition('revenue.yml', 'hash')]);

		expect(outcomes['revenue.yml']).toMatchObject({
			passedAttempts: 2,
			totalAttempts: 3,
			models: [
				{
					provider: 'anthropic',
					modelId: 'claude-sonnet-4-5',
					runIndex: 0,
					passedAttempts: 2,
					totalAttempts: 2,
				},
				{
					provider: 'anthropic',
					modelId: 'claude-haiku-4-5',
					runIndex: 1,
					passedAttempts: 0,
					totalAttempts: 1,
				},
			],
		});
	});
});

describe('getLatestOutcomesByTest with several reasoning efforts', () => {
	it('splits the outcome by effort, where the efforts of a model share its color', async () => {
		await insertModelRun('run-1', LATEST_RUN_AT, [
			['revenue.yml', 'claude-opus-4-7', false, 'low'],
			['revenue.yml', 'claude-opus-4-7', true, 'high'],
			['revenue.yml', 'claude-haiku-4-5', true],
		]);

		const outcomes = await getLatestOutcomesByTest(PROJECT_ID, [testDefinition('revenue.yml', 'hash')]);

		expect(outcomes['revenue.yml'].models).toMatchObject([
			{ modelId: 'claude-opus-4-7', reasoningEffort: 'low', runIndex: 0, colorIndex: 0, passedAttempts: 0 },
			{ modelId: 'claude-opus-4-7', reasoningEffort: 'high', runIndex: 1, colorIndex: 0, passedAttempts: 1 },
			{ modelId: 'claude-haiku-4-5', reasoningEffort: null, runIndex: 2, colorIndex: 1, passedAttempts: 1 },
		]);
	});
});

describe('listRunsWithTestTotals', () => {
	it('counts the tests that passed in each run, overall and for each model', async () => {
		await insertRun('run-1', PREVIOUS_RUN_AT, 'completed', [['revenue.yml', 'hash', true]]);
		await insertModelRun('run-2', LATEST_RUN_AT, [
			['revenue.yml', 'claude-haiku-4-5', false],
			['revenue.yml', 'claude-sonnet-4-5', true],
			['orders.yml', 'claude-haiku-4-5', true],
			['orders.yml', 'claude-sonnet-4-5', true],
		]);

		const [latest, previous] = await listRunsWithTestTotals(PROJECT_ID);

		expect(latest.testTotals).toEqual([
			expect.objectContaining({
				contextVariant: 'production',
				testCount: 2,
				passedTests: 1,
				passedAttempts: 3,
				totalAttempts: 4,
				models: [
					expect.objectContaining({
						modelId: 'claude-haiku-4-5',
						testCount: 2,
						passedTests: 1,
						flakyTests: 0,
					}),
					expect.objectContaining({
						modelId: 'claude-sonnet-4-5',
						testCount: 2,
						passedTests: 2,
						flakyTests: 0,
					}),
				],
			}),
		]);
		expect(previous.testTotals).toEqual([
			expect.objectContaining({ contextVariant: 'production', testCount: 1, passedTests: 1 }),
		]);
	});
});

describe('getPreviousModelSummaries', () => {
	it('sums up each model in its previous run over the tests of the current run', async () => {
		await insertModelRun('run-1', PREVIOUS_RUN_AT, [
			['revenue.yml', 'claude-haiku-4-5', false],
			['orders.yml', 'claude-haiku-4-5', true],
			['churn.yml', 'claude-haiku-4-5', true],
		]);
		const current = await insertModelRun('run-2', LATEST_RUN_AT, [
			['revenue.yml', 'claude-haiku-4-5', true],
			['orders.yml', 'claude-haiku-4-5', true],
		]);

		const previous = await getPreviousModelSummaries(current.run, current.results);

		expect(previous).toEqual([
			{
				runId: 'run-1',
				runCreatedAt: PREVIOUS_RUN_AT,
				summary: expect.objectContaining({ modelId: 'claude-haiku-4-5', attempts: 2, passedAttempts: 1 }),
			},
		]);
	});

	it('skips earlier runs that did not try the model on all the same tests', async () => {
		await insertModelRun('run-1', PREVIOUS_RUN_AT, [['revenue.yml', 'claude-haiku-4-5', true]]);
		await insertModelRun('run-2', new Date('2026-10-25T12:00:00Z'), [['revenue.yml', 'claude-sonnet-4-5', true]]);
		const current = await insertModelRun('run-3', LATEST_RUN_AT, [
			['revenue.yml', 'claude-haiku-4-5', true],
			['orders.yml', 'claude-haiku-4-5', true],
		]);

		expect(await getPreviousModelSummaries(current.run, current.results)).toEqual([]);
	});

	it('compares nothing for a run that is still active', async () => {
		await insertModelRun('run-1', PREVIOUS_RUN_AT, [['revenue.yml', 'claude-haiku-4-5', true]]);
		const current = await insertModelRun(
			'run-2',
			LATEST_RUN_AT,
			[['revenue.yml', 'claude-haiku-4-5', true]],
			'running',
		);

		expect(await getPreviousModelSummaries(current.run, current.results)).toEqual([]);
	});
});

describe('getTestHistory', () => {
	it('lists the runs that included the test, newest first, with only its results', async () => {
		await insertRun('run-1', PREVIOUS_RUN_AT, 'completed', [
			['revenue.yml', 'hash-revenue', true],
			['orders.yml', 'hash-orders', false],
		]);
		await insertRun('run-2', LATEST_RUN_AT, 'completed', [['orders.yml', 'hash-orders', true]]);
		await insertRun('run-3', ACTIVE_RUN_AT, 'running', [], 'draft', ['revenue.yml']);

		const history = await getTestHistory(PROJECT_ID, 'revenue.yml', DEFAULT_TEST_COMPARISON_TOLERANCES);

		expect(history.map((run) => [run.id, run.results.map((result) => result.testPath)])).toEqual([
			['run-3', []],
			['run-1', ['revenue.yml']],
		]);
		expect(history.every((run) => run.comparison === null)).toBe(true);
	});

	it('adds an older run asked for after the latest runs, with its results of the test', async () => {
		await insertRun('run-old', PREVIOUS_RUN_AT, 'completed', [
			['revenue.yml', 'hash-revenue', false],
			['orders.yml', 'hash-orders', true],
		]);
		for (let index = 0; index < 10; index++) {
			await insertRun(`run-${index}`, new Date(LATEST_RUN_AT.getTime() + index * 1000), 'completed', [
				['revenue.yml', 'hash-revenue', true],
			]);
		}

		const latest = await getTestHistory(PROJECT_ID, 'revenue.yml', DEFAULT_TEST_COMPARISON_TOLERANCES);
		const withOlderRun = await getTestHistory(
			PROJECT_ID,
			'revenue.yml',
			DEFAULT_TEST_COMPARISON_TOLERANCES,
			'run-old',
		);

		expect(latest.map((run) => run.id)).not.toContain('run-old');
		expect(withOlderRun).toHaveLength(11);
		expect(withOlderRun.at(-1)).toMatchObject({
			id: 'run-old',
			results: [{ testPath: 'revenue.yml', passed: false }],
		});
	});

	it('compares the two variants of a comparison run', async () => {
		await insertRun(
			'run-1',
			LATEST_RUN_AT,
			'completed',
			[
				['revenue.yml', 'hash-revenue', true, 'production'],
				['revenue.yml', 'hash-revenue', false, 'draft'],
			],
			'comparison',
		);

		const [run] = await getTestHistory(PROJECT_ID, 'revenue.yml', DEFAULT_TEST_COMPARISON_TOLERANCES);

		expect(run.comparison).toMatchObject({
			change: 'regressed',
			production: { passedAttempts: 1, totalAttempts: 1 },
			draft: { passedAttempts: 0, totalAttempts: 1 },
		});
	});

	it('diffs the stored rows of each result', async () => {
		await insertRun('run-1', LATEST_RUN_AT, 'completed', [['revenue.yml', 'hash-revenue', false]]);
		await db
			.update(s.testRunResult)
			.set({
				details: {
					responseText: null,
					actualData: [{ month: 'jan', total: 90 }],
					expectedData: [{ month: 'jan', total: 100 }],
					actualRowCount: 1,
					expectedRowCount: 1,
					comparison: null,
					referenceSql: null,
					verificationSql: null,
					sourceQueries: [],
				},
			})
			.execute();

		const [run] = await getTestHistory(PROJECT_ID, 'revenue.yml', DEFAULT_TEST_COMPARISON_TOLERANCES);

		expect(run.results[0].dataDiff).toMatchObject({
			columns: ['month', 'total'],
			rows: [{ expected: ['jan', 100], actual: ['jan', 90], statuses: ['match', 'differ'] }],
		});
	});

	it('diffs the rows of a run with the tolerances it ran with, not the current ones', async () => {
		await insertRun('run-1', LATEST_RUN_AT, 'completed', [['revenue.yml', 'hash-revenue', true]]);
		const tolerances = { ...DEFAULT_TEST_COMPARISON_TOLERANCES, rtol: 0.2 };
		await db
			.update(s.testRun)
			.set({
				plan: { tests: [], verificationModel: null, tolerances, variants: ['production'], draftFolder: null },
			})
			.execute();
		await db
			.update(s.testRunResult)
			.set({ details: storedRows([{ month: 'jan', total: 90.5 }]) })
			.execute();

		const [run] = await getTestHistory(PROJECT_ID, 'revenue.yml', DEFAULT_TEST_COMPARISON_TOLERANCES);

		expect(run.results[0].dataDiff).toMatchObject({ tolerances, rows: [{ statuses: ['match', 'close'] }] });
	});

	it('diffs the rows of each attempt with the changes against the same attempt on production', async () => {
		await insertRun(
			'run-1',
			LATEST_RUN_AT,
			'completed',
			[
				['revenue.yml', 'hash-revenue', true, 'production'],
				['revenue.yml', 'hash-revenue', false, 'draft'],
			],
			'comparison',
		);
		for (const [contextVariant, total] of [
			['production', 100],
			['draft', 90],
		] as const) {
			await db
				.update(s.testRunResult)
				.set({ details: storedRows([{ month: 'jan', total }]), attempt: 1 })
				.where(eq(s.testRunResult.contextVariant, contextVariant))
				.execute();
		}

		const [run] = await getTestHistory(PROJECT_ID, 'revenue.yml', DEFAULT_TEST_COMPARISON_TOLERANCES);
		const production = run.results.find((result) => result.contextVariant === 'production');
		const draft = run.results.find((result) => result.contextVariant === 'draft');

		expect(production?.variantDiff).toBeNull();
		expect(draft?.variantDiff).toMatchObject({
			rows: [{ expected: ['jan', 100], actual: ['jan', 90], statuses: ['match', 'differ'] }],
		});
	});

	it('diffs each attempt with the changes against production in its own run only', async () => {
		const comparisonResults: [string, string, boolean, TestContextVariant][] = [
			['revenue.yml', 'hash-revenue', true, 'production'],
			['revenue.yml', 'hash-revenue', false, 'draft'],
		];
		await insertRun('run-1', PREVIOUS_RUN_AT, 'completed', comparisonResults, 'comparison');
		await insertRun('run-2', LATEST_RUN_AT, 'completed', comparisonResults, 'comparison');
		for (const [runId, contextVariant, total] of [
			['run-1', 'production', 100],
			['run-1', 'draft', 90],
			['run-2', 'production', 80],
			['run-2', 'draft', 80],
		] as const) {
			await db
				.update(s.testRunResult)
				.set({ details: storedRows([{ month: 'jan', total }]), attempt: 1 })
				.where(and(eq(s.testRunResult.runId, runId), eq(s.testRunResult.contextVariant, contextVariant)))
				.execute();
		}

		const history = await getTestHistory(PROJECT_ID, 'revenue.yml', DEFAULT_TEST_COMPARISON_TOLERANCES);
		const draftRows = history.map((run) => [
			run.id,
			run.results.find((result) => result.contextVariant === 'draft')?.variantDiff?.rows,
		]);

		expect(draftRows).toEqual([
			['run-2', [{ expected: ['jan', 80], actual: ['jan', 80], statuses: ['match', 'match'] }]],
			['run-1', [{ expected: ['jan', 100], actual: ['jan', 90], statuses: ['match', 'differ'] }]],
		]);
	});
});

function storedRows(actualData: Record<string, unknown>[]) {
	return {
		responseText: null,
		actualData,
		expectedData: [{ month: 'jan', total: 100 }],
		actualRowCount: actualData.length,
		expectedRowCount: 1,
		comparison: null,
		referenceSql: null,
		verificationSql: null,
		sourceQueries: [],
	};
}

async function insertRun(
	id: string,
	createdAt: Date,
	status: TestRunStatus,
	results: [testPath: string, testHash: string, passed: boolean, contextVariant?: TestContextVariant][],
	trigger: TestRunTrigger = 'manual',
	selection = [...new Set(results.map(([testPath]) => testPath))],
) {
	await db.insert(s.testRun).values({
		id,
		projectId: PROJECT_ID,
		status,
		trigger,
		createdAt,
		models: [{ provider: 'openai', modelId: 'gpt-4.1' }],
		selection,
		totalAttempts: results.length,
	});
	if (results.length === 0) {
		return;
	}
	await db.insert(s.testRunResult).values(
		results.map(([testPath, testHash, passed, contextVariant = 'production'], index) => ({
			runId: id,
			testPath,
			testName: testPath,
			testHash,
			llmProvider: 'openai',
			llmModelId: 'gpt-4.1',
			contextVariant,
			attempt: index + 1,
			passed,
			message: passed ? 'match' : 'values differ',
		})),
	);
}

/** Inserts a manual run whose attempts each name the Anthropic model that made them. */
async function insertModelRun(
	id: string,
	createdAt: Date,
	results: [testPath: string, modelId: string, passed: boolean, reasoningEffort?: ActiveEffort][],
	status: TestRunStatus = 'completed',
) {
	const modelKeys = [
		...new Set(results.map(([, modelId, , reasoningEffort]) => `${modelId}:${reasoningEffort ?? ''}`)),
	];
	const [run] = await db
		.insert(s.testRun)
		.values({
			id,
			projectId: PROJECT_ID,
			status,
			trigger: 'manual',
			createdAt,
			models: modelKeys.map((key) => {
				const [modelId, reasoningEffort] = key.split(':');
				return {
					provider: 'anthropic' as const,
					modelId,
					...(reasoningEffort && { reasoningEffort: reasoningEffort as ActiveEffort }),
				};
			}),
			selection: [...new Set(results.map(([testPath]) => testPath))],
			totalAttempts: results.length,
		})
		.returning();
	const inserted = await db
		.insert(s.testRunResult)
		.values(
			results.map(([testPath, modelId, passed, reasoningEffort], index) => ({
				runId: id,
				testPath,
				testName: testPath,
				testHash: 'hash',
				llmProvider: 'anthropic' as const,
				llmModelId: modelId,
				reasoningEffort: reasoningEffort ?? null,
				attempt: index + 1,
				passed,
				message: passed ? 'match' : 'values differ',
			})),
		)
		.returning();
	return { run, results: inserted };
}

function testDefinition(path: string, hash: string): TestDefinition {
	return {
		path,
		name: path,
		prompt: 'prompt',
		hint: null,
		sql: null,
		databaseId: null,
		assertions: [],
		dataCheckId: null,
		judges: [],
		tags: [],
		owner: null,
		hash,
	};
}
