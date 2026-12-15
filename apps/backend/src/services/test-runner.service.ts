import fs from 'node:fs';

import type { LlmProvider, LlmSelectedModel } from '@nao/shared/types';
import { Effect } from 'effect';

import { getModelCapabilities, getModelReasoningEfforts } from '../agents/provider-meta';
import { clampEffort } from '../agents/providers';
import type { DBTestRun, NewTestRun, NewTestRunResult } from '../db/abstractSchema';
import * as chatQueries from '../queries/chat.queries';
import * as projectQueries from '../queries/project.queries';
import * as testRunQueries from '../queries/test-run.queries';
import type { ReasoningEffort } from '../types/llm';
import {
	getDefaultTestRunThreads,
	type InvalidTestFile,
	MAX_TEST_JUDGE_ROWS,
	MAX_TEST_RUN_ATTEMPTS,
	MAX_TEST_RUN_THREADS,
	type StoredTestRunPlan,
	TEST_CONTEXT_VARIANTS,
	type TestComparisonTolerances,
	type TestContextChange,
	type TestContextVariant,
	type TestDefinition,
	type TestModel,
	type TestModelDefaultEffort,
	type TestModelSelection,
	type TestRunResultDetails,
	type TestSourceQuery,
	type TestSuite,
} from '../types/test-run';
import { fromPromise, repeatInBackground, runEffect, withHeartbeat } from '../utils/effect-runtime';
import { resolveModelInferenceSettings } from '../utils/llm';
import { logger } from '../utils/logger';
import { extractConfiguredTestSettings } from '../utils/nao-config';
import { listOneSidedTests, type OneSidedTests } from '../utils/test-comparison';
import { comparedColumns, orderRecordsForComparison } from '../utils/test-data-comparison';
import type { AgentRunResult } from './agent';
import { triggerTestRunAutomations } from './automation-event-triggers.service';
import {
	createDraftContextSnapshot,
	type DraftSource,
	removeContextSnapshot,
	removeContextSnapshotsOlderThan,
} from './draft-context.service';
import { mcpService } from './mcp';
import { notifyScheduledTestsFailed } from './notification.service';
import { skillService } from './skill';
import { testAgentService } from './test-agent.service';
import { runTestAttempt, type TestAttemptEvaluation } from './test-evaluation.service';
import { discoverTests, filterTests } from './test-suite.service';
import { createUpstreamContextSnapshot, type UpstreamBranchRef } from './upstream-context.service';
import {
	getAvailableModelsForUser,
	getDefaultChatModelForUser,
	resolveUserModelSelection,
} from './user-group-llm-access.service';

const TEST_RUN_HEARTBEAT_MS = 30_000;
/** Several missed heartbeats, so that a slow database write does not fail a run that is still executing. */
const TEST_RUN_STALE_MS = 4 * TEST_RUN_HEARTBEAT_MS;
/** Snapshots left by a crashed process are removed once older than any run lasts, as another process's run may read one. */
const CONTEXT_SNAPSHOT_MAX_AGE_MS = 6 * 60 * 60_000;
const TEST_RUN_STALE_MESSAGE = 'The test run was interrupted before it finished.';
/** A run that keeps stopping its process is failed rather than resumed forever. */
const MAX_TEST_RUN_RESUMES = 2;
const SNAPSHOT_EXPIRED_MESSAGE =
	'The test run waited too long in the queue and its copy of the context changes expired.';
const MISSING_STARTER_MESSAGE = 'The user who started the test run no longer exists.';
const NO_CONTEXT_CHANGES_MESSAGE = 'Your File Explorer has no context changes to compare.';

/** Runs this process is executing, so a cancellation can stop their attempts. */
const liveRuns = new Map<string, AbortController>();

export class TestRunInputError extends Error {}

export interface StartTestRunInput {
	projectId: string;
	userId: string;
	paths?: string[];
	tags?: string[];
	models?: TestModelSelection[];
	attempts?: number;
	threads?: number;
	/** Tests to run instead of the ones of the production context, such as a draft being edited. */
	tests?: TestDefinition[];
	/** Started by the project's test schedule rather than by the user. */
	isScheduled?: boolean;
}

/**
 * The changes tested against the production context: the user's File Explorer changes, or a branch of a repository
 * that `nao sync` copies into the context.
 */
type StartComparisonRunInput = StartTestRunInput & ({ draft: DraftSource } | { upstream: UpstreamBranchRef });

interface RunContextSnapshot {
	folder: string;
	ref: string | null;
	commit: string | null;
	changes: TestContextChange[];
}

interface TestSuitePlan {
	tests: TestDefinition[];
	/** Each picked model, once per reasoning effort when it runs at all of them. */
	models: TestModel[];
	/**
	 * Writes the verification query of every attempt when several models run, so that the comparison measures their
	 * answers rather than how well each writes that query. Null when one model runs and verifies its own answers.
	 */
	verificationModel: LlmSelectedModel | null;
	attempts: number;
	/** How many attempts are in flight at once. */
	threads: number;
	tolerances: TestComparisonTolerances;
}

interface TestRunPlan extends TestSuitePlan {
	variants: TestContextVariant[];
	draftFolder: string | null;
	/** Tests the changes add or delete, which only run on the side that has them. */
	oneSidedTests: OneSidedTests;
}

type TestRunContext = Pick<NewTestRun, 'trigger' | 'contextRef' | 'contextCommit' | 'contextChanges'>;

interface TestAttemptJob {
	test: TestDefinition;
	model: TestModel;
	attempt: number;
	variant: TestContextVariant;
}

/** Queues a run against the production context, which starts in the background once the project has threads free. */
export async function startTestRun(input: StartTestRunInput): Promise<DBTestRun> {
	const projectFolder = await getProjectFolder(input.projectId);

	const suite = input.tests ? { tests: input.tests, invalidFiles: [] } : discoverTests(projectFolder);
	const plan = await planTestRun(input, projectFolder, suite);
	return createAndQueueRun(
		input,
		{ ...plan, variants: ['production'], draftFolder: null, oneSidedTests: new Map() },
		{ trigger: getProductionRunTrigger(input) },
	);
}

function getProductionRunTrigger(input: StartTestRunInput): 'draft' | 'scheduled' | 'manual' {
	if (input.tests) {
		return 'draft';
	}
	return input.isScheduled ? 'scheduled' : 'manual';
}

/**
 * Runs the tests of the changes, or the given ones, against both the production context and the production
 * context with the changes, interleaving the attempts so both variants face the same warehouse data and model.
 */
export async function startComparisonRun(input: StartComparisonRunInput): Promise<DBTestRun> {
	return startDraftContextRun(input, [...TEST_CONTEXT_VARIANTS], 'comparison');
}

/** Runs the tests of the changes, or the given ones, against the production context with the changes. */
export async function startChangesRun(input: StartComparisonRunInput): Promise<DBTestRun> {
	return startDraftContextRun(input, ['draft'], 'changes');
}

async function startDraftContextRun(
	input: StartComparisonRunInput,
	variants: TestContextVariant[],
	trigger: 'comparison' | 'changes',
): Promise<DBTestRun> {
	const projectFolder = await getProjectFolder(input.projectId);
	const snapshot = await createRunContextSnapshot(input, projectFolder);
	let run: DBTestRun;
	try {
		if (snapshot.changes.length === 0) {
			throw new TestRunInputError(
				'upstream' in input
					? `${snapshot.ref} has no changes compared with production.`
					: NO_CONTEXT_CHANGES_MESSAGE,
			);
		}
		const oneSidedTests = listOneSidedTests(snapshot.changes);
		const suite = input.tests
			? { tests: input.tests, invalidFiles: [] }
			: discoverChangedTests({ projectFolder, draftFolder: snapshot.folder, variants, oneSidedTests });
		const plan = await planTestRun(input, projectFolder, suite);
		run = await createAndQueueRun(
			input,
			{ ...plan, variants, draftFolder: snapshot.folder, oneSidedTests },
			{
				trigger,
				contextRef: snapshot.ref,
				contextCommit: snapshot.commit,
				contextChanges: snapshot.changes,
			},
		);
	} catch (error) {
		removeContextSnapshot(snapshot.folder);
		throw error;
	}
	removeLeftoverContextSnapshots(projectFolder, input.projectId);
	return run;
}

/** The tests of the changes, and those they delete when the run also runs against production, which still has them. */
function discoverChangedTests(input: {
	projectFolder: string;
	draftFolder: string;
	variants: TestContextVariant[];
	oneSidedTests: OneSidedTests;
}): TestSuite {
	const suite = discoverTests(input.draftFolder);
	if (!input.variants.includes('production')) {
		return suite;
	}
	const deletedTests = discoverTests(input.projectFolder).tests.filter(
		(test) => input.oneSidedTests.get(test.path) === 'production',
	);
	return { ...suite, tests: [...suite.tests, ...deletedTests] };
}

async function createRunContextSnapshot(
	input: StartComparisonRunInput,
	projectFolder: string,
): Promise<RunContextSnapshot> {
	if ('upstream' in input) {
		return createUpstreamContextSnapshot({ ...input, projectFolder });
	}
	const snapshot = createDraftContextSnapshot({ projectId: input.projectId, projectFolder, draft: input.draft });
	return {
		folder: snapshot.folder,
		ref: snapshot.branch,
		commit: snapshot.productionCommit,
		changes: snapshot.changes,
	};
}

/** Snapshots outlive any run, as a queued run waits at most until its snapshot expires. */
function removeLeftoverContextSnapshots(projectFolder: string, projectId: string): void {
	try {
		removeContextSnapshotsOlderThan(projectFolder, projectId, CONTEXT_SNAPSHOT_MAX_AGE_MS);
	} catch (error) {
		logger.error(`Could not remove leftover test context snapshots: ${String(error)}`, {
			source: 'agent',
			projectId,
		});
	}
}

/** A run cancelled while queued never started, so nothing reads its snapshot any more. */
export async function cancelTestRun(run: DBTestRun): Promise<boolean> {
	if (await testRunQueries.cancelRun(run.id, ['queued'])) {
		if (run.plan?.draftFolder) {
			removeContextSnapshot(run.plan.draftFolder);
		}
	} else if (await testRunQueries.cancelRun(run.id, ['running'])) {
		liveRuns.get(run.id)?.abort();
	} else {
		return false;
	}
	await dispatchQueuedRuns(run.projectId);
	return true;
}

/** Resumes the runs a stopped process left behind, and starts the queued runs that threads freed elsewhere allow. */
export function startTestRunQueue(): () => Promise<void> {
	return repeatInBackground('Test run queue', fromPromise(sweepTestRunQueue), TEST_RUN_HEARTBEAT_MS, {
		immediately: true,
	});
}

/**
 * Starts the oldest queued runs of the project while their threads fit within `test.max_concurrent_threads`. A failure
 * leaves the runs queued for the next sweep.
 */
async function dispatchQueuedRuns(projectId: string): Promise<void> {
	try {
		const { maxConcurrentThreads } = extractConfiguredTestSettings(await getProjectFolder(projectId));
		let run = await testRunQueries.claimNextQueuedRun(projectId, maxConcurrentThreads);
		while (run) {
			void executeClaimedRun(run);
			run = await testRunQueries.claimNextQueuedRun(projectId, maxConcurrentThreads);
		}
	} catch (error) {
		logger.error(`Could not start the queued test runs: ${String(error)}`, { source: 'agent', projectId });
	}
}

async function sweepTestRunQueue(): Promise<void> {
	await testRunQueries.recoverStaleRuns({
		staleAfterMs: TEST_RUN_STALE_MS,
		maxResumes: MAX_TEST_RUN_RESUMES,
		errorMessage: TEST_RUN_STALE_MESSAGE,
	});
	for (const projectId of await testRunQueries.listProjectIdsWithQueuedRuns()) {
		await dispatchQueuedRuns(projectId);
	}
}

async function createAndQueueRun(
	input: Pick<StartTestRunInput, 'projectId' | 'userId'>,
	plan: TestRunPlan,
	context: TestRunContext,
): Promise<DBTestRun> {
	const { maxConcurrentThreads } = extractConfiguredTestSettings(await getProjectFolder(input.projectId));
	const run = await testRunQueries.createRun({
		projectId: input.projectId,
		triggeredByUserId: input.userId,
		...context,
		models: plan.models,
		attempts: plan.attempts,
		threads: Math.min(plan.threads, maxConcurrentThreads ?? plan.threads),
		selection: plan.tests.map((test) => test.path),
		totalAttempts: buildAttemptJobs(plan).length,
		plan: toStoredPlan(plan),
	});
	await dispatchQueuedRuns(input.projectId);
	return run;
}

async function executeClaimedRun(run: DBTestRun): Promise<void> {
	try {
		await executeTestRun(run);
		await removeSnapshotOfEndedRun(run);
	} catch (error) {
		logger.error(`Test run ${run.id} crashed: ${String(error)}`, { source: 'agent', projectId: run.projectId });
	}
	await dispatchQueuedRuns(run.projectId);
}

/** A run queued again by another process, after this one missed its heartbeats, still needs its snapshot. */
async function removeSnapshotOfEndedRun(run: DBTestRun): Promise<void> {
	const status = await testRunQueries.getRunStatus(run.id);
	if (run.plan?.draftFolder && status !== 'queued' && status !== 'running') {
		removeContextSnapshot(run.plan.draftFolder);
	}
}

function toStoredPlan(plan: TestRunPlan): StoredTestRunPlan {
	return {
		tests: plan.tests,
		verificationModel: plan.verificationModel,
		tolerances: plan.tolerances,
		variants: plan.variants,
		draftFolder: plan.draftFolder,
	};
}

function readRunPlan(run: DBTestRun, storedPlan: StoredTestRunPlan): TestRunPlan {
	return {
		...storedPlan,
		models: run.models,
		attempts: run.attempts,
		threads: run.threads,
		oneSidedTests: listOneSidedTests(run.contextChanges),
	};
}

async function planTestRun(
	input: Omit<StartTestRunInput, 'tests'>,
	projectFolder: string,
	suite: TestSuite,
): Promise<TestSuitePlan> {
	const invalidFiles = selectInvalidFiles(suite.invalidFiles, input.paths);
	if (invalidFiles.length > 0) {
		throw new TestRunInputError(
			`Fix the invalid test files first: ${invalidFiles.map((file) => file.path).join(', ')}`,
		);
	}
	const tests = filterTests(suite.tests, { paths: input.paths, tags: input.tags });
	if (tests.length === 0) {
		throw new TestRunInputError('No tests match the selection.');
	}

	const settings = extractConfiguredTestSettings(projectFolder);
	if (settings.errors.length > 0) {
		throw new TestRunInputError(`Fix the test settings in nao_config.yaml first: ${settings.errors.join(' ')}`);
	}
	const requestedSelections = input.models?.length
		? input.models
		: (settings.models ?? (await resolveFallbackModels(input)));
	const selections = await Promise.all(
		requestedSelections.map(async (selection) => {
			const reasoningEfforts = (selection as TestModelSelection).reasoningEfforts;
			const resolved = await resolveUserModelSelection(input.projectId, input.userId, selection);
			return reasoningEfforts ? { ...resolved, reasoningEfforts } : resolved;
		}),
	);
	const models = expandReasoningEfforts(selections);
	return {
		tests,
		models,
		verificationModel:
			models.length > 1 ? await resolveVerificationModel(input.projectId, input.userId, models) : null,
		attempts: Math.min(input.attempts ?? settings.attempts, MAX_TEST_RUN_ATTEMPTS),
		threads: Math.min(
			input.threads ?? settings.threads ?? getDefaultTestRunThreads(models.length),
			MAX_TEST_RUN_THREADS,
		),
		tolerances: settings.tolerances,
	};
}

/** The effort each available model that has reasoning efforts runs at when a run keeps its settings. */
export async function listDefaultReasoningEfforts(
	projectId: string,
	userId: string,
): Promise<TestModelDefaultEffort[]> {
	const models = (await getAvailableModelsForUser(projectId, userId)).filter(
		(model) => getModelReasoningEfforts(model.provider, model.modelId).length > 0,
	);
	return Promise.all(
		models.map(async ({ provider, modelId, llmConfigId }) => {
			const settings = await resolveModelInferenceSettings(projectId, provider, modelId, llmConfigId);
			return {
				provider,
				modelId,
				...(llmConfigId && { llmConfigId }),
				reasoningEffort: toEffectiveEffort(provider, modelId, settings.reasoningEffort),
			};
		}),
	);
}

/** A model runs once per reasoning effort picked that it supports, from the lowest, or once when none is. */
function expandReasoningEfforts(selections: TestModelSelection[]): TestModel[] {
	return selections.flatMap(({ reasoningEfforts = [], ...model }) => {
		const efforts = getModelReasoningEfforts(model.provider, model.modelId).filter((effort) =>
			reasoningEfforts.includes(effort),
		);
		return efforts.length > 0 ? efforts.map((reasoningEffort) => ({ ...model, reasoningEffort })) : [model];
	});
}

/** The stored effort as the provider receives it, snapped to the efforts the model supports. */
function toEffectiveEffort(
	provider: LlmProvider,
	modelId: string,
	effort: ReasoningEffort | undefined,
): ReasoningEffort | null {
	if (!effort || effort === 'off') {
		return effort ?? null;
	}
	return clampEffort(effort, getModelCapabilities(provider, modelId)?.effortOptions);
}

async function resolveVerificationModel(
	projectId: string,
	userId: string,
	models: TestModel[],
): Promise<LlmSelectedModel> {
	return (await getDefaultChatModelForUser(projectId, userId)) ?? toSelectedModel(models[0]);
}

function toSelectedModel(model: TestModel): LlmSelectedModel {
	return {
		provider: model.provider,
		modelId: model.modelId,
		...(model.llmConfigId && { llmConfigId: model.llmConfigId }),
	};
}

/** Invalid files block the run when they are selected, or when the whole suite runs, as with `nao test`. */
function selectInvalidFiles(invalidFiles: InvalidTestFile[], paths: string[] | undefined): InvalidTestFile[] {
	if (!paths?.length) {
		return invalidFiles;
	}
	const selectedPaths = new Set(paths);
	return invalidFiles.filter((file) => selectedPaths.has(file.path));
}

async function resolveFallbackModels(
	input: Pick<StartTestRunInput, 'projectId' | 'userId'>,
): Promise<LlmSelectedModel[]> {
	const defaultModel = await getDefaultChatModelForUser(input.projectId, input.userId);
	if (!defaultModel) {
		throw new TestRunInputError('No LLM model is configured for this project.');
	}
	return [defaultModel];
}

async function executeTestRun(run: DBTestRun): Promise<void> {
	const failureMessage = findStartFailure(run);
	if (failureMessage || !run.plan || !run.triggeredByUserId) {
		await testRunQueries.failRun(run, failureMessage ?? TEST_RUN_STALE_MESSAGE);
		await notifyScheduledRunOutcome(run);
		return;
	}
	const userId = run.triggeredByUserId;
	const plan = readRunPlan(run, run.plan);
	const abortController = new AbortController();
	liveRuns.set(run.id, abortController);
	const heartbeat = {
		name: `Test run ${run.id} heartbeat`,
		beat: () => recordHeartbeat(run, abortController),
		every: TEST_RUN_HEARTBEAT_MS,
	};
	try {
		const jobs = await listPendingJobs(run.id, plan);
		const attempts = runAttempts(jobs, plan.threads, (job) =>
			runAttemptUnlessCancelled(run, userId, job, plan, abortController.signal),
		);
		await runEffect(
			fromPromise(() => initializeAgentTools(run.projectId)).pipe(
				Effect.andThen(attempts),
				withHeartbeat(heartbeat),
				Effect.withSpan('test-runner.run', {
					attributes: { 'test_run.id': run.id, 'test_run.jobs': jobs.length },
				}),
			),
		);
		await testRunQueries.completeRun(run);
	} catch (error) {
		await testRunQueries.failRun(run, error instanceof Error ? error.message : String(error));
	} finally {
		liveRuns.delete(run.id);
	}
	await notifyScheduledRunOutcome(run);
}

function findStartFailure(run: DBTestRun): string | null {
	if (!run.triggeredByUserId) {
		return MISSING_STARTER_MESSAGE;
	}
	if (run.plan?.draftFolder && !fs.existsSync(run.plan.draftFolder)) {
		return SNAPSHOT_EXPIRED_MESSAGE;
	}
	return null;
}

/** The attempts of the run without a recorded result, all of them unless the run is resumed. */
async function listPendingJobs(runId: string, plan: TestRunPlan): Promise<TestAttemptJob[]> {
	const recorded = new Set((await testRunQueries.listRecordedAttempts(runId)).map(toAttemptKey));
	return buildAttemptJobs(plan).filter((job) => !recorded.has(toAttemptKey(describeJobAttempt(job))));
}

type RecordedAttempt = Awaited<ReturnType<typeof testRunQueries.listRecordedAttempts>>[number];

function describeJobAttempt({ test, model, attempt, variant }: TestAttemptJob): RecordedAttempt {
	return {
		testPath: test.path,
		llmProvider: model.provider,
		llmModelId: model.modelId,
		llmConfigId: model.llmConfigId ?? null,
		reasoningEffort: model.reasoningEffort ?? null,
		contextVariant: variant,
		attempt,
	};
}

function toAttemptKey(attempt: RecordedAttempt): string {
	return JSON.stringify([
		attempt.testPath,
		attempt.llmProvider,
		attempt.llmModelId,
		attempt.llmConfigId,
		attempt.reasoningEffort,
		attempt.contextVariant,
		attempt.attempt,
	]);
}

async function initializeAgentTools(projectId: string): Promise<void> {
	await mcpService.initializeMcpState(projectId);
	await skillService.initializeSkills(projectId);
}

async function notifyScheduledRunOutcome(run: DBTestRun): Promise<void> {
	if (run.trigger !== 'scheduled') {
		return;
	}
	try {
		const endedRun = await testRunQueries.getRun(run.projectId, run.id);
		if (endedRun) {
			const results = await testRunQueries.listResultOutcomes(run.id);
			await triggerTestRunAutomations(endedRun, results);
			await notifyScheduledTestsFailed(endedRun, results);
		}
	} catch (error) {
		logger.error(`Could not notify the outcome of scheduled test run ${run.id}: ${String(error)}`, {
			source: 'agent',
			projectId: run.projectId,
		});
	}
}

/**
 * A cancellation handled by another replica only reaches this one through the database, so the heartbeat aborts the
 * attempts in flight once the run is no longer active.
 */
async function recordHeartbeat(run: DBTestRun, abortController: AbortController): Promise<void> {
	try {
		if (!(await testRunQueries.recordHeartbeat(run))) {
			abortController.abort();
		}
	} catch (error) {
		logger.error(`Test run ${run.id} heartbeat failed: ${String(error)}`, {
			source: 'agent',
			projectId: run.projectId,
		});
	}
}

function buildAttemptJobs(plan: TestRunPlan): TestAttemptJob[] {
	return plan.tests.flatMap((test) =>
		plan.models.flatMap((model) =>
			Array.from({ length: plan.attempts }, (_, index) => index + 1).flatMap((attempt) =>
				listTestVariants(test, plan).map((variant) => ({ test, model, attempt, variant })),
			),
		),
	);
}

function listTestVariants(test: TestDefinition, plan: TestRunPlan): TestContextVariant[] {
	const side = plan.oneSidedTests.get(test.path);
	return side ? plan.variants.filter((variant) => variant === side) : plan.variants;
}

async function runAttemptUnlessCancelled(
	run: DBTestRun,
	userId: string,
	job: TestAttemptJob,
	plan: TestRunPlan,
	abortSignal: AbortSignal,
): Promise<void> {
	if (abortSignal.aborted || (await testRunQueries.getRunStatus(run.id)) !== 'running') {
		return;
	}
	const result = await runAttempt(run, userId, job, plan, abortSignal);
	await testRunQueries.recordResultWhileRunning(result, run);
}

async function runAttempt(
	run: DBTestRun,
	userId: string,
	job: TestAttemptJob,
	plan: TestRunPlan,
	abortSignal: AbortSignal,
): Promise<NewTestRunResult> {
	const { test, model, attempt, variant } = job;
	const baseResult = {
		runId: run.id,
		testPath: test.path,
		testName: test.name,
		testHash: test.hash,
		tags: test.tags,
		llmProvider: model.provider,
		llmModelId: model.modelId,
		llmConfigId: model.llmConfigId ?? null,
		reasoningEffort: model.reasoningEffort ?? null,
		contextVariant: variant,
		attempt,
	};

	let chatId: string | null = null;
	try {
		const [chat] = await chatQueries.createChat(
			{ title: testChatTitle(test, variant), userId, projectId: run.projectId },
			{ text: test.prompt, source: 'test' },
		);
		chatId = chat.id;

		const [uiChat] = await chatQueries.getChat(chat.id);
		if (!uiChat) {
			throw new Error(`Test chat not found after creation: ${chat.id}`);
		}

		const evaluation = await runTestAttempt({
			projectId: run.projectId,
			userId,
			test: { ...test, tolerances: plan.tolerances },
			runAgent: async () => {
				const agentResult = await testAgentService.runTestInChat(
					{ ...uiChat, userId, projectId: run.projectId },
					uiChat.messages,
					model,
					{
						billingAccessVerifiedProjectId: run.projectId,
						abortSignal,
						...(variant === 'draft' && plan.draftFolder && { contextFolder: plan.draftFolder }),
					},
				);
				abortSignal.throwIfAborted();
				return agentResult;
			},
			verificationModel: plan.verificationModel ?? model,
		});
		const agentResult = evaluation.result;

		return {
			...baseResult,
			chatId,
			passed: evaluation.verdict.passed,
			message: evaluation.verdict.message,
			totalTokens: agentResult.usage.totalTokens ?? null,
			totalCost: agentResult.cost.totalCost ?? null,
			durationMs: agentResult.durationMs,
			toolCallCount: evaluation.toolCalls.length,
			details: buildResultDetails(test, agentResult, evaluation, plan.tolerances),
		};
	} catch (error) {
		const errorMessage = error instanceof Error ? error.message : String(error);
		return { ...baseResult, chatId, passed: false, message: `error: ${errorMessage}`, errorMessage };
	}
}

function testChatTitle(test: TestDefinition, variant: TestContextVariant): string {
	return variant === 'draft' ? `Test: ${test.name} (draft context)` : `Test: ${test.name}`;
}

/** Without the queries the verification read from, such as for a test with no reference SQL, every agent query is kept. */
function buildResultDetails(
	test: TestDefinition,
	agentResult: AgentRunResult,
	evaluation: TestAttemptEvaluation,
	tolerances: TestComparisonTolerances,
): TestRunResultDetails {
	const { verification } = evaluation;
	const columns = verification ? comparedColumns(verification.expectedData, verification.expectedColumns) : [];
	const storedRows = (records: Record<string, unknown>[] | null | undefined) =>
		records ? orderRecordsForComparison(records, columns, tolerances.decimals).slice(0, MAX_TEST_JUDGE_ROWS) : null;
	const verifiedSourceQueries = verification?.sourceQueries ?? [];
	return {
		responseText: agentResult.text,
		actualData: storedRows(verification?.data),
		expectedData: storedRows(verification?.expectedData),
		actualRowCount: verification?.data?.length ?? null,
		expectedRowCount: verification?.expectedData.length ?? null,
		comparison: evaluation.verdict.comparison,
		strictPassed: evaluation.verdict.strictPassed,
		checks: evaluation.verdict.checks,
		judgeCost: evaluation.verdict.judgeCost,
		referenceSql: test.sql,
		verificationSql: evaluation.verification?.sql ?? null,
		sourceQueries:
			verifiedSourceQueries.length > 0 ? verifiedSourceQueries : listAgentQueries(agentResult.queryResults),
	};
}

function listAgentQueries(queryResults: AgentRunResult['queryResults']): TestSourceQuery[] {
	return [...queryResults].flatMap(([id, result]) => (result.sqlQuery ? [{ id, sql: result.sqlQuery }] : []));
}

/**
 * Once a job fails no other job starts, and the failure is thrown only after the jobs in flight settle: they are
 * uninterruptible, so none of them outlives the run and the context snapshot it reads.
 */
function runAttempts<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>) {
	return Effect.forEach(items, (item) => fromPromise(() => worker(item)).pipe(Effect.uninterruptible), {
		concurrency,
		discard: true,
	});
}

async function getProjectFolder(projectId: string): Promise<string> {
	const project = await projectQueries.getProjectById(projectId);
	if (!project?.path) {
		throw new TestRunInputError('The project has no context folder.');
	}
	return project.path;
}
