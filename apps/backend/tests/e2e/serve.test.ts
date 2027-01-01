import Database from 'better-sqlite3';
import { getTableColumns, getTableName, is, Table } from 'drizzle-orm';
import pg from 'pg';
import { expect, it } from 'vitest';

import * as pgSchema from '../../src/db/pg-schema';
import * as sqliteSchema from '../../src/db/sqlite-schema';
import { useE2eStack } from '../helpers/e2e-server';

const stack = useE2eStack();

it('migrates an empty database to the tables and columns of the Drizzle schema', async () => {
	const { databaseUrl } = stack.server;
	const isPostgres = databaseUrl.startsWith('postgres');

	const migrated = isPostgres ? await readPostgresColumns(databaseUrl) : readSqliteColumns(databaseUrl);

	expect(migrated).toEqual(schemaColumns(isPostgres ? pgSchema : sqliteSchema));
});

function schemaColumns(schema: Record<string, unknown>): Record<string, string[]> {
	const tables = Object.values(schema).filter((value): value is Table => is(value, Table));
	return sortedColumns(
		tables.flatMap((table) =>
			Object.values(getTableColumns(table)).map((column) => ({
				table: getTableName(table),
				column: column.name,
			})),
		),
	);
}

function readSqliteColumns(databaseUrl: string): Record<string, string[]> {
	const database = new Database(databaseUrl.slice('sqlite:'.length), { readonly: true });
	try {
		const rows = database
			.prepare(
				`SELECT m.name AS "table", p.name AS "column" FROM sqlite_master m JOIN pragma_table_info(m.name) p
				WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE '__drizzle%'`,
			)
			.all() as { table: string; column: string }[];
		return sortedColumns(rows);
	} finally {
		database.close();
	}
}

async function readPostgresColumns(databaseUrl: string): Promise<Record<string, string[]>> {
	const client = new pg.Client({ connectionString: databaseUrl });
	await client.connect();
	try {
		const { rows } = await client.query<{ table: string; column: string }>(
			`SELECT table_name AS "table", column_name AS "column" FROM information_schema.columns
			WHERE table_schema = 'public'`,
		);
		return sortedColumns(rows);
	} finally {
		await client.end();
	}
}

function sortedColumns(rows: { table: string; column: string }[]): Record<string, string[]> {
	const columns: Record<string, string[]> = {};
	for (const { table, column } of rows) {
		(columns[table] ??= []).push(column);
	}
	return Object.fromEntries(
		Object.entries(columns)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([table, names]) => [table, names.sort()]),
	);
}
