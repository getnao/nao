import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestCaller } from '../helpers/trpc-caller';

const mocks = vi.hoisted(() => ({
	assertProjectCloudBillingAccess: vi.fn(),
	assertUserGroupFeature: vi.fn(),
	buildToolContext: vi.fn(),
	compileSemanticQuery: vi.fn(),
	describeSemanticLayer: vi.fn(),
	executeQuery: vi.fn(),
	getLatestExecuteSqlByQueryId: vi.fn(),
	getProjectByUserId: vi.fn(),
	getSqlEditorCatalog: vi.fn(),
	getUserRoleInProject: vi.fn(),
	isOpenProject: vi.fn(),
	runSqlEditorQuery: vi.fn(),
	updateExecuteSqlPart: vi.fn(),
	updateSemanticQueryPart: vi.fn(),
	writeSqlEditorQuery: vi.fn(),
}));

vi.mock('../../src/auth', () => ({ getSession: vi.fn() }));
vi.mock('../../src/agents/tools/execute-sql', () => ({ executeQuery: mocks.executeQuery }));
vi.mock('../../src/queries/execute-sql.queries', () => ({
	EXECUTE_SEMANTIC_QUERY_TOOL_NAME: 'execute_semantic_query',
	getLatestExecuteSqlByQueryId: mocks.getLatestExecuteSqlByQueryId,
	updateExecuteSqlPart: mocks.updateExecuteSqlPart,
	updateSemanticQueryPart: mocks.updateSemanticQueryPart,
}));
vi.mock('../../src/queries/organization.queries', () => ({}));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectByUserId: mocks.getProjectByUserId,
	getUserRoleInProject: mocks.getUserRoleInProject,
}));
vi.mock('../../src/services/agent', () => ({ buildToolContext: mocks.buildToolContext }));
vi.mock('../../src/services/cloud-billing-access.service', () => ({
	resolveSeatedProjectRole: async (_project: unknown, _userId: string, role: unknown) => role,
	assertOrganizationCloudBillingAccess: vi.fn(),
	assertProjectCloudBillingAccess: mocks.assertProjectCloudBillingAccess,
}));
vi.mock('../../src/services/user-group-feature-access.service', () => ({
	assertUserGroupFeature: mocks.assertUserGroupFeature,
	UserGroupFeatureAccessError: class UserGroupFeatureAccessError extends Error {},
}));
vi.mock('../../src/services/semantic-layer.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/semantic-layer.service')>()),
	compileSemanticQuery: mocks.compileSemanticQuery,
	describeSemanticLayer: mocks.describeSemanticLayer,
}));
vi.mock('../../src/services/sql-editor.service', () => ({
	getSqlEditorCatalog: mocks.getSqlEditorCatalog,
	runSqlEditorQuery: mocks.runSqlEditorQuery,
	writeSqlEditorQuery: mocks.writeSqlEditorQuery,
}));
vi.mock('../../src/utils/open-projects', () => ({ isOpenProject: mocks.isOpenProject }));
vi.mock('../../src/services/sso-group-mapping.service', () => ({
	isOrganizationRoleMappingActive: vi.fn(async () => false),
}));

import { SemanticQueryCompileError } from '../../src/services/semantic-layer.service';
import * as userGroupFeatureAccess from '../../src/services/user-group-feature-access.service';
import { sqlRoutes } from '../../src/trpc/sql.routes';
import { router } from '../../src/trpc/trpc';

const testRouter = router({ sql: sqlRoutes });
const caller = createTestCaller(testRouter, { selectedProjectId: null });
const existingSqlQuery = {
	projectId: 'project-id',
	userId: 'user-id',
	chatId: 'chat-id',
	toolCallId: 'tool-call-id',
	toolName: 'execute_sql' as const,
	toolInput: { sql_query: 'select 1' },
	toolOutput: { id: 'query-1', columns: [], data: [] },
	adminMode: false,
};
const existingSemanticQuery = {
	...existingSqlQuery,
	toolName: 'execute_semantic_query' as const,
	toolInput: { sql_query: 'SELECT sum(amount) AS revenue FROM orders', database_id: 'warehouse', name: 'Revenue' },
	semanticQuery: { metrics: ['revenue'] },
};
const compiled = {
	sql: 'SELECT sum(amount - refunds) AS revenue FROM orders',
	database_id: 'warehouse',
	dialect: 'duckdb',
};

describe('SQL edit routes', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getLatestExecuteSqlByQueryId.mockResolvedValue(existingSqlQuery);
		mocks.buildToolContext.mockResolvedValue({});
		mocks.executeQuery.mockResolvedValue(existingSqlQuery.toolOutput);
		mocks.getUserRoleInProject.mockResolvedValue('user');
		mocks.isOpenProject.mockReturnValue(false);
	});

	it.each(['previewQuery', 'updateQuery'] as const)('resolves the stored query once for %s', async (route) => {
		await caller.sql[route]({ queryId: 'query_1', sql_query: 'select 2' });

		expect(mocks.getLatestExecuteSqlByQueryId).toHaveBeenCalledTimes(1);
		expect(mocks.getLatestExecuteSqlByQueryId).toHaveBeenCalledWith('query_1');
		expect(mocks.assertProjectCloudBillingAccess).toHaveBeenCalledWith('project-id', 'user-id');
	});

	it.each([
		{ role: null, adminMode: false, runs: false },
		{ role: 'viewer', adminMode: false, runs: false },
		{ role: 'user', adminMode: false, runs: true },
		{ role: null, adminMode: true, runs: false },
		{ role: 'user', adminMode: true, runs: false },
		{ role: 'context_admin', adminMode: true, runs: true },
		{ role: 'admin', adminMode: true, runs: true },
	])('checks the current role of the chat owner: $role, admin mode $adminMode', async ({ role, adminMode, runs }) => {
		mocks.getUserRoleInProject.mockResolvedValue(role);
		mocks.getLatestExecuteSqlByQueryId.mockResolvedValue({ ...existingSqlQuery, adminMode });
		const calls = await Promise.allSettled([
			caller.sql.previewQuery({ queryId: 'query_1', sql_query: 'select 2' }),
			caller.sql.updateQuery({ queryId: 'query_1', sql_query: 'select 2' }),
		]);

		expect(calls.map(({ status }) => status)).toEqual(Array(2).fill(runs ? 'fulfilled' : 'rejected'));
		expect(mocks.executeQuery).toHaveBeenCalledTimes(runs ? 2 : 0);
	});

	it.each([
		{ adminMode: false, runs: true },
		{ adminMode: true, runs: false },
	])('lets viewers edit their queries in the open example project: admin mode $adminMode', async (scenario) => {
		mocks.isOpenProject.mockReturnValue(true);
		mocks.getUserRoleInProject.mockResolvedValue('viewer');
		mocks.getLatestExecuteSqlByQueryId.mockResolvedValue({ ...existingSqlQuery, adminMode: scenario.adminMode });
		const preview = caller.sql.previewQuery({ queryId: 'query_1', sql_query: 'select 2' });

		await (scenario.runs
			? expect(preview).resolves.toEqual(existingSqlQuery.toolOutput)
			: expect(preview).rejects.toMatchObject({ code: 'FORBIDDEN' }));
	});

	it("refuses another user's query in the open example project", async () => {
		mocks.isOpenProject.mockReturnValue(true);
		mocks.getUserRoleInProject.mockResolvedValue('viewer');
		mocks.getLatestExecuteSqlByQueryId.mockResolvedValue({ ...existingSqlQuery, userId: 'someone-else' });

		await expect(caller.sql.previewQuery({ queryId: 'query_1', sql_query: 'select 2' })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		expect(mocks.executeQuery).not.toHaveBeenCalled();
	});
});

describe('SQL editor routes', () => {
	const member = { projectId: 'project-id', projectFolder: '/project', userId: 'user-id' };
	const editorCalls = {
		editorCatalog: () => caller.sql.editorCatalog(),
		runEditorQuery: () => caller.sql.runEditorQuery({ sql: 'select 1', databaseId: 'warehouse' }),
		writeEditorQuery: () => caller.sql.writeEditorQuery({ prompt: 'count orders' }),
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getProjectByUserId.mockResolvedValue({ id: 'project-id', orgId: null, path: '/project' });
		mocks.getUserRoleInProject.mockResolvedValue('user');
		mocks.assertUserGroupFeature.mockResolvedValue(undefined);
		mocks.runSqlEditorQuery.mockResolvedValue({ columns: [], rows: [], rowCount: 0 });
		mocks.writeSqlEditorQuery.mockResolvedValue('select count(*) from orders');
	});

	it('runs a query for a member whose groups grant the SQL editor', async () => {
		await editorCalls.runEditorQuery();

		expect(mocks.assertUserGroupFeature).toHaveBeenCalledWith('project-id', 'user-id', 'sqlEditor');
		expect(mocks.runSqlEditorQuery).toHaveBeenCalledWith(member, { sql: 'select 1', databaseId: 'warehouse' });
	});

	it('returns the SQL the model wrote', async () => {
		await expect(editorCalls.writeEditorQuery()).resolves.toEqual({ sql: 'select count(*) from orders' });
	});

	it.each(Object.keys(editorCalls) as (keyof typeof editorCalls)[])(
		'refuses %s to a member whose groups do not grant the SQL editor',
		async (route) => {
			mocks.assertUserGroupFeature.mockRejectedValue(
				new userGroupFeatureAccess.UserGroupFeatureAccessError('sqlEditor'),
			);

			await expect(editorCalls[route]()).rejects.toMatchObject({ code: 'FORBIDDEN' });
			expect(mocks[routeService[route]]).not.toHaveBeenCalled();
		},
	);

	it('refuses the SQL editor to viewers whatever their groups grant', async () => {
		mocks.getUserRoleInProject.mockResolvedValue('viewer');

		await expect(editorCalls.editorCatalog()).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.getSqlEditorCatalog).not.toHaveBeenCalled();
	});
});

const routeService = {
	editorCatalog: 'getSqlEditorCatalog',
	runEditorQuery: 'runSqlEditorQuery',
	writeEditorQuery: 'writeSqlEditorQuery',
} as const;

describe('semantic query edit routes', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getLatestExecuteSqlByQueryId.mockResolvedValue(existingSemanticQuery);
		mocks.buildToolContext.mockResolvedValue({});
		mocks.compileSemanticQuery.mockResolvedValue(compiled);
		mocks.getUserRoleInProject.mockResolvedValue('user');
		mocks.executeQuery.mockResolvedValue({ id: 'query_1', columns: ['revenue'], data: [{ revenue: 90 }] });
	});

	it('compiles the edited definition again, runs it under the same id and saves the semantic part', async () => {
		const query = { metrics: ['revenue'], group_by: ['metric_time__month'] };

		const result = await caller.sql.updateSemanticQuery({ queryId: 'query_1', query });

		expect(mocks.compileSemanticQuery).toHaveBeenCalledWith(query, {});
		expect(mocks.executeQuery).toHaveBeenCalledWith(
			expect.objectContaining({ sql_query: compiled.sql, database_id: 'warehouse', query_id: 'query_1' }),
			{},
			{ semanticQuery: query },
		);
		expect(mocks.updateSemanticQueryPart).toHaveBeenCalledWith(
			'tool-call-id',
			{ ...query, name: 'Revenue' },
			expect.objectContaining({ id: 'query_1', compiled_sql: compiled.sql, database_id: 'warehouse' }),
		);
		expect(result.output.compiled_sql).toBe(compiled.sql);
		expect(mocks.assertProjectCloudBillingAccess).toHaveBeenCalledWith('project-id', 'user-id');
	});

	it('previews without saving', async () => {
		await caller.sql.previewSemanticQuery({ queryId: 'query_1', query: { metrics: ['revenue'] } });

		expect(mocks.executeQuery).toHaveBeenCalledOnce();
		expect(mocks.updateSemanticQueryPart).not.toHaveBeenCalled();
	});

	it('compiles without running the query on the warehouse', async () => {
		await expect(
			caller.sql.compileSemanticQuery({ queryId: 'query_1', query: { metrics: ['revenue'] } }),
		).resolves.toEqual(compiled);

		expect(mocks.executeQuery).not.toHaveBeenCalled();
		expect(mocks.assertProjectCloudBillingAccess).not.toHaveBeenCalled();
	});

	it('refuses a chat owner who left the project', async () => {
		mocks.getUserRoleInProject.mockResolvedValue(null);
		const input = { queryId: 'query_1', query: { metrics: ['revenue'] } };

		for (const call of [
			caller.sql.updateSemanticQuery(input),
			caller.sql.previewSemanticQuery(input),
			caller.sql.compileSemanticQuery(input),
			caller.sql.semanticLayerCatalog(input),
		]) {
			await expect(call).rejects.toMatchObject({ code: 'FORBIDDEN' });
		}
		expect(mocks.buildToolContext).not.toHaveBeenCalled();
	});

	it('reports a definition the semantic layer rejects as a bad request', async () => {
		mocks.compileSemanticQuery.mockRejectedValue(new SemanticQueryCompileError('Unknown metric `revenu`'));

		await expect(
			caller.sql.compileSemanticQuery({ queryId: 'query_1', query: { metrics: ['revenu'] } }),
		).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Unknown metric `revenu`' });
	});

	it('refuses to edit a SQL query as a semantic one', async () => {
		mocks.getLatestExecuteSqlByQueryId.mockResolvedValue(existingSqlQuery);

		await expect(
			caller.sql.updateSemanticQuery({ queryId: 'query_1', query: { metrics: ['revenue'] } }),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		expect(mocks.updateSemanticQueryPart).not.toHaveBeenCalled();
	});

	it('refuses an empty metric list', async () => {
		await expect(
			caller.sql.updateSemanticQuery({ queryId: 'query_1', query: { metrics: [] } }),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
	});

	it("describes the semantic layer of the query's project without billing", async () => {
		const catalog = {
			metrics: [{ name: 'revenue', label: 'Revenue', description: null, dimensions: ['metric_time'] }],
			dimensions: [],
		};
		mocks.describeSemanticLayer.mockResolvedValue(catalog);

		await expect(caller.sql.semanticLayerCatalog({ queryId: 'query_1' })).resolves.toEqual(catalog);

		expect(mocks.buildToolContext).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'project-id' }));
		expect(mocks.assertProjectCloudBillingAccess).not.toHaveBeenCalled();
	});

	it("refuses to describe the semantic layer behind another user's query", async () => {
		mocks.getLatestExecuteSqlByQueryId.mockResolvedValue({ ...existingSemanticQuery, userId: 'someone-else' });

		await expect(caller.sql.semanticLayerCatalog({ queryId: 'query_1' })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		expect(mocks.describeSemanticLayer).not.toHaveBeenCalled();
	});
});
