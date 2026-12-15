import type { SemanticLayerMode } from '@nao/shared/types';
import { z } from 'zod/v4';

import { executeQuery } from '../agents/tools/execute-sql';
import { getAgentSettings, getUserRoleInProject, retrieveProjectById } from '../queries/project.queries';
import type { ModelCosts } from '../types/llm';
import type {
	TestAssertion,
	TestCheckResult,
	TestComparisonTolerances,
	TestJudgeCheck,
	TestJudgeCheckResult,
	TestModel,
	TestVerdict,
} from '../types/test-run';
import { MAX_TEST_JUDGE_ROWS } from '../types/test-run';
import type { ToolContext } from '../types/tools';
import { evaluateTestVerdict, type TestVerification } from '../utils/test-verdict';
import { getErrorMessage } from '../utils/utils';
import type { AgentRunResult } from './agent';
import { getProjectRuntimeEnvVars } from './project-runtime-env';
import { resolveSemanticLayerMode } from './semantic-layer.service';
import { buildRunSqlQueryTag } from './sql-query-tag.service';
import { TestAgentService, testAgentService, type ToolCallResult, type VerificationResult } from './test-agent.service';
import { resolveProjectContextAccess } from './user-group-context-access.service';
import { getWarehouseAccessTokenForUser } from './warehouse-access-token.service';
import { WarehouseSqlError } from './warehouse-sql.service';

const availableDatabasesSchema = z.object({ available_databases: z.array(z.string()).min(1) });

interface TestAttemptInput {
	prompt: string;
	sql?: string | null;
	databaseId?: string | null;
	assertions: TestAssertion[];
	dataCheckId?: string | null;
	judges?: TestJudgeCheck[];
	tolerances?: TestComparisonTolerances;
}

export interface TestAttemptEvaluation {
	result: AgentRunResult;
	toolCalls: ToolCallResult[];
	verification: (TestVerification & Pick<VerificationResult, 'sql' | 'sourceQueries'>) | undefined;
	verdict: TestVerdict;
}

/**
 * Runs the agent and checks it against its test: tool call assertions, then the data against the reference SQL.
 * The reference SQL runs first, so a test that cannot be checked fails before paying for the agent.
 */
export async function runTestAttempt(input: {
	projectId: string;
	userId: string;
	test: TestAttemptInput;
	runAgent: () => Promise<AgentRunResult>;
	/** Writes the query that checks the answer, at its reasoning effort when it has one. */
	verificationModel?: TestModel;
	/** Prices the judges when the project does not know the verification model's prices. */
	costs?: ModelCosts;
}): Promise<TestAttemptEvaluation> {
	const { projectId, userId, test, runAgent, verificationModel, costs } = input;
	const expected = test.sql
		? await runReferenceQuery(projectId, userId, test.sql, test.databaseId ?? undefined)
		: null;
	const result = await runAgent();
	const toolCalls = TestAgentService.extractToolCalls(result);

	let verification: TestAttemptEvaluation['verification'];
	if (expected) {
		const { data: expectedData, columns: expectedColumns } = expected;
		const verified = await testAgentService.runVerification(
			projectId,
			userId,
			test.prompt,
			result,
			expectedColumns,
			verificationModel,
		);
		verification = { ...verified, expectedData, expectedColumns };
	}

	const verdict = evaluateTestVerdict({
		assertions: test.assertions,
		toolCalls,
		hasReferenceSql: Boolean(test.sql),
		dataCheckId: test.dataCheckId,
		verification: verification ?? null,
		tolerances: test.tolerances,
	});
	const judgedVerdict = await evaluateJudges({
		projectId,
		userId,
		test,
		result,
		verification,
		verdict,
		verificationModel,
		costs,
	});
	return { result, toolCalls, verification, verdict: judgedVerdict };
}

async function evaluateJudges(input: {
	projectId: string;
	userId: string;
	test: TestAttemptInput;
	result: AgentRunResult;
	verification: TestAttemptEvaluation['verification'];
	verdict: TestVerdict;
	verificationModel?: TestModel;
	costs?: ModelCosts;
}): Promise<TestVerdict> {
	const judges = input.test.judges ?? [];
	if (judges.length === 0) {
		return input.verdict;
	}

	const baseChecks = input.verdict.checks ?? [];
	const hardFailure = baseChecks.some(
		(check) =>
			(check.type === 'tool' && !check.passed) || (check.type === 'data' && check.decidedBy === 'hard_failure'),
	);
	const judgeResults: TestJudgeCheckResult[] = [];
	const costs: (number | null)[] = [];

	for (const judge of judges) {
		const reviewed = judge.reviews
			? baseChecks.find(
					(check): check is Extract<TestCheckResult, { type: 'data' }> =>
						check.type === 'data' && check.id === judge.reviews,
				)
			: undefined;
		if (judge.when === 'failed' && reviewed?.passed) {
			judgeResults.push(toJudgeResult(judge, 'skipped', 'The reviewed check passed.'));
			continue;
		}
		if (hardFailure) {
			judgeResults.push(toJudgeResult(judge, 'not_judged', 'A required check failed before judging.'));
			continue;
		}
		if (
			judge.reviews &&
			(!input.verification ||
				input.verification.data === null ||
				input.verification.data.length > MAX_TEST_JUDGE_ROWS ||
				input.verification.expectedData.length > MAX_TEST_JUDGE_ROWS)
		) {
			judgeResults.push(toJudgeResult(judge, 'not_judged', 'The reviewed answer is too large to judge.'));
			continue;
		}

		try {
			const judged = await testAgentService.runJudge(
				input.projectId,
				input.userId,
				{
					question: input.test.prompt,
					rule: judge.rule,
					responseText: input.result.text,
					...(judge.reviews &&
						input.verification && {
							actualData: input.verification.data ?? [],
							expectedData: input.verification.expectedData,
							differences: input.verdict.comparison,
						}),
				},
				input.verificationModel,
				input.costs,
			);
			costs.push(judged.cost);
			judgeResults.push(toJudgeResult(judge, judged.passed ? 'passed' : 'failed', judged.reason));
		} catch (error) {
			judgeResults.push(
				toJudgeResult(
					judge,
					'not_judged',
					`The judge could not run: ${getErrorMessage(error) ?? 'Unknown error'}`,
				),
			);
		}
	}

	const checks: TestCheckResult[] = [...baseChecks, ...judgeResults];
	const strictPassed = input.verdict.strictPassed ?? input.verdict.passed;
	const failedData = baseChecks.find((check) => check.type === 'data' && !check.passed);
	const reviewingResults = failedData?.id
		? judgeResults.filter((check) => check.reviews === failedData.id && check.status !== 'skipped')
		: [];
	const dataWasRescued =
		Boolean(failedData) &&
		reviewingResults.length > 0 &&
		reviewingResults.every((check) => check.status === 'passed');
	const basePassedWithoutData = baseChecks.every(
		(check) => check.type === 'data' || check.type === 'judge' || check.passed,
	);
	const judgesPassed = judgeResults.every((check) => check.status === 'passed' || check.status === 'skipped');
	const passed = basePassedWithoutData && (!failedData || dataWasRescued) && judgesPassed;
	const judgeReasons = judgeResults
		.filter((check) => check.status !== 'skipped')
		.map((check) => `judge ${check.status}: ${check.reason}`)
		.join('; ');
	const knownCosts = costs.filter((cost): cost is number => cost !== null);

	return {
		...input.verdict,
		passed,
		strictPassed,
		message: [input.verdict.message, judgeReasons].filter(Boolean).join('; '),
		checks,
		judgeCost: knownCosts.length > 0 ? knownCosts.reduce((total, cost) => total + cost, 0) : null,
	};
}

function toJudgeResult(
	judge: TestJudgeCheck,
	status: TestJudgeCheckResult['status'],
	reason: string,
): TestJudgeCheckResult {
	return {
		type: 'judge',
		...(judge.id && { id: judge.id }),
		...(judge.reviews && { reviews: judge.reviews }),
		status,
		reason,
	};
}

/** Runs the reference SQL of a test as a run would, to show the data the agent's answer must match. */
export async function runReferenceQuery(
	projectId: string,
	userId: string,
	sql: string,
	databaseId: string | undefined,
) {
	const toolContext = await buildVerificationToolContext(projectId, userId);
	try {
		return await executeQuery({ sql_query: sql, database_id: databaseId }, toolContext);
	} catch (error) {
		throw describeTestDatabaseError(error, databaseId) ?? error;
	}
}

/** The warehouse lists the configured databases when it cannot tell which one the reference SQL runs on. */
function describeTestDatabaseError(error: unknown, databaseId: string | undefined): Error | null {
	const parsed = availableDatabasesSchema.safeParse(error instanceof WarehouseSqlError ? error.detail : null);
	if (!parsed.success) {
		return null;
	}
	const databases = parsed.data.available_databases;
	const choices = databases.join(', ');
	return new Error(
		databaseId
			? `The database '${databaseId}' of this test is not configured. Set its \`database\` to one of: ${choices}.`
			: `This test needs a database, because several are configured. Add \`database: ${databases[0]}\` next to its \`sql\`, using one of: ${choices}.`,
	);
}

async function buildVerificationToolContext(projectId: string, userId: string): Promise<ToolContext> {
	const project = await retrieveProjectById(projectId);
	const projectFolder = project.path;
	if (!projectFolder) {
		throw new Error('Project path does not exist.');
	}
	const [envVars, warehouseAccessToken, contextAccess] = await Promise.all([
		getProjectRuntimeEnvVars(projectId),
		getWarehouseAccessTokenForUser(userId, projectId),
		resolveProjectContextAccess(projectId, userId, projectFolder),
	]);
	const agentSettings = await getAgentSettings(projectId);
	const [semanticLayerMode, sqlQueryTag] = await Promise.all([
		resolveReferenceSemanticLayerMode(
			projectId,
			userId,
			projectFolder,
			contextAccess.semanticLayerModeOverride,
			agentSettings,
		),
		buildRunSqlQueryTag({
			projectFolder,
			agentSettings,
			projectId,
			userId,
			source: 'test',
			groupAccess: contextAccess.userRulesGroupAccess,
		}),
	]);
	return {
		projectFolder,
		chatId: '',
		userId,
		projectId,
		supportsCustomCharts: false,
		agentSettings: null,
		semanticLayerMode,
		sqlQueryTag,
		adminMode: false,
		envVars,
		warehouseAccessToken,
		warehouseTableAccess: contextAccess.warehouseTableAccess,
		warehouseColumnSecurity: contextAccess.warehouseColumnSecurity,
		warehouseRowSecurity: contextAccess.warehouseRowSecurity,
		docsContextAccess: contextAccess.docsContextAccess,
		filesContextAccess: contextAccess.filesContextAccess,
		mcpAccess: contextAccess.mcpAccess,
		skillsAccess: contextAccess.skillsAccess,
		userGroupFeatures: contextAccess.userGroupFeatures,
		userRulesGroupAccess: contextAccess.userRulesGroupAccess,
		queryResults: new Map(),
		generatedArtifacts: { charts: [], maps: [], stories: [] },
	};
}

/**
 * Admins and context admins write the reference SQL of tests, including the SQL compiled from semantic queries, so it
 * reaches the warehouse for them even when the project only allows the semantic layer.
 */
async function resolveReferenceSemanticLayerMode(
	projectId: string,
	userId: string,
	projectFolder: string,
	groupOverride: SemanticLayerMode | null,
	agentSettings: Awaited<ReturnType<typeof getAgentSettings>>,
) {
	const role = await getUserRoleInProject(projectId, userId);
	if (role === 'admin' || role === 'context_admin') {
		return null;
	}
	return resolveSemanticLayerMode(projectFolder, agentSettings, groupOverride);
}
