import { isSameModel, type LlmSelectedModel } from '@nao/shared/types';
import { z } from 'zod/v4';

import type { ActiveEffort, ReasoningEffort } from './llm';

export const TEST_RUN_STATUSES = ['queued', 'running', 'completed', 'failed', 'cancelled'] as const;
export type TestRunStatus = (typeof TEST_RUN_STATUSES)[number];

/**
 * `changes` runs tests against the production context with the user's changes only, without comparing. `scheduled`
 * runs are the ones the project's test schedule starts against the production context.
 */
export const TEST_RUN_TRIGGERS = ['manual', 'draft', 'comparison', 'changes', 'scheduled'] as const;
export type TestRunTrigger = (typeof TEST_RUN_TRIGGERS)[number];

/** The context an attempt ran against: the production one, or the production one with the user's changes. */
export const TEST_CONTEXT_VARIANTS = ['production', 'draft'] as const;
export type TestContextVariant = (typeof TEST_CONTEXT_VARIANTS)[number];

export interface TestContextChange {
	/** Path relative to the context folder. */
	path: string;
	kind: 'added' | 'modified' | 'deleted';
}

export const MAX_TEST_RUN_ATTEMPTS = 10;
export const MAX_TEST_RUN_MODELS = 10;
export const MAX_TEST_RUN_THREADS = 32;
const DEFAULT_TEST_RUN_THREADS_PER_MODEL = 3;
const MAX_DEFAULT_TEST_RUN_THREADS = 12;

/** How many attempts are in flight at once when nothing sets the threads: a few per model, capped to stay polite. */
export function getDefaultTestRunThreads(modelCount: number): number {
	return Math.min(DEFAULT_TEST_RUN_THREADS_PER_MODEL * modelCount, MAX_DEFAULT_TEST_RUN_THREADS);
}

export const testComparisonTolerancesSchema = z.object({
	rtol: z.number().min(0).default(1e-5),
	atol: z.number().min(0).default(1e-8),
	decimals: z.number().int().min(0).max(100).optional(),
});
export type TestComparisonTolerances = z.infer<typeof testComparisonTolerancesSchema>;

export const DEFAULT_TEST_COMPARISON_TOLERANCES: TestComparisonTolerances = testComparisonTolerancesSchema.parse({});

export const testAssertionSchema = z
	.object({
		type: z.literal('tool_call'),
		id: z.string().trim().min(1).optional(),
		tool: z.string().trim().min(1),
		args: z
			.record(z.string(), z.unknown())
			.refine((args) => Object.keys(args).length > 0, {
				message: "'args' must not be empty; omit 'args' to match any call to the tool",
			})
			.optional(),
		min_count: z.number().int().min(1).default(1),
	})
	.strict();
export type TestAssertion = z.infer<typeof testAssertionSchema>;

const checkIdSchema = z.string().trim().min(1).optional();

export const testDataCheckSchema = z
	.object({
		type: z.literal('data'),
		id: checkIdSchema,
		sql: z.string().trim().min(1),
		database: z.string().trim().min(1).optional(),
	})
	.strict();

export const testToolCheckSchema = z
	.object({
		type: z.literal('tool'),
		id: checkIdSchema,
		tool: z.string().trim().min(1),
		args: z
			.record(z.string(), z.unknown())
			.refine((args) => Object.keys(args).length > 0, {
				message: "'args' must not be empty; omit 'args' to match any call to the tool",
			})
			.optional(),
		min_count: z.number().int().min(1).default(1),
	})
	.strict();

export const testJudgeCheckSchema = z
	.object({
		type: z.literal('judge'),
		id: checkIdSchema,
		rule: z.string().trim().min(1),
		reviews: z.string().trim().min(1).optional(),
		when: z.enum(['always', 'failed']).default('always'),
	})
	.strict()
	.refine((check) => check.when !== 'failed' || check.reviews !== undefined, {
		message: "'when: failed' requires 'reviews'",
		path: ['reviews'],
	});

export const testCheckSchema = z.discriminatedUnion('type', [
	testDataCheckSchema,
	testToolCheckSchema,
	testJudgeCheckSchema,
]);
export const testChecksSchema = z.array(testCheckSchema).superRefine((checks, context) => {
	const dataChecks = checks.filter((check) => check.type === 'data');
	if (dataChecks.length > 1) {
		context.addIssue({ code: 'custom', message: 'checks can contain at most one data check' });
	}
	const ids = checks.flatMap((check) => (check.id ? [check.id] : []));
	for (const id of new Set(ids.filter((candidate, index) => ids.indexOf(candidate) !== index))) {
		context.addIssue({ code: 'custom', message: `duplicate check id '${id}'` });
	}
	const dataIds = new Set(dataChecks.flatMap((check) => (check.id ? [check.id] : [])));
	for (const [index, check] of checks.entries()) {
		if (check.type === 'judge' && check.reviews && !dataIds.has(check.reviews)) {
			context.addIssue({
				code: 'custom',
				message: "'reviews' must name a data check id in the same file",
				path: [index, 'reviews'],
			});
		}
	}
});
export type TestDataCheck = z.infer<typeof testDataCheckSchema>;
export type TestToolCheck = z.infer<typeof testToolCheckSchema>;
export type TestJudgeCheck = z.infer<typeof testJudgeCheckSchema>;
export type TestCheck = z.infer<typeof testCheckSchema>;

export interface TestToolCall {
	toolName: string;
	args?: Record<string, unknown> | null;
}

export interface TestVerdict {
	passed: boolean;
	strictPassed?: boolean;
	message: string;
	/** Readable diff between the agent data and the expected data, when they differ. */
	comparison: string | null;
	decidedBy?: 'hard_failure' | 'strict' | 'normalized';
	checks?: TestCheckResult[];
	judgeCost?: number | null;
}

export interface TestToolCheckResult {
	type: 'tool';
	id?: string;
	passed: boolean;
	message: string;
}

export interface TestDataCheckResult {
	type: 'data';
	id?: string;
	passed: boolean;
	message: string;
	decidedBy: NonNullable<TestVerdict['decidedBy']>;
}

export interface TestJudgeCheckResult {
	type: 'judge';
	id?: string;
	reviews?: string;
	status: 'passed' | 'failed' | 'skipped' | 'not_judged';
	reason: string;
}

export type TestCheckResult = TestToolCheckResult | TestDataCheckResult | TestJudgeCheckResult;

export const MAX_TEST_JUDGE_ROWS = 50;

export interface TestRunResultDetails {
	responseText: string | null;
	/** Rows in the order the verdict compares them, cut to the first stored rows. */
	actualData: Record<string, unknown>[] | null;
	expectedData: Record<string, unknown>[] | null;
	/** Row counts before the rows were cut. */
	actualRowCount: number | null;
	expectedRowCount: number | null;
	comparison: string | null;
	referenceSql: string | null;
	verificationSql: string | null;
	/** The agent's queries the verification SQL reads from, or all of them when no verification named any. */
	sourceQueries: TestSourceQuery[];
	strictPassed?: boolean;
	checks?: TestCheckResult[];
	judgeCost?: number | null;
}

/** A query the agent ran in the chat, whose result the verification SQL selects from under its id. */
export interface TestSourceQuery {
	id: string;
	sql: string;
}

export type TestDataCell = number | string | boolean | null;
export type TestDataCellStatus = 'match' | 'close' | 'differ';

/**
 * The expected and actual rows side by side, normalized and sorted the way the verdict compares them, with floats
 * shown before they are rounded.
 */
export interface TestDataDiff {
	/** Expected columns, in the order of the reference query. */
	columns: string[];
	/** Expected columns the answer does not have. */
	missingColumns: string[];
	/** Answer columns the test does not expect, which do not fail it. */
	extraColumns: string[];
	expectedRowCount: number;
	actualRowCount: number;
	rows: TestDataDiffRow[];
	/** Rows past the stored ones are not compared. */
	isTruncated: boolean;
	/** How numbers were rounded and compared. */
	tolerances: TestComparisonTolerances;
}

interface TestDataDiffRow {
	expected: TestDataCell[] | null;
	actual: TestDataCell[] | null;
	/** One status per column, null when only one side has this row. */
	statuses: TestDataCellStatus[] | null;
}

/** A model a run tries, at a reasoning effort of its own, or at the one configured for the model when it has none. */
export interface TestModel extends LlmSelectedModel {
	reasoningEffort?: ActiveEffort | null;
}

export type TestRunModels = TestModel[];

/** What a run needs to execute beyond its columns, stored with it so that any process can start or resume it. */
export interface StoredTestRunPlan {
	tests: TestDefinition[];
	/** Writes the verification query of every attempt when several models run, null when each model verifies its own. */
	verificationModel: LlmSelectedModel | null;
	tolerances: TestComparisonTolerances;
	variants: TestContextVariant[];
	/** The snapshot of the context with the changes, null when the run only reads the production context. */
	draftFolder: string | null;
}

/** A model picked for a run, tried once per reasoning effort picked, or at its configured effort when none is. */
export interface TestModelSelection extends LlmSelectedModel {
	reasoningEfforts?: ActiveEffort[];
}

export function isSameTestModel(model: TestModel, other: TestModel): boolean {
	return isSameModel(model, other) && (model.reasoningEffort ?? null) === (other.reasoningEffort ?? null);
}

/**
 * Where a model stands among the distinct models of a run, which sets its color: the reasoning efforts of a model share
 * its position. -1 when the run did not try the model.
 */
export function testModelColorIndex(runModels: TestModel[], model: LlmSelectedModel): number {
	const distinctModels = runModels.filter(
		(candidate, index) => runModels.findIndex((other) => isSameModel(other, candidate)) === index,
	);
	return distinctModels.findIndex((candidate) => isSameModel(candidate, model));
}

/** The model a stored result names in its own columns, under the shape of a test model. */
export function testResultModel(result: {
	llmProvider: LlmSelectedModel['provider'];
	llmModelId: string;
	llmConfigId?: string | null;
	reasoningEffort: ActiveEffort | null;
}): TestModel {
	return {
		provider: result.llmProvider,
		modelId: result.llmModelId,
		...(result.llmConfigId && { llmConfigId: result.llmConfigId }),
		reasoningEffort: result.reasoningEffort,
	};
}

/** How the tests of a run did, where a test passes only when all its attempts pass. */
export interface TestRunTestTotals {
	testCount: number;
	passedTests: number;
	/** Tests that passed some of their attempts but not all. */
	flakyTests: number;
	passedAttempts: number;
	totalAttempts: number;
}

/** The tests of a run against one context variant, over all its models and for each of them. */
export interface TestRunVariantTotals extends TestRunTestTotals {
	contextVariant: TestContextVariant;
	models: (TestModel & TestRunTestTotals)[];
}

/** How one model did over the attempts of a run against one context variant, with the metrics `nao test` reports. */
export interface TestModelSummary extends TestModel {
	contextVariant: TestContextVariant;
	attempts: number;
	passedAttempts: number;
	testCount: number;
	/** Tests where every attempt passed. */
	reliableTestCount: number;
	/** Null when no attempt recorded a cost, as for a model without pricing. */
	totalCost: number | null;
	costPerQuestion: number | null;
	/** Total cost over the passed attempts, which ranks cheap but wrong models low. */
	costPerCorrectAnswer: number | null;
	averageToolCalls: number | null;
	medianDurationMs: number | null;
	averageTokens: number | null;
}

/** A model's summary in an earlier run, over the same tests, to show how the model changed since. */
export interface PreviousTestModelSummary {
	runId: string;
	runCreatedAt: Date;
	summary: TestModelSummary;
}

/** The reasoning effort a model runs at unless a run tries all of them, null when its settings leave it to the provider. */
export interface TestModelDefaultEffort extends LlmSelectedModel {
	reasoningEffort: ReasoningEffort | null;
}

/** What a model costs and takes per question in the recent runs of the project, to estimate a new run. */
export interface TestModelStats extends LlmSelectedModel {
	attempts: number;
	averageCost: number | null;
	averageDurationMs: number | null;
}

/** The `test` block of nao_config.yaml. */
export interface ConfiguredTestSettings {
	/** Null when the project does not pin test models. */
	models: TestModelSelection[] | null;
	attempts: number;
	/** Null when the project does not set the threads, so the run picks them from its models. */
	threads: number | null;
	/** The attempts in flight across all the runs of the project, null to run one at a time. */
	maxConcurrentThreads: number | null;
	tolerances: TestComparisonTolerances;
	schedules: TestScheduleSettings[];
	/** Invalid values of the `test` block, which `nao test` rejects too. */
	errors: string[];
}

/**
 * When a schedule runs the tests, and which: the ones with one of the tags, or the whole suite without any. Its models
 * and attempts are null when it leaves them to the test settings of the project, as a schedule of nao_config.yaml may.
 */
export interface TestScheduleSettings {
	/** In the timezone of the server. */
	cron: string;
	tags: string[];
	models: TestModelSelection[] | null;
	attempts: number | null;
}

export interface TestSchedule extends TestScheduleSettings {
	id: string;
	/** Schedules of the `test.schedules` list of nao_config.yaml are changed there, the others in the app. */
	source: 'app' | 'config';
	isEnabled: boolean;
	/** Null while the schedule is paused. */
	nextRunAt: Date | null;
}

export interface TestDefinition {
	/** Path relative to the tests folder, which identifies the test across runs and branches. */
	path: string;
	name: string;
	prompt: string;
	/** What the user answers to the agent's first clarifying question. */
	hint: string | null;
	sql: string | null;
	databaseId: string | null;
	assertions: TestAssertion[];
	dataCheckId: string | null;
	judges: TestJudgeCheck[];
	tags: string[];
	owner: string | null;
	/** Hash of the file content, to tell whether a test changed between two runs. */
	hash: string;
}

export interface NewTestFile {
	name: string;
	prompt: string;
	sql?: string | null;
	databaseId?: string | null;
	tags?: string[];
	owner?: string | null;
}

export interface InvalidTestFile {
	path: string;
	error: string;
}

export interface TestSuite {
	tests: TestDefinition[];
	invalidFiles: InvalidTestFile[];
}
