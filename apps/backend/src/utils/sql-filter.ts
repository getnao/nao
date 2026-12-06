const WRITE_STATEMENT_RE =
	/^\s*(INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|TRUNCATE|REPLACE|MERGE|GRANT|REVOKE|RENAME|CALL|EXEC|EXECUTE|LOCK|UNLOCK)\b/i;
const SELECT_RE = /^\s*SELECT\b/i;
const WITH_RE = /^\s*WITH\b/i;

/**
 * DuckDB table/scalar functions that open a live connection to whatever server
 * a database extension (postgres, mysql, sqlite) or `json_execute_serialized_sql`
 * is attached to, and run arbitrary SQL there — including against catalogs like
 * DuckLake's Postgres metadata store that nao attaches internally and never
 * intends to expose. Because they are functions, a statement that calls them
 * still starts with SELECT/WITH and passes the read-only keyword check above,
 * so they need their own denylist. Matched case-insensitively; DuckDB itself
 * is case-insensitive about function names, and both plain and double-quoted
 * identifiers resolve to the same function.
 */
const BLOCKED_PASSTHROUGH_FUNCTIONS = [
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

const BLOCKED_PASSTHROUGH_RE = new RegExp(`(?<![\\w"])"?(${BLOCKED_PASSTHROUGH_FUNCTIONS.join('|')})"?\\s*\\(`, 'i');

const QUOTES = new Set(["'", '"', '`']);
const QUOTED_TEXT_MARK = '?';
const DOLLAR_QUOTE_RE = /\$(?:[A-Za-z_\P{ASCII}][\w\P{ASCII}]*)?\$/uy;
const NAME_START_RE = /[A-Za-z_\P{ASCII}]/u;
const NAME_RUN_RE = /[\w$\P{ASCII}]*/uy;
const LINE_END_RE = /[\r\n]/g;

type SqlSegment = { kind: 'code' | 'comment' | 'string' | 'quoted-identifier'; text: string };
type SqlScan = { segments: SqlSegment[] } | { ambiguity: string };

export async function isReadOnlySqlQuery(sql: string): Promise<boolean> {
	const scan = scanSql(sql);
	if ('ambiguity' in scan || hasBlockedPassthroughCall(scan.segments)) {
		return false;
	}
	const statements = splitStatements(scan.segments);
	if (statements.length === 0) {
		return false;
	}
	return statements.every(isStatementReadOnly);
}

/**
 * Rejects catalog/server-passthrough function calls independently of the
 * read-only check above, so callers can enforce it even when write SQL is
 * otherwise permitted. These functions do not write to the connected
 * database — they open a side channel to whatever server the postgres/mysql/
 * sqlite extension is attached to, including catalogs nao attaches
 * internally (e.g. DuckLake's Postgres metadata store) and never intends to
 * expose. Allowing writes to a user's own data was never meant to also grant
 * a passthrough into unrelated servers, so this check applies unconditionally.
 * SQL that cannot be scanned unambiguously counts as a call.
 */
export function containsBlockedPassthroughCall(sql: string): boolean {
	const scan = scanSql(sql);
	return 'ambiguity' in scan || hasBlockedPassthroughCall(scan.segments);
}

/**
 * Why the checks above cannot tell where this SQL's strings and comments end, or null when they can.
 * Both checks fail closed on such SQL, so callers surface this reason instead of a misleading one.
 */
export function findAmbiguousSqlSyntax(sql: string): string | null {
	const scan = scanSql(sql);
	return 'ambiguity' in scan ? scan.ambiguity : null;
}

function isStatementReadOnly(statement: string): boolean {
	const trimmed = statement.trim();
	if (!trimmed) {
		return true;
	}
	if (WRITE_STATEMENT_RE.test(trimmed)) {
		return false;
	}
	if (SELECT_RE.test(trimmed)) {
		return true;
	}
	if (WITH_RE.test(trimmed)) {
		const mainKeyword = getWithMainKeyword(trimmed);
		return mainKeyword === 'SELECT';
	}
	return false;
}

/**
 * Blanks comments and single-quoted strings, leaving double-quoted identifiers
 * intact: DuckDB accepts a double-quoted function name (e.g. `"postgres_query"(...)`)
 * as a call, so those must stay visible to the passthrough-function check.
 */
function hasBlockedPassthroughCall(segments: SqlSegment[]): boolean {
	const visible = segments.map((segment) =>
		segment.kind === 'comment' || segment.kind === 'string' ? blank(segment.text) : segment.text,
	);
	return BLOCKED_PASSTHROUGH_RE.test(visible.join(''));
}

/**
 * Detect a row-count limit applied by the outermost query (`LIMIT`, `TOP`,
 * or `FETCH FIRST ... ROWS`). Returns the maximum number of rows the query is
 * allowed to return, or `null` when no top-level limit is present.
 *
 * This is a heuristic used to warn the model that a result set may be truncated
 * by its own SQL — it deliberately ignores limits inside subqueries/CTEs.
 */
export function detectQueryRowLimit(sql: string): number | null {
	const masked = maskNonCode(sql);
	if (masked === null) {
		return null;
	}
	const topLevel = extractTopLevelSql(masked);

	const limitOffsetComma = /\bLIMIT\s+\d+\s*,\s*(\d+)/i.exec(topLevel);
	if (limitOffsetComma) {
		return Number.parseInt(limitOffsetComma[1], 10);
	}

	const limit = /\bLIMIT\s+(\d+)/i.exec(topLevel);
	if (limit) {
		return Number.parseInt(limit[1], 10);
	}

	const fetchFirst = /\bFETCH\s+(?:FIRST|NEXT)\s+(\d+)\s+ROWS?\b/i.exec(topLevel);
	if (fetchFirst) {
		return Number.parseInt(fetchFirst[1], 10);
	}

	// TOP keeps its row count inside its own parentheses (TOP (20)), so detect it
	// against the paren-preserving masked SQL. The `row_count >= applied_limit`
	// guard at render time prevents false warnings from limits in subqueries.
	const top = /\bTOP\s*\(?\s*(\d+)\s*\)?\s*(PERCENT)?/i.exec(masked);
	if (top && !top[2]) {
		return Number.parseInt(top[1], 10);
	}

	return null;
}

/**
 * `sql` with `LIMIT limit` added to its query, or null when the query is left as written: it is not a single
 * SELECT, it has a limit clause of its own (`LIMIT ALL` included), or its quoting cannot be read.
 * The limit goes before the terminator and the trailing comments, so `SELECT 1; -- note` stays one statement.
 */
export function addRowLimit(sql: string, limit: number): string | null {
	const masked = maskNonCode(sql, QUOTED_TEXT_MARK);
	if (masked === null) {
		return null;
	}
	const end = masked.replace(/[;\s]+$/, '').length;
	const query = masked.slice(0, end);
	const isUnlimitedQuery =
		/^\s*(?:SELECT|WITH)\b/i.test(query) &&
		!query.includes(';') &&
		!/\b(?:LIMIT|FETCH\s+(?:FIRST|NEXT))\b/i.test(extractTopLevelSql(query)) &&
		!/\bTOP\s*\(?\s*\d/i.test(query);
	return isUnlimitedQuery ? `${sql.slice(0, end)}\nLIMIT ${limit}${sql.slice(end)}` : null;
}

/** How many statements `sql` holds, empty ones aside. Null when its quoting cannot be read. */
export function countSqlStatements(sql: string): number | null {
	const scan = scanSql(sql);
	return 'ambiguity' in scan ? null : splitStatements(scan.segments).length;
}

/**
 * `sql` with its comments blanked out and its strings and quoted identifiers filled with `quotedFill`: a space
 * hides them, a mark keeps them part of the query when its end is looked for. Null when the quoting cannot be read.
 */
function maskNonCode(sql: string, quotedFill = ' '): string | null {
	const scan = scanSql(sql);
	if ('ambiguity' in scan) {
		return null;
	}
	return scan.segments
		.map((segment) => {
			if (segment.kind === 'code') {
				return segment.text;
			}
			return segment.kind === 'comment' ? blank(segment.text) : segment.text.replace(/[^\r\n]/g, quotedFill);
		})
		.join('');
}

/**
 * Replace everything inside parentheses with spaces so limit detection only
 * sees clauses that belong to the outermost query. Expects string literals to
 * already be masked.
 */
function extractTopLevelSql(sql: string): string {
	let result = '';
	let depth = 0;

	for (const ch of sql) {
		if (ch === '(') {
			depth++;
			result += ' ';
		} else if (ch === ')') {
			if (depth > 0) {
				depth--;
			}
			result += ' ';
		} else {
			result += depth === 0 ? ch : ' ';
		}
	}

	return result;
}

function splitStatements(segments: SqlSegment[]): string[] {
	const statements = [''];
	for (const segment of segments) {
		if (segment.kind === 'code') {
			const [first, ...rest] = segment.text.split(';');
			statements[statements.length - 1] += first;
			statements.push(...rest);
		} else {
			statements[statements.length - 1] += segment.kind === 'comment' ? ' ' : segment.text;
		}
	}
	return statements.filter((statement) => statement.trim());
}

/**
 * Splits SQL into code, comments and quoted text in one pass, so a comment marker inside a string stays text
 * and a quote inside a comment stays a comment. Syntax that SQL dialects read differently is reported as an
 * ambiguity rather than guessed, since a wrong guess about where a string ends hides the statements after it.
 */
function scanSql(sql: string): SqlScan {
	const segments: SqlSegment[] = [];
	let codeStart = 0;
	let position = 0;
	while (position < sql.length) {
		const segment = readNonCodeSegment(sql, position);
		if (!segment) {
			position = endOfCodeToken(sql, position);
			continue;
		}
		if ('ambiguity' in segment) {
			return segment;
		}
		segments.push({ kind: 'code', text: sql.slice(codeStart, position) }, segment);
		position += segment.text.length;
		codeStart = position;
	}
	segments.push({ kind: 'code', text: sql.slice(codeStart) });
	return { segments };
}

function readNonCodeSegment(sql: string, start: number): SqlSegment | { ambiguity: string } | null {
	const opener = sql.slice(start, start + 2);
	if (opener === '--') {
		return readLineComment(sql, start);
	}
	if (opener === '/*') {
		return readBlockComment(sql, start);
	}
	if (QUOTES.has(sql[start])) {
		return readQuoted(sql, start);
	}
	DOLLAR_QUOTE_RE.lastIndex = start;
	if (sql[start] === '$' && DOLLAR_QUOTE_RE.test(sql)) {
		return { ambiguity: 'Dollar-quoted strings ($$...$$) are not supported. Use single-quoted strings.' };
	}
	return null;
}

/**
 * PostgreSQL lets names contain `$` (`amount$usd$`), where it opens no dollar quote, so a whole name is skipped
 * at once. A digit is not a name start, so a dollar quote right after a number (`1$$...$$`) is still read.
 */
function endOfCodeToken(sql: string, start: number): number {
	if (!NAME_START_RE.test(sql[start])) {
		return start + 1;
	}
	NAME_RUN_RE.lastIndex = start;
	NAME_RUN_RE.test(sql);
	return NAME_RUN_RE.lastIndex;
}

function readLineComment(sql: string, start: number): SqlSegment {
	LINE_END_RE.lastIndex = start;
	const end = LINE_END_RE.exec(sql)?.index ?? sql.length;
	return { kind: 'comment', text: sql.slice(start, end) };
}

/** PostgreSQL nests block comments and DuckDB does not, so a nested opener is ambiguous. */
function readBlockComment(sql: string, start: number): SqlSegment | { ambiguity: string } {
	const end = sql.indexOf('*/', start + 2);
	if (end === -1) {
		return { ambiguity: 'The query has an unterminated block comment.' };
	}
	if (sql.slice(start + 1, end + 1).includes('/*')) {
		return { ambiguity: 'Nested block comments are not supported.' };
	}
	return { kind: 'comment', text: sql.slice(start, end + 2) };
}

/**
 * A backslash before a quote escapes it in MySQL, BigQuery and Snowflake but is a plain character in
 * PostgreSQL and DuckDB, where `'C:\'` is a complete string. Either reading can hide a statement.
 */
function readQuoted(sql: string, start: number): SqlSegment | { ambiguity: string } {
	const quote = sql[start];
	let position = start + 1;
	while (position < sql.length) {
		if (sql[position] === '\\' && sql[position + 1] === quote) {
			return {
				ambiguity: `A backslash before a ${quote} is read differently across SQL dialects. Remove the backslash; to put a quote inside a string, double it or use the other quote style.`,
			};
		}
		if (sql[position] === quote) {
			if (sql[position + 1] !== quote) {
				return { kind: quote === "'" ? 'string' : 'quoted-identifier', text: sql.slice(start, position + 1) };
			}
			position++;
		}
		position++;
	}
	return { ambiguity: `The query has an unterminated ${quote} quote.` };
}

function blank(text: string): string {
	return text.replace(/[^\r\n]/g, ' ');
}

/**
 * For `WITH ... AS (...) <operation>` statements, skip past all CTE
 * definitions (balanced parentheses) and return the main operation keyword.
 *
 * A write keyword at the start of a CTE body is returned as the statement's
 * keyword: data-modifying CTEs (`WITH cte AS (DELETE ... RETURNING *) SELECT ...`)
 * execute the write even though the outer statement is a SELECT.
 */
function getWithMainKeyword(sql: string): string | null {
	let pos = sql.search(/\bWITH\b/i);
	if (pos === -1) {
		return null;
	}
	pos += 4;

	const afterWith = sql.slice(pos).trimStart();
	if (/^RECURSIVE\b/i.test(afterWith)) {
		pos = sql.indexOf(afterWith) + 9;
	}

	let depth = 0;
	let quote: string | null = null;
	// Index just after the `(` that opened the current depth-0 group, so the
	// group's own first keyword (the CTE body's operation) can be classified.
	let groupStart = -1;

	while (pos < sql.length) {
		const ch = sql[pos];

		if (quote) {
			if (ch === quote && sql[pos - 1] !== '\\') {
				quote = null;
			}
			pos++;
			continue;
		}

		if (ch === "'" || ch === '"') {
			quote = ch;
		} else if (ch === '(') {
			if (depth === 0) {
				groupStart = pos + 1;
			}
			depth++;
		} else if (ch === ')') {
			depth--;
			if (depth === 0) {
				// The group that just closed is either a CTE column list (`(n)`,
				// not a statement) or a CTE body. A body that starts with a write
				// keyword performs that write, so classify it as the statement's
				// keyword instead of skipping over it.
				const firstWord = sql.slice(groupStart, pos).match(/^\s*(\w+)/);
				if (firstWord && WRITE_STATEMENT_RE.test(firstWord[1])) {
					return firstWord[1].toUpperCase();
				}
				const rest = sql.slice(pos + 1).trimStart();
				if (rest.startsWith(',')) {
					pos = sql.indexOf(',', pos + 1) + 1;
					continue;
				}
				// A CTE name with an explicit column list `WITH t(n) AS (...)` has
				// its `(n)` closed as a depth-0 group right before `AS`. Skip past
				// it so the keyword after the CTE body gets classified instead.
				if (/^AS\b/i.test(rest)) {
					pos++;
					continue;
				}
				const match = rest.match(/^(\w+)/);
				return match ? match[1].toUpperCase() : null;
			}
		}
		pos++;
	}

	return null;
}
