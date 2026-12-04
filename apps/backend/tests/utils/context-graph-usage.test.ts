import { describe, expect, it } from 'vitest';

import type { ContextToolCall } from '../../src/queries/context-file-reads.queries';
import { buildContextGraph } from '../../src/utils/context-graph';
import { countContextGraphUsage, findQueriedTables, withQueriedTables } from '../../src/utils/context-graph-usage';

const TABLE_FOLDER = 'databases/type=bigquery/database=prod/schema=silver/table=orders';

const graph = buildContextGraph({
	files: ['RULES.md', 'docs/crm.md', 'agent/skills/mau.md', `${TABLE_FOLDER}/columns.md`],
	texts: new Map([
		['RULES.md', 'see `docs/`'],
		['docs/crm.md', ''],
		['agent/skills/mau.md', '---\nname: monthly-active-users\n---'],
	]),
	hiddenFromAgent: new Set(),
});

function call(chatId: string, toolName: string, toolInput: unknown, toolOutput: unknown = null): ContextToolCall {
	return { chatId, toolName, toolInput, toolOutput };
}

describe('countContextGraphUsage', () => {
	it.each([
		{ toolCall: call('a', 'read', { file_path: '/docs/crm.md' }), node: 'file:/docs/crm.md', signal: 'read' },
		{ toolCall: call('a', 'read', { file_path: './RULES.md' }), node: 'file:/RULES.md', signal: 'read' },
		{
			toolCall: call('a', 'read', { file_path: `${TABLE_FOLDER}/columns.md` }),
			node: 'table:orders',
			signal: 'read',
		},
		{ toolCall: call('a', 'list', { path: '/docs' }), node: 'folder:/docs/', signal: 'list' },
		{
			toolCall: call(
				'a',
				'grep',
				{},
				JSON.stringify({ matches: [{ path: '/docs/crm.md' }, { path: '/docs/crm.md' }] }),
			),
			node: 'file:/docs/crm.md',
			signal: 'grep',
		},
		{
			toolCall: call('a', 'search', {}, { files: [{ path: 'RULES.md' }] }),
			node: 'file:/RULES.md',
			signal: 'search',
		},
		{
			toolCall: call('a', 'load_skill', { name: 'monthly-active-users' }),
			node: 'file:/agent/skills/mau.md',
			signal: 'skill',
		},
		{
			toolCall: call('a', 'execute_sql', { sql_query: 'select * from silver.orders' }),
			node: 'table:orders',
			signal: 'sql',
		},
	])('counts a $signal call on $node once', ({ toolCall, node, signal }) => {
		expect(countContextGraphUsage(graph, [toolCall]).get(node)).toEqual({ [signal]: 1, chats: 1 });
	});

	it('counts only the tables a query reads, not a table name in a string or a column', () => {
		const usage = countContextGraphUsage(graph, [
			call('a', 'execute_sql', { sql_query: "select 'orders' as label, orders_count from payments" }),
		]);

		expect(usage.get('table:orders')).toBeUndefined();
	});

	it('counts calls and the distinct chats they came from, and skips paths outside the graph', () => {
		const usage = countContextGraphUsage(graph, [
			call('a', 'read', { file_path: 'docs/crm.md' }),
			call('a', 'read', { file_path: 'docs/crm.md' }),
			call('b', 'grep', {}, { matches: [{ path: '/docs/crm.md' }] }),
			call('b', 'read', { file_path: '/stories/app.jsx' }),
		]);

		expect(usage.get('file:/docs/crm.md')).toEqual({ read: 2, grep: 1, chats: 2 });
		expect(usage.size).toBe(1);
	});

	it('counts the tables a query reads that the graph does not have, which then join it as nodes', () => {
		const usage = countContextGraphUsage(graph, [
			call('a', 'execute_sql', { sql_query: 'select * from ORDERS join raw.payments using (id)' }),
		]);

		expect([...usage.keys()]).toEqual(['table:orders', 'table:payments']);
		expect(withQueriedTables(graph, usage).nodes.at(-1)).toMatchObject({ id: 'table:payments', synced: false });
	});

	it('marks the views of nao’s database that admin mode queries', () => {
		const usage = countContextGraphUsage(graph, [
			call('a', 'execute_sql', { sql_query: 'select * from v_messages' }),
		]);

		expect(withQueriedTables(graph, usage).nodes.at(-1)).toMatchObject({ id: 'table:v_messages', appView: true });
	});

	it('leaves out the tables of queries on the local database, which reads files and earlier results', () => {
		const usage = countContextGraphUsage(graph, [
			call('a', 'execute_sql', { sql_query: 'select * from payments', database_id: 'duckdb_local' }),
		]);

		expect(usage.size).toBe(0);
	});
});

describe('findQueriedTables', () => {
	it.each([
		{
			sql: 'select * from `prod.silver.orders` o left join "Sales"."Customers" c on true',
			tables: ['orders', 'customers'],
		},
		{ sql: 'with recent as (select * from orders) select * from recent', tables: ['orders'] },
		{ sql: 'select extract(year from created_at), trim(both from name) from orders', tables: ['orders'] },
		{ sql: 'select * from unnest([1, 2]) join generate_series(1, 3) on true', tables: [] },
		{ sql: 'select * from information_schema.columns where a is distinct from b', tables: [] },
		{ sql: 'select * from query_3ed95f8f', tables: [] },
		{
			sql: 'select * from orders o, raw.payments as p, customers where o.id = p.id',
			tables: ['orders', 'payments', 'customers'],
		},
		{ sql: 'select * from events e, lateral flatten(input => e.tags) group by a, b', tables: ['events'] },
		{ sql: 'select g.n from projects, generate_series(1, 3) as g(n)', tables: ['projects'] },
		{ sql: 'select * from "table", "values"', tables: ['table', 'values'] },
	])('reads $tables from $sql', ({ sql, tables }) => {
		expect(findQueriedTables(sql)).toEqual(tables);
	});
});
