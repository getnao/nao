import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { inject } from 'vitest';

import * as sqliteSchema from '../../src/db/sqlite-schema';

/** Every test file gets its own instance because the module registry is reset per file. */
export const createInMemoryDb = () => openDatabase(':memory:');

/**
 * better-sqlite3 refuses async transaction callbacks, so this behaves like Bun's driver instead: a synchronous
 * callback is rolled back when it throws, an async one is committed at its first await.
 */
export const createInMemoryDbWithInlineTransactions = () => {
	const database = createInMemoryDb();
	return Object.assign(database, {
		transaction: (run: (tx: typeof database) => unknown) => {
			if (database.$client.inTransaction) {
				return run(database);
			}
			database.$client.exec('BEGIN');
			try {
				const result = run(database);
				database.$client.exec('COMMIT');
				return result;
			} catch (error) {
				database.$client.exec('ROLLBACK');
				throw error;
			}
		},
	});
};

type RawSqliteDatabase = { $client: { exec(sql: string): unknown } };

/** Makes every insert into `table` fail as a full disk would, until the returned function is called. */
export function failInsertsInto(database: RawSqliteDatabase, table: string): () => void {
	return failWritesTo(database, table, 'INSERT');
}

/** Makes every update of `table` fail as a full disk would, until the returned function is called. */
export function failUpdatesOf(database: RawSqliteDatabase, table: string): () => void {
	return failWritesTo(database, table, 'UPDATE');
}

function failWritesTo(database: RawSqliteDatabase, table: string, write: 'INSERT' | 'UPDATE'): () => void {
	const trigger = `fail_${write.toLowerCase()}s_of_${table}`;
	database.$client.exec(
		`CREATE TRIGGER ${trigger} BEFORE ${write} ON ${table} BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
	);
	return () => database.$client.exec(`DROP TRIGGER ${trigger}`);
}

let temporaryFileDb: { path: string; db: ReturnType<typeof openDatabase> } | undefined;

/** The test file's own database file, for code that opens a connection from `dbConfig.dbUrl` instead of `db`. */
export function getTemporaryFileDb() {
	if (!temporaryFileDb) {
		const path = join(mkdtempSync(join(tmpdir(), 'nao-test-db-')), 'app.sqlite');
		temporaryFileDb = { path, db: openDatabase(path) };
	}
	return temporaryFileDb;
}

export function removeTemporaryFileDb(): void {
	if (!temporaryFileDb) {
		return;
	}
	temporaryFileDb.db.$client.close();
	rmSync(join(temporaryFileDb.path, '..'), { recursive: true, force: true });
	temporaryFileDb = undefined;
}

function openDatabase(filename: string) {
	const sqlite = new Database(filename);
	for (const statement of inject('sqliteSchemaStatements')) {
		sqlite.exec(statement);
	}
	sqlite.exec(`INSERT INTO cloud_billing_policy (id) VALUES ('default')`);
	sqlite.pragma('foreign_keys = ON');

	return drizzle(sqlite, { schema: sqliteSchema });
}
