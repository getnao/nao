import type { CostLookupTuple } from '../queries/usage.queries';
import { runSandboxedPostgresQuery } from './app-db-sandbox';
import { getScopedViews } from './app-db-views';
import dbConfig, { Dialect } from './dbConfig';

export interface AppDbQueryResult {
	columns: string[];
	rows: Record<string, unknown>[];
}

/** One row per provider, model and credential, with its price per million tokens. */
const MODEL_COST_TABLE_DDL = `CREATE TEMP TABLE _model_cost (
	provider TEXT NOT NULL, model_id TEXT NOT NULL, llm_config_id TEXT NOT NULL,
	input_no_cache REAL NOT NULL, input_cache_read REAL NOT NULL, input_cache_write REAL NOT NULL, output REAL NOT NULL
)`;

/**
 * Runs untrusted SQL over the scoped views of one project. Neither engine relies on the SQL having been validated:
 * whatever the query says, the database it runs on has nothing else to give.
 */
export async function runScopedAppDbQuery(
	projectId: string,
	sql: string,
	modelCosts: readonly CostLookupTuple[] = [],
): Promise<AppDbQueryResult> {
	const rows =
		dbConfig.dialect === Dialect.Postgres
			? await runSandboxedPostgresQuery(projectId, sql, modelCosts)
			: await runSqlite(projectId, sql, modelCosts);
	return { columns: rows.length > 0 ? Object.keys(rows[0]) : [], rows };
}

interface SqliteConnection {
	exec(sql: string): unknown;
	prepare(sql: string): SqliteStatement;
	close(): void;
}

interface SqliteStatement {
	run(...params: unknown[]): unknown;
	all(): unknown[];
	/** Bun only. */
	columnNames?: string[];
	/** better-sqlite3 only. */
	reader?: boolean;
}

/**
 * SQLite has no permissions, so the query runs in a throwaway database that only holds the project's own rows. The app
 * database is detached before the query runs. Attaching it again takes a statement of its own, and the connection
 * only ever runs one.
 */
async function runSqlite(
	projectId: string,
	sql: string,
	modelCosts: readonly CostLookupTuple[],
): Promise<Record<string, unknown>[]> {
	const conn = await openEmptySqlite();
	try {
		conn.exec("ATTACH '' AS scoped");
		conn.prepare('ATTACH ? AS app').run(dbConfig.dbUrl);
		copyScopedViews(conn, projectId, sql, modelCosts);
		conn.exec('DETACH app');
		conn.exec('PRAGMA query_only = ON');
		const statement = conn.prepare(sql);
		if (!(statement.reader ?? (statement.columnNames ?? []).length > 0)) {
			throw new Error('Only a query that returns rows can run here.');
		}
		return statement.all() as Record<string, unknown>[];
	} finally {
		conn.close();
	}
}

/** Only copies the views and columns the query names: it could not read the others anyway. */
function copyScopedViews(
	conn: SqliteConnection,
	projectId: string,
	sql: string,
	modelCosts: readonly CostLookupTuple[],
): void {
	conn.exec('CREATE TEMP TABLE _scope (project_id TEXT NOT NULL)');
	conn.prepare('INSERT INTO _scope (project_id) VALUES (?)').run(projectId);
	conn.exec(MODEL_COST_TABLE_DDL);
	const insertModelCost = conn.prepare('INSERT INTO _model_cost VALUES (?, ?, ?, ?, ?, ?, ?)');
	for (const modelCost of modelCosts) {
		insertModelCost.run(...modelCost);
	}
	const lowerCaseSql = sql.toLowerCase();
	for (const { name, body, columns } of getScopedViews().filter((view) => lowerCaseSql.includes(view.name))) {
		conn.exec(`CREATE TABLE scoped.${name} AS SELECT ${namedColumns(lowerCaseSql, columns)} FROM (${body})`);
	}
	conn.exec('DROP TABLE _scope');
	conn.exec('DROP TABLE _model_cost');
}

/** `*` and `NATURAL JOIN` read columns without naming them. A table needs a column even when `count(*)` reads none. */
function namedColumns(lowerCaseSql: string, columns: string[]): string {
	const readsUnnamedColumns = /\*|\bnatural\b/.test(lowerCaseSql.replace(/\bcount\s*\(\s*\*\s*\)/g, ''));
	const named = readsUnnamedColumns ? columns : columns.filter((column) => lowerCaseSql.includes(column));
	return (named.length > 0 ? named : columns.slice(0, 1)).join(', ');
}

/**
 * Production runs under Bun (bun:sqlite); tests run under Node (better-sqlite3).
 * better-sqlite3's native binding does not load under Bun, so the driver is chosen by runtime.
 */
async function openEmptySqlite(): Promise<SqliteConnection> {
	if (typeof Bun !== 'undefined') {
		const { Database } = await import('bun:sqlite');
		return new Database(':memory:') as unknown as SqliteConnection;
	}
	const { default: Database } = await import('better-sqlite3');
	return new Database(':memory:') as unknown as SqliteConnection;
}
