import { describe, expect, it } from 'vitest';

import {
	addRowLimit,
	containsBlockedPassthroughCall,
	countSqlStatements,
	detectQueryRowLimit,
	findAmbiguousSqlSyntax,
	isReadOnlySqlQuery,
} from '../../src/utils/sql-filter';

describe('isReadOnlySqlQuery', () => {
	it.each([
		['allows a simple SELECT', 'SELECT * FROM users'],
		['allows a SELECT with WHERE clause', 'SELECT id, name FROM users WHERE active = true'],
		['allows a SELECT with JOIN', 'SELECT u.id, o.total FROM users u JOIN orders o ON u.id = o.user_id'],
		['allows a SELECT with subquery', 'SELECT * FROM (SELECT id FROM users) sub'],
		['allows a WITH (CTE) SELECT', 'WITH cte AS (SELECT id FROM users) SELECT * FROM cte'],
		[
			'allows a recursive CTE with a column list',
			'WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM t WHERE n < 5) SELECT n FROM t',
		],
		[
			'allows a CTE with a column list and a second plain CTE',
			'WITH a(x) AS (SELECT 1), b AS (SELECT 2) SELECT * FROM a JOIN b ON a.x = b.col',
		],
		[
			'allows multiple CTEs with column lists',
			'WITH a(x) AS (SELECT 1), b(y) AS (SELECT 2) SELECT * FROM a JOIN b ON a.x = b.y',
		],
		['allows a multi-statement batch of only SELECTs', 'SELECT 1; SELECT 2'],
		['allows comment markers inside a string', "SELECT '--' AS a, '/*' AS b FROM t"],
		['allows a quote inside a comment', "SELECT 1 -- it's fine\nFROM t"],
		['allows a semicolon inside a string', "SELECT * FROM t WHERE note = 'a; DROP TABLE t'"],
		['allows a doubled quote inside a string', "SELECT 'it''s' AS a"],
		['allows a column name containing dollar signs', 'SELECT amount$usd$ FROM t'],
		['allows a backslash that does not precede a quote', "SELECT regexp_matches(a, '\\d+') FROM t"],
	])('%s', async (_name, sql) => {
		expect(await isReadOnlySqlQuery(sql)).toBe(true);
	});

	it.each([
		['still blocks a DELETE behind a CTE with a column list', 'WITH t(n) AS (SELECT 1) DELETE FROM t'],
		[
			'still blocks a DELETE behind a column-list CTE with a second plain CTE',
			'WITH a(x) AS (SELECT 1), b AS (SELECT 2) DELETE FROM a',
		],
		[
			'blocks a data-modifying CTE inside a column-list CTE body',
			'WITH a(x) AS (DELETE FROM t RETURNING *) SELECT * FROM a',
		],
		[
			'blocks a data-modifying CTE inside a plain CTE body',
			'WITH cte AS (DELETE FROM users RETURNING *) SELECT * FROM cte',
		],
		['blocks an INSERT inside a CTE body', 'WITH cte AS (INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM cte'],
		[
			'blocks a data-modifying second CTE body alongside a read CTE',
			'WITH a(x) AS (SELECT 1), b AS (DELETE FROM t RETURNING *) SELECT * FROM a',
		],
		['blocks INSERT', "INSERT INTO users (name) VALUES ('alice')"],
		['blocks UPDATE', "UPDATE users SET name = 'bob' WHERE id = 1"],
		['blocks DELETE', 'DELETE FROM users WHERE id = 1'],
		['blocks DROP TABLE', 'DROP TABLE users'],
		['blocks CREATE TABLE', 'CREATE TABLE foo (id INT)'],
		['blocks TRUNCATE', 'TRUNCATE TABLE users'],
		['blocks a multi-statement batch containing a write', 'SELECT * FROM users; DELETE FROM users'],
		['blocks a write hidden behind a line comment marker in a string', "SELECT '--'; DROP TABLE users"],
		['blocks a write hidden behind block comment markers in strings', "SELECT '/*'; DROP TABLE users; SELECT '*/'"],
		['blocks a write after a line comment ended by a carriage return', 'SELECT 1 -- note\r; DROP TABLE users'],
		['blocks a write after a string ending in a backslash', "SELECT 'C:\\' AS p; DROP TABLE users"],
		['blocks a write after an escaped quote', "SELECT 'a\\'; DROP TABLE users; SELECT '' AS b"],
		['blocks a dollar-quoted string', "SELECT $$'$$; DROP TABLE users; --'"],
		['blocks a dollar quote with a non-ASCII tag', "SELECT $é$'$é$; DROP TABLE users; --'"],
		['blocks a dollar quote right after a number', "SELECT 1$$'$$; DROP TABLE users; --'"],
		['blocks a nested block comment', "SELECT 1 /*/*/ '*/ */; DROP TABLE users; --'"],
		['blocks an unterminated string', "SELECT 'abc"],
	])('%s', async (_name, sql) => {
		expect(await isReadOnlySqlQuery(sql)).toBe(false);
	});
});

describe('isReadOnlySqlQuery blocks catalog/server-passthrough functions', () => {
	const blockedFunctions = [
		'postgres_query',
		'postgres_execute',
		'postgres_scan',
		'postgres_scan_pushdown',
		'mysql_query',
		'mysql_execute',
		'sqlite_query',
		'sqlite_scan',
		'json_execute_serialized_sql',
	];

	it.each(blockedFunctions)('blocks a top-level call to %s', async (fn) => {
		expect(await isReadOnlySqlQuery(`SELECT * FROM ${fn}('conn', 'SELECT 1')`)).toBe(false);
	});

	it.each(blockedFunctions)('blocks %s reached through a CTE', async (fn) => {
		expect(
			await isReadOnlySqlQuery(`WITH leak AS (SELECT * FROM ${fn}('conn', 'SELECT 1')) SELECT * FROM leak`),
		).toBe(false);
	});

	it.each(blockedFunctions)('blocks %s reached through a subquery', async (fn) => {
		expect(await isReadOnlySqlQuery(`SELECT * FROM (SELECT * FROM ${fn}('conn', 'SELECT 1')) sub`)).toBe(false);
	});

	it.each([
		[
			'blocks the reported exploit payload against the DuckLake metadata catalog',
			"SELECT * FROM postgres_query('__ducklake_metadata_lake', 'SELECT rolname, rolpassword FROM pg_authid')",
		],
		[
			'blocks extra whitespace between the function name and the parenthesis',
			"SELECT * FROM postgres_query   ('conn', 'SELECT 1')",
		],
		['blocks mixed-case function names', "SELECT * FROM Postgres_Query('conn', 'SELECT 1')"],
		[
			'blocks a comment inserted between the function name and the parenthesis',
			"SELECT * FROM postgres_query/**/('conn', 'SELECT 1')",
		],
		['blocks a double-quoted function name', "SELECT * FROM \"postgres_query\"('conn', 'SELECT 1')"],
		[
			'blocks a call after a comment marker inside a string',
			"SELECT '--' AS a, * FROM postgres_query('db', 'SELECT 1')",
		],
		[
			'blocks a call in SQL that cannot be scanned unambiguously',
			"SELECT 'C:\\', * FROM postgres_query('db', 'x')",
		],
	])('%s', async (_name, sql) => {
		expect(await isReadOnlySqlQuery(sql)).toBe(false);
		expect(containsBlockedPassthroughCall(sql)).toBe(true);
	});

	it.each([
		[
			'allows a column named after a blocked function with a suffix',
			'SELECT postgres_query_log_id FROM audit_events',
		],
		['allows a table named after a blocked function with a suffix', 'SELECT * FROM postgres_query_log'],
		[
			'allows a string literal that merely mentions a blocked function name',
			"SELECT * FROM events WHERE note = 'ran postgres_query(x) once'",
		],
	])('%s', async (_name, sql) => {
		expect(await isReadOnlySqlQuery(sql)).toBe(true);
	});
});

describe('findAmbiguousSqlSyntax', () => {
	it.each([
		["SELECT 'C:\\' AS p", 'backslash'],
		['SELECT $tag$x$tag$', 'Dollar-quoted'],
		['SELECT 1 /* a /* b */ c */', 'Nested'],
		['SELECT 1 /* open', 'unterminated block comment'],
		['SELECT "open', 'unterminated'],
	])('explains why %s is rejected', (sql, reason) => {
		expect(findAmbiguousSqlSyntax(sql)).toContain(reason);
	});

	it('returns null for SQL with plain strings and comments', () => {
		expect(findAmbiguousSqlSyntax("SELECT 'a--b', $1 FROM t -- note")).toBeNull();
	});
});

describe('detectQueryRowLimit', () => {
	it.each([
		['returns null when there is no limit', 'SELECT * FROM games', null],
		['detects a trailing LIMIT', 'SELECT * FROM games ORDER BY total_downloads DESC LIMIT 20', 20],
		['detects LIMIT regardless of case and whitespace', 'select * from games\n  limit   5', 5],
		['detects the count in MySQL "LIMIT offset, count" syntax', 'SELECT * FROM games LIMIT 40, 20', 20],
		['detects the count in "LIMIT count OFFSET n" syntax', 'SELECT * FROM games LIMIT 20 OFFSET 40', 20],
		['detects T-SQL TOP n', 'SELECT TOP 20 * FROM games', 20],
		['detects T-SQL TOP (n)', 'SELECT TOP (20) * FROM games', 20],
		['ignores TOP n PERCENT', 'SELECT TOP 10 PERCENT * FROM games', null],
		['detects FETCH FIRST n ROWS ONLY', 'SELECT * FROM games ORDER BY id FETCH FIRST 20 ROWS ONLY', 20],
		['ignores a LIMIT inside a subquery', 'SELECT count(*) FROM (SELECT id FROM games LIMIT 20) sub', null],
		[
			'detects the outer LIMIT when a subquery also has one',
			'SELECT * FROM (SELECT id FROM games LIMIT 100) sub LIMIT 20',
			20,
		],
		['ignores the word LIMIT inside a string literal', "SELECT * FROM games WHERE note = 'LIMIT 5'", null],
		['ignores the word LIMIT inside a comment', 'SELECT * FROM games -- LIMIT 5', null],
	])('%s', (_name, sql, expected) => {
		expect(detectQueryRowLimit(sql)).toBe(expected);
	});
});

describe('addRowLimit', () => {
	it.each([
		['appends the limit to a query', 'SELECT * FROM games', 'SELECT * FROM games\nLIMIT 10'],
		['keeps the terminator after the limit', 'SELECT * FROM games;\n', 'SELECT * FROM games\nLIMIT 10;\n'],
		[
			'puts the limit before a trailing comment',
			'SELECT * FROM games; -- note',
			'SELECT * FROM games\nLIMIT 10; -- note',
		],
		['limits a query that starts with a comment', '/* top */ WITH g AS (SELECT 1) SELECT * FROM g', undefined],
		['limits a query whose subquery has a limit', 'SELECT * FROM (SELECT 1 LIMIT 5) g', undefined],
		['ignores the word LIMIT in a quoted name', 'SELECT "limit" FROM games', undefined],
		['keeps a quoted table name that ends the query', 'SELECT * FROM "games"', undefined],
		[
			'keeps a string that ends the query',
			"SELECT * FROM games WHERE note = 'a; b' ; -- note",
			"SELECT * FROM games WHERE note = 'a; b'\nLIMIT 10 ; -- note",
		],
	])('%s', (_name, sql, expected) => {
		expect(addRowLimit(sql, 10)).toBe(expected ?? `${sql}\nLIMIT 10`);
	});

	it.each([
		['a query with LIMIT ALL', 'SELECT * FROM games LIMIT ALL'],
		['a query with a numeric limit', 'SELECT * FROM games LIMIT 5'],
		['a query with FETCH FIRST', 'SELECT * FROM games FETCH FIRST 5 ROWS ONLY'],
		['a query with TOP', 'SELECT TOP (5) * FROM games'],
		['several statements', 'SELECT 1; SELECT 2'],
		['a statement that is not a query', 'SHOW TABLES'],
		['SQL whose quoting cannot be read', "SELECT 'open FROM games"],
	])('leaves %s as written', (_name, sql) => {
		expect(addRowLimit(sql, 10)).toBeNull();
	});
});

describe('countSqlStatements', () => {
	it.each([
		['one statement with a terminator and a comment', 'SELECT 1; -- done', 1],
		['a semicolon inside a string or a quoted name', `SELECT ';' AS "a;b" FROM games`, 1],
		['two statements', 'SELECT 1;\nSELECT 2;', 2],
		['SQL whose quoting cannot be read', "SELECT 'open", null],
	])('counts %s', (_name, sql, expected) => {
		expect(countSqlStatements(sql)).toBe(expected);
	});
});
