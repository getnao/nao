import { APICallError, NoObjectGeneratedError, RetryError } from 'ai';
import { z } from 'zod/v4';

import { getModelReasoningEfforts } from '../agents/provider-meta';
import type { App } from '../app';
import { noProjectMessage } from '../env';
import { sessionOrApiKeyAuthMiddleware } from '../middleware/auth';
import { getUserRoleInProject } from '../queries/project.queries';
import { testAgentService } from '../services/test-agent.service';
import { evaluateTestAttempt, type TestAttemptEvaluation } from '../services/test-evaluation.service';
import { isInvalidTestFile, parseTestContent, testDefinitionToChecks } from '../services/test-suite.service';
import { getDefaultChatModelForUser } from '../services/user-group-llm-access.service';
import { activeEffortSchema, customModelCostSchema, llmSelectedModelSchema } from '../types/llm';
import {
	testAssertionSchema,
	type TestCheck,
	testChecksSchema,
	testComparisonTolerancesSchema,
	type TestDataCheck,
	type TestModel,
	type TestToolCheck,
} from '../types/test-run';
import { truncateMiddle } from '../utils/utils';

const describeRunError = (err: unknown): string => {
	const message = err instanceof Error ? err.message : 'Unknown error';
	const providerError = RetryError.isInstance(err) ? err.lastError : err;
	if (APICallError.isInstance(providerError) && providerError.responseBody) {
		return `${message} (${providerError.statusCode ?? 'no status'} ${truncateMiddle(providerError.responseBody, 500)})`;
	}
	if (!NoObjectGeneratedError.isInstance(err)) {
		return message;
	}

	const details = [
		`finishReason=${err.finishReason ?? 'unknown'}`,
		`outputTokens=${err.usage?.outputTokens ?? 'unknown'}`,
		`text=${JSON.stringify(truncateMiddle(err.text ?? '', 500))}`,
	].join(', ');

	return `${err.message} (${details})`;
};

export const testRoutes = async (app: App) => {
	app.addHook('preHandler', sessionOrApiKeyAuthMiddleware);

	app.post(
		'/validate',
		{
			schema: {
				body: z.object({
					files: z
						.array(
							z.object({
								path: z.string().trim().min(1),
								content: z.string().max(1_000_000),
							}),
						)
						.max(1_000),
				}),
			},
		},
		async (request, reply) => {
			const tests = [];
			const invalidFiles = [];
			for (const file of request.body.files) {
				const parsed = parseTestContent(file.path, file.content);
				if (isInvalidTestFile(parsed)) {
					invalidFiles.push(parsed);
				} else {
					tests.push({
						path: parsed.path,
						name: parsed.name,
						prompt: parsed.prompt,
						checks: testDefinitionToChecks(parsed),
					});
				}
			}
			return reply.send({ tests, invalidFiles });
		},
	);

	/**
	 * Run a single prompt without persisting to a chat, on the user's default chat model when none is given.
	 * Used for testing/evaluation purposes from the CLI.
	 */
	app.post(
		'/run',
		{
			schema: {
				body: z.object({
					prompt: z.string(),
					model: llmSelectedModelSchema.extend({ reasoningEffort: activeEffortSchema.optional() }).optional(),
					sql: z.string().optional(),
					databaseId: z.string().optional(),
					assertions: z.array(testAssertionSchema).default([]),
					checks: testChecksSchema.optional(),
					comparison: testComparisonTolerancesSchema.optional(),
					meta: z
						.object({
							costs: customModelCostSchema,
						})
						.optional(),
				}),
			},
		},
		async (request, reply) => {
			const projectId = request.project?.id;
			const userId = request.user.id;
			const { prompt, sql, databaseId, assertions, checks, comparison, meta } = request.body;

			const costs = meta?.costs;

			if (!projectId) {
				return reply.status(400).send({ error: noProjectMessage() });
			}
			if (checks && (sql !== undefined || databaseId !== undefined || assertions.length > 0)) {
				return reply.status(400).send({ error: "'checks' cannot be combined with legacy test fields" });
			}
			const userRole = await getUserRoleInProject(projectId, userId);
			if (!userRole || userRole === 'viewer') {
				return reply.status(403).send({ error: 'Viewers cannot run tests' });
			}
			const model = request.body.model ?? (await getDefaultChatModelForUser(projectId, userId));
			if (!model) {
				return reply.status(400).send({ error: 'No model is available for this user, pass one with -m.' });
			}
			const unsupportedEffortError = describeUnsupportedEffort(model);
			if (unsupportedEffortError) {
				return reply.status(400).send({ error: unsupportedEffortError });
			}

			try {
				const parsedChecks = checks ? testInputFromChecks(checks) : { sql, databaseId, assertions };
				const result = await testAgentService.runTest(projectId, userId, prompt, model, costs);
				const { toolCalls, verification, verdict } = await evaluateTestAttempt({
					projectId,
					userId,
					test: { prompt, ...parsedChecks, tolerances: comparison },
					result,
					verificationModel: model,
					costs,
				});

				return reply.send({
					model,
					text: result.text,
					toolCalls,
					usage: result.usage,
					cost: result.cost,
					finishReason: result.finishReason,
					durationMs: result.durationMs,
					verification: verification && toCliVerification(verification),
					verdict,
				});
			} catch (err) {
				return reply.status(500).send({ error: describeRunError(err) });
			}
		},
	);

	/** The reasoning efforts a model can run at, for `nao test` to expand `reasoning_efforts: all` and check the others. */
	app.get('/reasoning-efforts', { schema: { querystring: llmSelectedModelSchema } }, async (request, reply) => {
		const { provider, modelId } = request.query;
		return reply.send({ reasoningEfforts: getModelReasoningEfforts(provider, modelId) });
	});
};

function testInputFromChecks(checks: TestCheck[]) {
	const data = checks.find((check): check is TestDataCheck => check.type === 'data');
	const assertions = checks
		.filter((check): check is TestToolCheck => check.type === 'tool')
		.map(({ id, tool, args, min_count }) => ({ type: 'tool_call' as const, id, tool, args, min_count }));
	return {
		sql: data?.sql,
		databaseId: data?.database,
		assertions,
		dataCheckId: data?.id,
		judges: checks.filter((check) => check.type === 'judge'),
	};
}

function describeUnsupportedEffort({ provider, modelId, reasoningEffort }: TestModel): string | null {
	const supported = getModelReasoningEfforts(provider, modelId);
	if (!reasoningEffort || supported.includes(reasoningEffort)) {
		return null;
	}
	const expected = supported.length > 0 ? `one of ${supported.join(', ')}` : 'none, as it has no reasoning efforts';
	return `${provider}:${modelId} cannot run at the reasoning effort ${reasoningEffort}, expected ${expected}.`;
}

/** Keeps the verification fields `nao test` knows, as released CLIs reject unknown ones. */
function toCliVerification(verification: NonNullable<TestAttemptEvaluation['verification']>) {
	const { data, expectedData, expectedColumns, sql, error } = verification;
	return { data, expectedData, expectedColumns, sql, error };
}
