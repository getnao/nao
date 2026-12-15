import { APICallError, RetryError } from 'ai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	executeQuery: vi.fn(),
	extractToolCalls: vi.fn(() => []),
	getAgentSettings: vi.fn(),
	getDefaultChatModelForUser: vi.fn(),
	getUserRoleInProject: vi.fn(),
	getProjectRuntimeEnvVars: vi.fn(),
	getWarehouseAccessTokenForUser: vi.fn(),
	resolveProjectContextAccess: vi.fn(),
	resolveSemanticLayerMode: vi.fn(),
	retrieveProjectById: vi.fn(),
	runTest: vi.fn(),
	runJudge: vi.fn(),
	runVerification: vi.fn(),
}));

vi.mock('../../src/agents/tools/execute-sql', () => ({
	executeQuery: mocks.executeQuery,
}));
vi.mock('../../src/middleware/auth', () => ({
	sessionOrApiKeyAuthMiddleware: vi.fn(),
}));
vi.mock('../../src/queries/project.queries', () => ({
	getAgentSettings: mocks.getAgentSettings,
	getUserRoleInProject: mocks.getUserRoleInProject,
	retrieveProjectById: mocks.retrieveProjectById,
}));
vi.mock('../../src/services/warehouse-access-token.service', () => ({
	getWarehouseAccessTokenForUser: mocks.getWarehouseAccessTokenForUser,
}));
vi.mock('../../src/services/project-runtime-env', () => ({
	getProjectRuntimeEnvVars: mocks.getProjectRuntimeEnvVars,
}));
vi.mock('../../src/services/semantic-layer.service', () => ({
	resolveSemanticLayerMode: mocks.resolveSemanticLayerMode,
}));
vi.mock('../../src/services/user-group-context-access.service', () => ({
	resolveProjectContextAccess: mocks.resolveProjectContextAccess,
}));
vi.mock('../../src/services/user-group-llm-access.service', () => ({
	getDefaultChatModelForUser: mocks.getDefaultChatModelForUser,
}));
vi.mock('../../src/services/test-agent.service', () => ({
	TestAgentService: class TestAgentService {
		static extractToolCalls = mocks.extractToolCalls;
	},
	testAgentService: {
		runTest: mocks.runTest,
		runJudge: mocks.runJudge,
		runVerification: mocks.runVerification,
	},
}));

import { testRoutes } from '../../src/routes/test';
import { WarehouseSqlError } from '../../src/services/warehouse-sql.service';

describe('test routes', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.retrieveProjectById.mockResolvedValue({ path: '/project' });
		mocks.resolveProjectContextAccess.mockResolvedValue({
			warehouseTableAccess: { enforced: true },
			warehouseRowSecurity: { enforced: false },
			docsContextAccess: { enforced: false },
			filesContextAccess: { enforced: false },
			mcpAccess: { mode: 'all' },
			userGroupFeatures: [],
			userRulesGroupAccess: { enforced: true, groupNames: ['analysts'] },
			semanticLayerModeOverride: null,
		});
		mocks.getUserRoleInProject.mockResolvedValue('user');
		mocks.getAgentSettings.mockResolvedValue({ semanticLayer: { mode: 'exclusive' } });
		mocks.resolveSemanticLayerMode.mockReturnValue('exclusive');
		mocks.getProjectRuntimeEnvVars.mockResolvedValue({
			WAREHOUSE_HOST: 'warehouse.example.com',
			WAREHOUSE_PASSWORD: 'encrypted-storage-secret',
		});
		mocks.getWarehouseAccessTokenForUser.mockResolvedValue('warehouse-access-token');
		mocks.executeQuery.mockResolvedValue({ data: [], columns: [] });
		mocks.runTest.mockResolvedValue({
			text: 'answer',
			usage: {},
			cost: 0,
			finishReason: 'stop',
			durationMs: 1,
		});
		mocks.runVerification.mockResolvedValue({ data: [], sql: null, error: null });
		mocks.runJudge.mockResolvedValue({ passed: true, reason: 'Formatting only.', cost: 0.001 });
	});

	it('returns the verdict computed from the assertions and the verified data', async () => {
		mocks.executeQuery.mockResolvedValue({ data: [{ total: 10 }], columns: ['total'] });
		mocks.runVerification.mockResolvedValue({ data: [{ total: '10' }], sql: 'SELECT total FROM q1', error: null });
		mocks.extractToolCalls.mockReturnValueOnce([{ toolName: 'execute_sql', toolCallId: '1', args: {} }] as never);

		const reply = await runExpectedQuery({
			prompt: 'Question',
			sql: 'SELECT 10 AS total',
			assertions: [{ type: 'tool_call', tool: 'execute_sql' }],
		});

		expect(reply.send).toHaveBeenCalledWith(
			expect.objectContaining({
				verdict: expect.objectContaining({
					passed: true,
					strictPassed: true,
					message: 'tool_call: execute_sql; match (normalized)',
					comparison: null,
				}),
			}),
		);
	});

	it('validates raw files and converts legacy checks before a run starts', async () => {
		const app = { addHook: vi.fn(), post: vi.fn(), get: vi.fn() };
		await testRoutes(app as never);
		const [, options, handler] = app.post.mock.calls.find(([routePath]) => routePath === '/validate')!;
		const reply = createReply();

		await handler(
			{
				body: options.schema.body.parse({
					files: [
						{ path: 'valid.yml', content: 'prompt: Revenue\nsql: select 1' },
						{ path: 'invalid.yml', content: 'name: Missing prompt' },
					],
				}),
			},
			reply,
		);

		expect(reply.send).toHaveBeenCalledWith({
			tests: [
				{
					path: 'valid.yml',
					name: 'valid',
					prompt: 'Revenue',
					checks: [{ type: 'data', sql: 'select 1' }],
				},
			],
			invalidFiles: [{ path: 'invalid.yml', error: expect.any(String) }],
		});
	});

	it.each([
		{ difference: 'a value', answer: [{ total: 11 }] },
		{ difference: 'the row count', answer: [{ total: 10 }, { total: 20 }] },
	])('lets a data check that differs on $difference be rescued by its judge', async ({ answer }) => {
		mocks.executeQuery.mockResolvedValue({ data: [{ total: 10 }], columns: ['total'] });
		mocks.runVerification.mockResolvedValue({ data: answer, sql: 'select total', error: null });

		const reply = await runExpectedQuery({
			prompt: 'Question',
			checks: [
				{ type: 'data', id: 'answer', sql: 'select 10' },
				{ type: 'judge', rule: 'Allow this difference.', reviews: 'answer', when: 'failed' },
			],
		});

		expect(mocks.runJudge).toHaveBeenCalledOnce();
		expect(reply.send).toHaveBeenCalledWith(
			expect.objectContaining({
				verdict: expect.objectContaining({
					passed: true,
					strictPassed: false,
					judgeCost: 0.001,
					checks: expect.arrayContaining([
						expect.objectContaining({ type: 'judge', status: 'passed', reason: 'Formatting only.' }),
					]),
				}),
			}),
		);
	});

	it('keeps the strict verdict when a judge cannot run', async () => {
		mocks.executeQuery.mockResolvedValue({ data: [{ total: 10 }], columns: ['total'] });
		mocks.runVerification.mockResolvedValue({ data: [{ total: 10 }], sql: 'select 10', error: null });
		mocks.runJudge.mockRejectedValueOnce(new Error('judge outage'));
		const costs = { inputNoCache: 1, output: 2 };

		const reply = await runExpectedQuery({
			prompt: 'Question',
			checks: [
				{ type: 'data', id: 'answer', sql: 'select 10' },
				{ type: 'judge', rule: 'Explains the total.' },
			],
			meta: { costs },
		});

		expect(mocks.runJudge).toHaveBeenCalledWith(
			'project-id',
			'user-id',
			expect.any(Object),
			expect.any(Object),
			costs,
		);
		expect(reply.status).not.toHaveBeenCalled();
		expect(reply.send).toHaveBeenCalledWith(
			expect.objectContaining({
				verdict: expect.objectContaining({
					passed: false,
					strictPassed: true,
					checks: [
						expect.objectContaining({ type: 'data', passed: true }),
						expect.objectContaining({
							type: 'judge',
							status: 'not_judged',
							reason: 'The judge could not run: judge outage',
						}),
					],
				}),
			}),
		);
	});

	it('does not judge a hard failure', async () => {
		mocks.executeQuery.mockResolvedValue({ data: [{ total: 10 }], columns: ['total'] });
		mocks.runVerification.mockResolvedValue({ data: [{ amount: 10 }], sql: 'select 10', error: null });

		const reply = await runExpectedQuery({
			prompt: 'Question',
			checks: [
				{ type: 'data', id: 'answer', sql: 'select 10' },
				{ type: 'judge', rule: 'Allow formatting.', reviews: 'answer', when: 'failed' },
			],
		});

		expect(mocks.runJudge).not.toHaveBeenCalled();
		expect(reply.send).toHaveBeenCalledWith(
			expect.objectContaining({
				verdict: expect.objectContaining({
					passed: false,
					checks: expect.arrayContaining([expect.objectContaining({ type: 'judge', status: 'not_judged' })]),
				}),
			}),
		);
	});

	it('skips a fallback judge when its data check passed', async () => {
		mocks.executeQuery.mockResolvedValue({ data: [{ total: 10 }], columns: ['total'] });
		mocks.runVerification.mockResolvedValue({ data: [{ total: 10 }], sql: 'select 10', error: null });

		const reply = await runExpectedQuery({
			prompt: 'Question',
			checks: [
				{ type: 'data', id: 'answer', sql: 'select 10' },
				{ type: 'judge', rule: 'Allow formatting.', reviews: 'answer', when: 'failed' },
			],
		});

		expect(mocks.runJudge).not.toHaveBeenCalled();
		expect(reply.send).toHaveBeenCalledWith(
			expect.objectContaining({
				verdict: expect.objectContaining({
					passed: true,
					checks: expect.arrayContaining([expect.objectContaining({ type: 'judge', status: 'skipped' })]),
				}),
			}),
		);
	});

	it('does not send a large answer to the judge', async () => {
		const expected = Array.from({ length: 51 }, (_, index) => ({ total: index }));
		const actual = expected.map((row) => ({ total: row.total + 1 }));
		mocks.executeQuery.mockResolvedValue({ data: expected, columns: ['total'] });
		mocks.runVerification.mockResolvedValue({ data: actual, sql: 'select total', error: null });

		const reply = await runExpectedQuery({
			prompt: 'Question',
			checks: [
				{ type: 'data', id: 'answer', sql: 'select total' },
				{ type: 'judge', rule: 'Allow formatting.', reviews: 'answer', when: 'failed' },
			],
		});

		expect(mocks.runJudge).not.toHaveBeenCalled();
		expect(reply.send).toHaveBeenCalledWith(
			expect.objectContaining({
				verdict: expect.objectContaining({
					passed: false,
					checks: expect.arrayContaining([
						expect.objectContaining({
							type: 'judge',
							status: 'not_judged',
							reason: 'The reviewed answer is too large to judge.',
						}),
					]),
				}),
			}),
		);
	});

	it('sends the verification without the fields released CLIs do not know', async () => {
		mocks.executeQuery.mockResolvedValue({ data: [{ total: 10 }], columns: ['total'] });
		mocks.runVerification.mockResolvedValue({
			data: [{ total: 10 }],
			sql: 'SELECT total FROM query_1',
			sourceQueries: [{ id: 'query_1', sql: 'SELECT 10 AS total' }],
			error: null,
		});

		const reply = await runExpectedQuery();

		expect(reply.send).toHaveBeenCalledWith(
			expect.objectContaining({
				verification: {
					data: [{ total: 10 }],
					expectedData: [{ total: 10 }],
					expectedColumns: ['total'],
					sql: 'SELECT total FROM query_1',
					error: null,
				},
			}),
		);
	});

	it('uses project credentials while keeping expected-query verification restricted', async () => {
		const reply = await runExpectedQuery();

		expect(mocks.retrieveProjectById).toHaveBeenCalledWith('project-id');
		expect(mocks.getProjectRuntimeEnvVars).toHaveBeenCalledWith('project-id');
		expect(mocks.getWarehouseAccessTokenForUser).toHaveBeenCalledWith('user-id', 'project-id');
		expect(mocks.resolveProjectContextAccess).toHaveBeenCalledWith('project-id', 'user-id', '/project');
		expect(mocks.executeQuery).toHaveBeenCalledWith(
			{ sql_query: 'SELECT 1', database_id: 'warehouse' },
			{
				projectFolder: '/project',
				chatId: '',
				userId: 'user-id',
				projectId: 'project-id',
				supportsCustomCharts: false,
				agentSettings: null,
				semanticLayerMode: 'exclusive',
				sqlQueryTag: null,
				adminMode: false,
				envVars: {
					WAREHOUSE_HOST: 'warehouse.example.com',
					WAREHOUSE_PASSWORD: 'encrypted-storage-secret',
				},
				warehouseAccessToken: 'warehouse-access-token',
				warehouseTableAccess: { enforced: true },
				warehouseRowSecurity: { enforced: false },
				docsContextAccess: { enforced: false },
				filesContextAccess: { enforced: false },
				mcpAccess: { mode: 'all' },
				userGroupFeatures: [],
				userRulesGroupAccess: { enforced: true, groupNames: ['analysts'] },
				queryResults: new Map(),
				generatedArtifacts: { charts: [], maps: [], stories: [] },
			},
		);
		expect(reply.status).not.toHaveBeenCalled();
	});

	it('keeps the reference SQL of users within the semantic layer mode of the project', async () => {
		await runExpectedQuery();

		expect(mocks.resolveSemanticLayerMode).toHaveBeenCalledWith(
			'/project',
			{
				semanticLayer: { mode: 'exclusive' },
			},
			null,
		);
		expect(mocks.executeQuery).toHaveBeenCalledWith(
			{ sql_query: 'SELECT 1', database_id: 'warehouse' },
			expect.objectContaining({ semanticLayerMode: 'exclusive' }),
		);
	});

	it.each(['admin', 'context_admin'])('lets the reference SQL of a %s reach the warehouse', async (role) => {
		mocks.getUserRoleInProject.mockResolvedValue(role);

		await runExpectedQuery();

		expect(mocks.resolveSemanticLayerMode).not.toHaveBeenCalled();
		expect(mocks.executeQuery).toHaveBeenCalledWith(
			{ sql_query: 'SELECT 1', database_id: 'warehouse' },
			expect.objectContaining({ semanticLayerMode: null }),
		);
	});

	it('skips SQL verification when the request omits reference sql', async () => {
		const reply = await runExpectedQuery({ prompt: 'Question' });

		expect(mocks.runTest).toHaveBeenCalledWith(
			'project-id',
			'user-id',
			'Question',
			{ provider: 'openai', modelId: 'gpt-4.1' },
			undefined,
		);
		expect(mocks.retrieveProjectById).not.toHaveBeenCalled();
		expect(mocks.executeQuery).not.toHaveBeenCalled();
		expect(mocks.runVerification).not.toHaveBeenCalled();
		expect(reply.status).not.toHaveBeenCalled();
		expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ text: 'answer', verification: undefined }));
	});

	it.each([
		{
			databaseId: undefined,
			error: 'This test needs a database, because several are configured. Add `database: DB_A` next to its `sql`, using one of: DB_A, DB_B.',
		},
		{
			databaseId: 'DB_C',
			error: "The database 'DB_C' of this test is not configured. Set its `database` to one of: DB_A, DB_B.",
		},
	])(
		'tells the test to name one of the databases when its database is $databaseId',
		async ({ databaseId, error }) => {
			mocks.executeQuery.mockRejectedValue(
				new WarehouseSqlError(400, 'Warehouse SQL request denied', {
					message: 'Multiple databases configured. Please specify database_id.',
					available_databases: ['DB_A', 'DB_B'],
				}),
			);

			const reply = await runExpectedQuery({ prompt: 'Question', sql: 'SELECT 1', databaseId });

			expect(reply.status).toHaveBeenCalledWith(500);
			expect(reply.send).toHaveBeenCalledWith({ error });
			expect(mocks.runTest).not.toHaveBeenCalled();
		},
	);

	it('runs the model at the reasoning effort the CLI asks for', async () => {
		await runExpectedQuery({
			prompt: 'Question',
			model: { provider: 'openai', modelId: 'gpt-5', reasoningEffort: 'high' },
		});

		expect(mocks.runTest).toHaveBeenCalledWith(
			'project-id',
			'user-id',
			'Question',
			{ provider: 'openai', modelId: 'gpt-5', reasoningEffort: 'high' },
			undefined,
		);
	});

	it('runs the default chat model of the user when the CLI sends no model', async () => {
		mocks.getDefaultChatModelForUser.mockResolvedValue({ provider: 'openai', modelId: 'openai/gpt-5.2' });

		const reply = await runExpectedQuery({ prompt: 'Question', model: undefined });

		expect(mocks.getDefaultChatModelForUser).toHaveBeenCalledWith('project-id', 'user-id');
		expect(mocks.runTest).toHaveBeenCalledWith(
			'project-id',
			'user-id',
			'Question',
			{ provider: 'openai', modelId: 'openai/gpt-5.2' },
			undefined,
		);
		expect(reply.send).toHaveBeenCalledWith(
			expect.objectContaining({ model: { provider: 'openai', modelId: 'openai/gpt-5.2' } }),
		);
	});

	it('rejects a run without a model when the user has no default one', async () => {
		mocks.getDefaultChatModelForUser.mockResolvedValue(null);

		const reply = await runExpectedQuery({ prompt: 'Question', model: undefined });

		expect(reply.status).toHaveBeenCalledWith(400);
		expect(mocks.runTest).not.toHaveBeenCalled();
	});

	it('rejects a reasoning effort the model does not support', async () => {
		const reply = await runExpectedQuery({
			prompt: 'Question',
			model: { provider: 'openai', modelId: 'gpt-4.1', reasoningEffort: 'high' },
		});

		expect(reply.status).toHaveBeenCalledWith(400);
		expect(reply.send).toHaveBeenCalledWith({
			error: 'openai:gpt-4.1 cannot run at the reasoning effort high, expected none, as it has no reasoning efforts.',
		});
		expect(mocks.runTest).not.toHaveBeenCalled();
	});

	it('lists the reasoning efforts of a model for the CLI', async () => {
		const reply = createReply();
		const app = { addHook: vi.fn(), post: vi.fn(), get: vi.fn() };
		await testRoutes(app as never);
		const [, options, handler] = app.get.mock.calls.find(([routePath]) => routePath === '/reasoning-efforts')!;

		await handler({ query: options.schema.querystring.parse({ provider: 'openai', modelId: 'gpt-5' }) }, reply);

		expect(reply.send).toHaveBeenCalledWith({ reasoningEfforts: ['minimal', 'low', 'medium', 'high', 'max'] });
	});

	const gatewayError = new APICallError({
		message: 'Internal Server Error',
		url: 'https://gateway.example.com/v1/responses',
		requestBodyValues: {},
		statusCode: 500,
		responseBody: '{"error":"Invalid model name passed in model=gpt-4.1"}',
	});

	it.each([
		['a provider error', gatewayError, 'Internal Server Error'],
		[
			'the last provider error of the retries',
			new RetryError({
				message: 'Failed after 3 attempts. Last error: Internal Server Error',
				reason: 'maxRetriesExceeded',
				errors: [gatewayError],
			}),
			'Failed after 3 attempts. Last error: Internal Server Error',
		],
	])('reports what the provider answered for %s', async (_case, error, message) => {
		mocks.runTest.mockRejectedValue(error);

		const reply = await runExpectedQuery({ prompt: 'Question' });

		expect(reply.status).toHaveBeenCalledWith(500);
		expect(reply.send).toHaveBeenCalledWith({
			error: `${message} (500 {"error":"Invalid model name passed in model=gpt-4.1"})`,
		});
	});

	it('rejects project viewers before running a test', async () => {
		mocks.getUserRoleInProject.mockResolvedValue('viewer');

		const reply = await runExpectedQuery({ prompt: 'Question' });

		expect(reply.status).toHaveBeenCalledWith(403);
		expect(mocks.runTest).not.toHaveBeenCalled();
	});
});

async function runExpectedQuery(
	body: Record<string, unknown> = { prompt: 'Question', sql: 'SELECT 1', databaseId: 'warehouse' },
) {
	let handler: (request: unknown, reply: unknown) => Promise<unknown> = async () => {};
	let bodySchema: { parse: (value: unknown) => unknown } | undefined;
	const app = {
		addHook: vi.fn(),
		get: vi.fn(),
		post: vi.fn((_path, options, routeHandler) => {
			handler = routeHandler;
			bodySchema = options.schema.body;
		}),
	};
	await testRoutes(app as never);
	const reply = createReply();

	await handler(
		{
			project: { id: 'project-id' },
			user: { id: 'user-id' },
			body: bodySchema?.parse({ model: { provider: 'openai', modelId: 'gpt-4.1' }, ...body }),
		},
		reply,
	);

	return reply;
}

function createReply() {
	const reply = {
		status: vi.fn(),
		send: vi.fn((body) => body),
	};
	reply.status.mockReturnValue(reply);
	return reply;
}
