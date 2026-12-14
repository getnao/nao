import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	buildChatlessToolContext: vi.fn(),
	executeQuery: vi.fn(),
	extractConfiguredDatabases: vi.fn(),
	generateText: vi.fn(),
	getDatabaseContextCatalog: vi.fn(),
	resolveProjectContextAccess: vi.fn(),
	resolveUserBackgroundModel: vi.fn(),
}));

vi.mock('ai', () => ({ generateText: mocks.generateText }));
vi.mock('../../src/agents/providers', () => ({ disableModelReasoning: (_provider: string, model: object) => model }));
vi.mock('../../src/agents/tools/execute-sql', () => ({ executeQuery: mocks.executeQuery }));
vi.mock('../../src/agents/user-rules', () => ({ getDatabaseContextCatalog: mocks.getDatabaseContextCatalog }));
vi.mock('../../src/services/agent', () => ({ buildChatlessToolContext: mocks.buildChatlessToolContext }));
vi.mock('../../src/services/background-model.service', () => ({
	resolveUserBackgroundModel: mocks.resolveUserBackgroundModel,
}));
vi.mock('../../src/services/user-group-context-access.service', async () => ({
	...(await vi.importActual<typeof import('../../src/services/context-access')>('../../src/services/context-access')),
	resolveProjectContextAccess: mocks.resolveProjectContextAccess,
}));
vi.mock('../../src/utils/nao-config', () => ({ extractConfiguredDatabases: mocks.extractConfiguredDatabases }));

import {
	applyDefaultRowLimit,
	DEFAULT_ROW_LIMIT,
	getSqlEditorCatalog,
	MAX_RETURNED_ROWS,
	runSqlEditorQuery,
	writeSqlEditorQuery,
} from '../../src/services/sql-editor.service';

const member = { projectId: 'project-id', projectFolder: '/project', userId: 'user-id' };
const orders = warehouseTable('orders', ['order_id', 'amount', 'customer_email']);
const customers = warehouseTable('customers', ['customer_id']);
const salaries = warehouseTable('salaries', ['employee_id', 'salary']);
const payroll = warehouseTable('payroll', ['run_id']);

describe('SQL editor', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.extractConfiguredDatabases.mockReturnValue([
			{ id: 'warehouse', type: 'duckdb' },
			{ id: 'legacy', type: 'mssql' },
			{ id: 'duckdb_local', type: 'duckdb' },
		]);
		mocks.getDatabaseContextCatalog.mockReturnValue({
			syncState: 'ready',
			objects: [orders, customers, salaries, payroll],
		});
		mocks.resolveProjectContextAccess.mockResolvedValue({
			warehouseTableAccess: { enforced: true, strict: true, tables: [orders, customers, payroll] },
			warehouseColumnSecurity: {
				enforced: true,
				tables: [
					{
						...orders,
						restrictedColumns: ['customer_email'],
						access: 'restricted',
						deniedColumns: ['customer_email'],
					},
					{ ...payroll, restrictedColumns: ['run_id'], access: 'blocked', reason: 'No license.' },
				],
			},
		});
		mocks.buildChatlessToolContext.mockResolvedValue({ projectId: 'project-id' });
		mocks.executeQuery.mockResolvedValue({ columns: ['n'], data: [{ n: 1 }], row_count: 1 });
	});

	it('lists the warehouse connections with only the tables and columns the member can read', async () => {
		const catalog = await getSqlEditorCatalog(member);

		expect(catalog.databases.map((database) => database.id)).toEqual(['warehouse', 'legacy']);
		expect(catalog.tables.map((table) => [table.databaseId, table.table, table.columns])).toEqual([
			['warehouse', 'orders', ['order_id', 'amount']],
			['warehouse', 'customers', ['customer_id']],
		]);
	});

	it('gives each table the connection whose config names its database', async () => {
		mocks.extractConfiguredDatabases.mockReturnValue([
			{ id: 'sales', type: 'duckdb', database: 'sales' },
			{ id: 'shop', type: 'duckdb', database: 'jaffle_shop' },
		]);
		mocks.getDatabaseContextCatalog.mockReturnValue({
			syncState: 'ready',
			objects: [orders, { ...customers, databaseType: 'postgres' }],
		});

		const catalog = await getSqlEditorCatalog(member);

		expect(catalog.tables.map((table) => [table.databaseId, table.table])).toEqual([['shop', 'orders']]);
	});

	it.each([
		[
			'a query without a limit',
			'select * from orders; -- all of them\n',
			'duckdb',
			`select * from orders\nLIMIT ${DEFAULT_ROW_LIMIT}; -- all of them\n`,
		],
		['a query starting with a comment', '-- top\nwith o as (select 1) select * from o', 'duckdb', undefined],
	])('limits %s', async (_, sql, databaseType, expected) => {
		const limited = await applyDefaultRowLimit(sql, databaseType);

		expect(limited.sql).toBe(expected ?? `${sql}\nLIMIT ${DEFAULT_ROW_LIMIT}`);
		expect(limited.defaultLimit).toBe(DEFAULT_ROW_LIMIT);
	});

	it.each([
		['a query with its own limit', 'select * from orders limit 5', 'duckdb'],
		['a dialect without a LIMIT clause', 'select * from orders', 'mssql'],
		['a statement that is not a query', 'show tables', 'duckdb'],
		['a write', 'with o as (select 1) insert into t select * from o', 'duckdb'],
	])('leaves %s as written', async (_, sql, databaseType) => {
		expect(await applyDefaultRowLimit(sql, databaseType)).toEqual({ sql, defaultLimit: null });
	});

	it('runs the limited query on the chosen connection with the access of the member', async () => {
		const rows = Array.from({ length: MAX_RETURNED_ROWS + 1 }, (_, n) => ({ n }));
		mocks.executeQuery.mockResolvedValue({ columns: ['n'], data: rows, row_count: rows.length });

		const result = await runSqlEditorQuery(member, { sql: 'select n from orders', databaseId: 'warehouse' });

		expect(mocks.buildChatlessToolContext).toHaveBeenCalledWith({
			projectId: 'project-id',
			userId: 'user-id',
			querySource: 'sqlEditor',
		});
		expect(mocks.executeQuery).toHaveBeenCalledWith(
			{ sql_query: `select n from orders\nLIMIT ${DEFAULT_ROW_LIMIT}`, database_id: 'warehouse' },
			{ projectId: 'project-id' },
		);
		expect(result).toMatchObject({ rowCount: rows.length, defaultLimit: DEFAULT_ROW_LIMIT });
		expect(result.rows).toHaveLength(MAX_RETURNED_ROWS);
	});

	it.each([
		['a connection the project does not have', 'select 1', 'unknown'],
		["nao's local database", 'select 1', 'duckdb_local'],
		['no connection when the project has several', 'select 1', undefined],
		['several statements at once', 'select 1; select 2', 'warehouse'],
	])('refuses to run on %s', async (_, sql, databaseId) => {
		await expect(runSqlEditorQuery(member, { sql, databaseId })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		expect(mocks.executeQuery).not.toHaveBeenCalled();
	});

	it('reports a failed query as a bad request carrying the warehouse message', async () => {
		mocks.executeQuery.mockRejectedValue(new Error('Table "nope" does not exist'));

		await expect(
			runSqlEditorQuery(member, { sql: 'select * from nope', databaseId: 'warehouse' }),
		).rejects.toMatchObject({
			code: 'BAD_REQUEST',
			message: 'Table "nope" does not exist',
		});
	});

	it('writes SQL from the instruction, the statement being edited and the readable tables only', async () => {
		mocks.resolveUserBackgroundModel.mockResolvedValue({ provider: 'anthropic', model: { model: 'chat-model' } });
		mocks.generateText.mockResolvedValue({ text: '```sql\nselect sum(amount) from main.orders;\n```' });

		const sql = await writeSqlEditorQuery(member, {
			prompt: 'total amount of orders',
			sql: 'select * from main.orders',
			databaseId: 'warehouse',
		});

		const request = mocks.generateText.mock.calls[0][0];
		expect(sql).toBe('select sum(amount) from main.orders');
		expect(request.messages[0].content).toBe(
			'Statement to change:\nselect * from main.orders\n\nInstruction: total amount of orders',
		);
		expect(request.system).toContain('You write duckdb SQL');
		expect(request.system.split('\n').filter((line: string) => line.startsWith('- '))).toEqual([
			'- main.orders (order_id, amount)',
			'- main.customers (customer_id)',
		]);
	});

	it('refuses to write SQL when the member has no model to run it on', async () => {
		mocks.resolveUserBackgroundModel.mockResolvedValue(null);

		await expect(
			writeSqlEditorQuery(member, { prompt: 'count orders', databaseId: 'warehouse' }),
		).rejects.toMatchObject({
			code: 'BAD_REQUEST',
		});
		expect(mocks.generateText).not.toHaveBeenCalled();
	});
});

function warehouseTable(table: string, columns: string[]) {
	return { databaseType: 'duckdb', database: 'jaffle_shop', schema: 'main', table, columns };
}
