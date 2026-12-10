import { describe, expect, it } from 'vitest';

import type { SqlCatalogTable } from '@/lib/sql-autocomplete';
import { completeSql, findStatementAt, qualifiedTableName } from '@/lib/sql-autocomplete';

const TABLES: SqlCatalogTable[] = [
	table('main', 'orders', ['order_id', 'customer_id', 'amount']),
	table('main', 'customers', ['customer_id', 'first name']),
	table('raw', 'events', ['event_id']),
];

describe('completeSql', () => {
	it.each([
		['tables after FROM', 'select * from |', ['orders', 'customers', 'events', 'main', 'raw']],
		['tables after JOIN', 'select * from main.orders o join cu|', ['orders', 'customers', 'events', 'main', 'raw']],
		['tables in a FROM list', 'select * from main.orders o, |', ['orders', 'customers', 'events', 'main', 'raw']],
		['the tables of a schema', 'select * from raw.|', ['events']],
		['the columns of an alias', 'select o.| from main.orders o', ['order_id', 'customer_id', 'amount']],
		['the columns of an unaliased table', 'select orders.a| from orders', ['order_id', 'customer_id', 'amount']],
		['the columns of a qualified table', 'select main.customers.| from x', ['customer_id', 'first name']],
		['the columns of a quoted table', 'select c.| from "main"."customers" as c', ['customer_id', 'first name']],
		['nothing after an unknown qualifier', 'select nope.| from main.orders', null],
		['nothing while a table alias is being named', 'select * from main.orders o|', null],
		['nothing while a column alias is being named', 'select count(*) as n| from main.orders', null],
		['the clauses that can follow a table', 'select * from main.orders gr|', ['GROUP BY']],
		['nothing before a letter is typed', 'select * from main.orders where |', null],
		['nothing inside a string', "select * from main.orders where status = 'fr|", null],
		['nothing inside a comment', 'select 1 -- from |', null],
	])('offers %s', (_, sql, expected) => {
		expect(labelsAt(sql)).toEqual(expected);
	});

	it('offers the columns of the tables the statement reads, then its aliases, keywords and functions', () => {
		const labels = labelsAt('select a| from main.orders o join main.customers c on true');

		expect(labels?.slice(0, 6)).toEqual(['order_id', 'customer_id', 'amount', 'first name', 'o', 'c']);
		expect(labels).toEqual(expect.arrayContaining(['GROUP BY', 'coalesce']));
	});

	it('reads a three-part table name in its own database when the catalog has it there', () => {
		const archived = { ...table('main', 'orders', ['archived_at']), database: 'archive' };
		const labels = (sql: string) => {
			const { text, offset } = withCursor(sql);
			return completeSql(text, offset, [...TABLES, archived])?.suggestions.map(({ label }) => label);
		};

		expect(labels('select o.| from archive.main.orders o')).toEqual(['archived_at']);
		expect(labels('select o.| from elsewhere.main.orders o')).toEqual([
			'order_id',
			'customer_id',
			'amount',
			'archived_at',
		]);
	});

	it('only reads the tables of the statement the cursor is in', () => {
		expect(labelsAt('select * from raw.events; select o| from main.customers')).not.toContain('event_id');
	});

	it('offers the common table expressions of the statement as tables', () => {
		expect(labelsAt('with paid as (select 1) select * from |')?.[0]).toBe('paid');
	});

	it('lists the expression candidates on an explicit request with no letter typed', () => {
		const completion = completeSql('select  from main.orders', 7, TABLES, { isExplicit: true });

		expect(completion?.suggestions[0].label).toBe('order_id');
	});

	it('replaces the word being typed and quotes names that need it', () => {
		const completion = completeSql('select fir from main.customers', 10, TABLES);

		expect(completion?.from).toBe(7);
		expect(completion?.suggestions.find((suggestion) => suggestion.label === 'first name')?.insertText).toBe(
			'"first name"',
		);
	});

	it('narrows a list over the cap to the candidates holding the typed word', () => {
		const manyTables = Array.from({ length: 600 }, (_, index) => table('main', `table_${index}`, []));

		const completion = completeSql('select * from table_59', 22, manyTables);

		expect(completion?.suggestions.map((suggestion) => suggestion.label)).toEqual([
			'table_59',
			...Array.from({ length: 10 }, (_, index) => `table_59${index}`),
		]);
		expect(completion?.isIncomplete).toBe(false);
	});
});

describe('findStatementAt', () => {
	it.each([
		['the only statement', 'select 1|', 'select 1'],
		['the statement under the cursor', 'select 1;\n\nselect| 2;\nselect 3', 'select 2'],
		['the statement the cursor just closed', 'select 1;|\nselect 2', 'select 1'],
		['the last statement from the end of the text', 'select 1;\nselect 2;\n|', 'select 2'],
		['a statement holding a semicolon in a string', "select ';' as a|; select 2", "select ';' as a"],
		['a statement holding a semicolon in a comment', 'select 1 -- a; b\n+ 2|', 'select 1 -- a; b\n+ 2'],
		[
			'a statement holding a semicolon in a quoted name',
			'select "a;b", `c;d`| from t; select 2',
			'select "a;b", `c;d` from t',
		],
		[
			'a statement holding an escaped backtick in a quoted name',
			'select `a``;b`, `c\\`;d`|; select 2',
			'select `a``;b`, `c\\`;d`',
		],
	])('finds %s', (_, sql, expected) => {
		const { text, offset } = withCursor(sql);

		const statement = findStatementAt(text, offset);

		expect(statement.text).toBe(expected);
		expect(text.slice(statement.start, statement.end)).toBe(expected);
	});
});

describe('qualifiedTableName', () => {
	it.each([
		['a name with a space on duckdb', 'duckdb', 'my table', 'main."my table"'],
		['a name with a space on bigquery', 'bigquery', 'my table', 'main.`my table`'],
		['a reserved word', 'duckdb', 'order', 'main."order"'],
		['a mixed-case name on postgres', 'postgres', 'Orders', 'main."Orders"'],
		['a name that is not upper case on snowflake', 'snowflake', 'Orders', '"main"."Orders"'],
		['no upper-case name on snowflake', 'snowflake', 'ORDERS', '"main".ORDERS'],
		['no mixed-case name on a dialect that keeps the case', 'bigquery', 'Orders', 'main.Orders'],
	])('quotes %s', (_, databaseType, name, expected) => {
		expect(qualifiedTableName({ ...table('main', name, []), databaseType })).toBe(expected);
	});
});

function table(schema: string, name: string, columns: string[]): SqlCatalogTable {
	return { databaseType: 'duckdb', database: 'jaffle_shop', schema, table: name, columns };
}

function labelsAt(sql: string): string[] | null {
	const { text, offset } = withCursor(sql);
	return completeSql(text, offset, TABLES)?.suggestions.map((suggestion) => suggestion.label) ?? null;
}

function withCursor(sql: string): { text: string; offset: number } {
	return { text: sql.replace('|', ''), offset: sql.indexOf('|') };
}
