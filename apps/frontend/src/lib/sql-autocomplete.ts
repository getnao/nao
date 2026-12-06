export interface SqlCatalogTable {
	databaseType: string;
	database: string;
	schema: string;
	table: string;
	columns: string[];
}

export type SqlSuggestionKind = 'column' | 'table' | 'schema' | 'keyword' | 'function';

export interface SqlSuggestion {
	label: string;
	insertText: string;
	kind: SqlSuggestionKind;
	detail?: string;
}

export interface SqlCompletion {
	/** Offset where the word being completed starts. */
	from: number;
	suggestions: SqlSuggestion[];
	/** More candidates matched than were returned: ask again as the word grows. */
	isIncomplete: boolean;
}

export interface SqlStatement {
	start: number;
	end: number;
	text: string;
}

const MAX_SUGGESTIONS = 500;
const IDENTIFIER = '(?:[\\w$]+|"[^"]+"|`[^`]+`|\\[[^\\]]+\\])';
const TABLE_PATH = `${IDENTIFIER}(?:\\s*\\.\\s*${IDENTIFIER})*`;
const TABLE_WITH_ALIAS = `(${TABLE_PATH})(?:\\s+(?:as\\s+)?([\\w$]+))?`;
const BACKTICK_DIALECTS = new Set(['bigquery', 'mysql', 'databricks', 'starrocks']);

/**
 * What to offer at `offset`, computed from the text alone so it is instant: tables after FROM and JOIN,
 * the columns of the tables the statement reads, and what follows a `schema.` or `alias.` qualifier.
 * Null where a list would only be noise: inside a string or comment, or before any letter is typed.
 */
export function completeSql(
	sql: string,
	offset: number,
	tables: SqlCatalogTable[],
	{ isExplicit = false }: { isExplicit?: boolean } = {},
): SqlCompletion | null {
	const scan = scanSql(sql);
	if (scan.isLiteralAt(offset)) {
		return null;
	}
	const statement = statementAround(scan.code, offset);
	const before = scan.code.slice(statement.start, offset);
	const typed = new RegExp(`((?:${IDENTIFIER}\\.)*)([\\w$]*)$`).exec(before)!;
	const word = typed[2];
	const qualifier = splitPath(typed[1]);
	const statementCode = scan.code.slice(statement.start, statement.end);
	const references = findTableReferences(statementCode, tables);

	const candidates = findCandidates();
	if (candidates.length === 0) {
		return null;
	}
	return { from: offset - word.length, ...capSuggestions(candidates, word) };

	function findCandidates(): SqlSuggestion[] {
		const beforeWord = before.slice(0, before.length - word.length);
		if (qualifier.length > 0) {
			return completeQualified(qualifier, references, tables);
		}
		if (isTablePosition(beforeWord)) {
			return completeTables(findCommonTableExpressions(statementCode), tables);
		}
		if (isAliasPosition(beforeWord)) {
			return completeAfterTable(word);
		}
		return word || isExplicit ? completeExpression(references) : [];
	}
}

/**
 * The statement the cursor is in, without the whitespace around it. A cursor resting after the last
 * `;` belongs to the statement it just closed.
 */
export function findStatementAt(sql: string, offset: number): SqlStatement {
	const { code } = scanSql(sql);
	let statement = statementAround(code, offset);
	const isBlank = sql.slice(statement.start, statement.end).trim() === '';
	if (statement.start > 0 && (isBlank || offset === statement.start)) {
		statement = statementAround(code, statement.start - 1);
	}
	const text = sql.slice(statement.start, statement.end);
	const start = statement.start + (text.length - text.trimStart().length);
	return { start, end: start + text.trim().length, text: text.trim() };
}

export function qualifiedTableName(table: SqlCatalogTable): string {
	return `${quoteIdentifier(table.schema, table.databaseType)}.${quoteIdentifier(table.table, table.databaseType)}`;
}

/** Quotes a name that would not survive unquoted: special characters, a reserved word, or a case the dialect folds away. */
export function quoteIdentifier(name: string, databaseType: string): string {
	const isPlain =
		/^[A-Za-z_][\w$]*$/.test(name) &&
		!RESERVED_WORDS.has(name.toLowerCase()) &&
		(UNQUOTED_NAME_FOLDING.get(databaseType)?.(name) ?? name) === name;
	if (isPlain) {
		return name;
	}
	return BACKTICK_DIALECTS.has(databaseType) ? `\`${name}\`` : `"${name.replaceAll('"', '""')}"`;
}

interface TableReference {
	/** The alias when the statement gives one, the table name otherwise. */
	name: string;
	tables: SqlCatalogTable[];
}

function completeQualified(
	qualifier: string[],
	references: TableReference[],
	tables: SqlCatalogTable[],
): SqlSuggestion[] {
	const [first, second, third] = qualifier;
	if (qualifier.length === 1) {
		const referenced = references.filter((reference) => isSameName(reference.name, first));
		if (referenced.length > 0) {
			return columnSuggestions(referenced.flatMap((reference) => reference.tables));
		}
		const inSchema = tables.filter((table) => isSameName(table.schema, first));
		return inSchema.length > 0
			? inSchema.map((table) => tableSuggestion(table, quoteIdentifier(table.table, table.databaseType)))
			: schemaSuggestions(tables.filter((table) => isSameName(table.database, first)));
	}
	if (qualifier.length === 2) {
		const inTable = tables.filter((table) => isSameName(table.schema, first) && isSameName(table.table, second));
		return inTable.length > 0
			? columnSuggestions(inTable)
			: tables
					.filter((table) => isSameName(table.database, first) && isSameName(table.schema, second))
					.map((table) => tableSuggestion(table, quoteIdentifier(table.table, table.databaseType)));
	}
	return columnSuggestions(
		tables.filter(
			(table) =>
				isSameName(table.database, first) && isSameName(table.schema, second) && isSameName(table.table, third),
		),
	);
}

function completeTables(commonTableExpressions: string[], tables: SqlCatalogTable[]): SqlSuggestion[] {
	return [
		...commonTableExpressions.map((name) => ({ label: name, insertText: name, kind: 'table' as const })),
		...tables.map((table) => tableSuggestion(table, qualifiedTableName(table))),
		...schemaSuggestions(tables),
	];
}

/**
 * After a table comes its alias or the next clause. Only keywords starting with what is typed are offered,
 * from the second letter on, so that Enter after a short alias such as `o` starts a new line.
 */
function completeAfterTable(word: string): SqlSuggestion[] {
	if (word.length < 2) {
		return [];
	}
	return keywordSuggestions().filter((keyword) => keyword.label.toLowerCase().startsWith(word.toLowerCase()));
}

function completeExpression(references: TableReference[]): SqlSuggestion[] {
	return [
		...columnSuggestions(references.flatMap((reference) => reference.tables)),
		...references.map((reference) => ({
			label: reference.name,
			insertText: reference.name,
			kind: 'table' as const,
			detail: reference.tables[0].table,
		})),
		...keywordSuggestions(),
		...FUNCTIONS.map((name) => ({ label: name, insertText: name, kind: 'function' as const })),
	];
}

function keywordSuggestions(): SqlSuggestion[] {
	return KEYWORDS.map((keyword) => ({ label: keyword, insertText: keyword, kind: 'keyword' }));
}

function columnSuggestions(tables: SqlCatalogTable[]): SqlSuggestion[] {
	const suggestions = new Map<string, SqlSuggestion>();
	for (const table of tables) {
		for (const column of table.columns) {
			if (!suggestions.has(column)) {
				const insertText = quoteIdentifier(column, table.databaseType);
				suggestions.set(column, { label: column, insertText, kind: 'column', detail: table.table });
			}
		}
	}
	return [...suggestions.values()];
}

function tableSuggestion(table: SqlCatalogTable, insertText: string): SqlSuggestion {
	return { label: table.table, insertText, kind: 'table', detail: table.schema };
}

function schemaSuggestions(tables: SqlCatalogTable[]): SqlSuggestion[] {
	const schemas = new Map(tables.map((table) => [table.schema, table]));
	return [...schemas.values()].map((table) => ({
		label: table.schema,
		insertText: quoteIdentifier(table.schema, table.databaseType),
		kind: 'schema' as const,
		detail: table.database,
	}));
}

/** A long list is narrowed to the candidates holding the typed word, so the cap never hides a match. */
function capSuggestions(candidates: SqlSuggestion[], word: string) {
	if (candidates.length <= MAX_SUGGESTIONS) {
		return { suggestions: candidates, isIncomplete: false };
	}
	const needle = word.toLowerCase();
	const matching = candidates.filter((candidate) => candidate.label.toLowerCase().includes(needle));
	return { suggestions: matching.slice(0, MAX_SUGGESTIONS), isIncomplete: matching.length > MAX_SUGGESTIONS };
}

function isTablePosition(before: string): boolean {
	return new RegExp(`\\b(?:from|join|update|into|table)\\s+(?:${TABLE_WITH_ALIAS}\\s*,\\s*)*$`, 'i').test(before);
}

/** Where a name is being given rather than looked up: right after a table, or after AS. */
function isAliasPosition(before: string): boolean {
	const afterTable = `\\b(?:from|join|update|into)\\s+(?:${TABLE_WITH_ALIAS}\\s*,\\s*)*${TABLE_PATH}\\s+$`;
	return new RegExp(`${afterTable}|\\bas\\s+$`, 'i').test(before);
}

/** The catalog tables the statement reads, each under the name its columns are reached by. */
function findTableReferences(statement: string, tables: SqlCatalogTable[]): TableReference[] {
	const references: TableReference[] = [];
	const nextTable = new RegExp(`\\s*${TABLE_WITH_ALIAS}\\s*(,)?`, 'iy');
	for (const clause of statement.matchAll(/\b(?:from|join|update|into)\b/gi)) {
		nextTable.lastIndex = clause.index + clause[0].length;
		let hasNext = true;
		while (hasNext) {
			const match = nextTable.exec(statement);
			if (!match) {
				break;
			}
			const [, path, alias, comma] = match;
			const resolved = resolveTables(splitPath(path), tables);
			if (resolved.length > 0) {
				const isAlias = alias && !NOT_AN_ALIAS.has(alias.toLowerCase());
				references.push({ name: isAlias ? alias : resolved[0].table, tables: resolved });
			}
			hasNext = Boolean(comma);
		}
	}
	return references;
}

function findCommonTableExpressions(statement: string): string[] {
	return [...statement.matchAll(/\b([\w$]+)\s+as\s*\(/gi)].map((match) => match[1]);
}

/** A three-part name keeps to its database when the catalog knows it under that name. */
function resolveTables(path: string[], tables: SqlCatalogTable[]): SqlCatalogTable[] {
	const [table, schema, database] = [...path].reverse();
	const named = tables.filter(
		(candidate) => isSameName(candidate.table, table) && (!schema || isSameName(candidate.schema, schema)),
	);
	const inDatabase = database ? named.filter((candidate) => isSameName(candidate.database, database)) : [];
	return inDatabase.length > 0 ? inDatabase : named;
}

function splitPath(path: string): string[] {
	return (path.match(new RegExp(IDENTIFIER, 'g')) ?? []).map((part) => part.replace(/^["`[]|["`\]]$/g, ''));
}

function isSameName(left: string, right: string): boolean {
	return left.toLowerCase() === right.toLowerCase();
}

function statementAround(code: string, offset: number): { start: number; end: number } {
	const start = offset === 0 ? 0 : code.lastIndexOf(';', offset - 1) + 1;
	const end = code.indexOf(';', offset);
	return { start, end: end === -1 ? code.length : end };
}

/**
 * `code` is `sql` with its strings and comments blanked out, so that keywords and `;` found in it are real ones.
 * Quoted names stay readable, minus the `;` they may hold.
 */
function scanSql(sql: string): { code: string; isLiteralAt: (offset: number) => boolean } {
	const literals: { start: number; end: number; isOpenEnded: boolean }[] = [];
	const pattern = /'(?:[^']|'')*('?)|--[^\n]*|\/\*[\s\S]*?(\*\/|$)|"(?:[^"]|"")*"?|`(?:[^`\\]|``|\\[\s\S])*`?/g;
	const code = sql.replace(pattern, (literal, closingQuote: string | undefined, closingComment, start: number) => {
		if (literal.startsWith('"') || literal.startsWith('`')) {
			return literal.replaceAll(';', ' ');
		}
		const isOpenEnded = literal.startsWith('--') || closingQuote === '' || closingComment === '';
		literals.push({ start, end: start + literal.length, isOpenEnded });
		return literal.replace(/[^\n]/g, ' ');
	});
	return {
		code,
		isLiteralAt: (offset) =>
			literals.some(
				(literal) =>
					offset > literal.start && (offset < literal.end || (literal.isOpenEnded && offset === literal.end)),
			),
	};
}

const NOT_AN_ALIAS = new Set(
	'where on join left right inner outer full cross group order limit having union using natural window qualify set values select lateral offset fetch for except intersect pivot unpivot tablesample'.split(
		' ',
	),
);

const KEYWORDS = [
	...'SELECT FROM WHERE HAVING LIMIT OFFSET JOIN ON USING AS DISTINCT UNION EXCEPT INTERSECT WITH'.split(' '),
	...'CASE WHEN THEN ELSE END AND OR NOT IN IS NULL LIKE ILIKE BETWEEN EXISTS ASC DESC OVER'.split(' '),
	...'QUALIFY INTERVAL TRUE FALSE CURRENT_DATE CURRENT_TIMESTAMP'.split(' '),
	...['GROUP BY', 'ORDER BY', 'PARTITION BY', 'LEFT JOIN', 'RIGHT JOIN', 'INNER JOIN', 'FULL OUTER JOIN'],
	...['CROSS JOIN', 'UNION ALL', 'IS NOT NULL', 'NULLS FIRST', 'NULLS LAST'],
];

const RESERVED_WORDS = new Set([
	...NOT_AN_ALIAS,
	...KEYWORDS.flatMap((keyword) => keyword.toLowerCase().split(' ')),
	...'all any both check column create default foreign grant primary references table to unique user'.split(' '),
]);

/** How a dialect reads an unquoted name: `Orders` is `orders` to PostgreSQL and `ORDERS` to Snowflake. */
const UNQUOTED_NAME_FOLDING = new Map<string, (name: string) => string>([
	['postgres', (name) => name.toLowerCase()],
	['snowflake', (name) => name.toUpperCase()],
]);

const FUNCTIONS =
	'count sum avg min max coalesce nullif cast concat lower upper trim substring replace length round abs floor ceil greatest least date_trunc extract date_diff date_add row_number rank dense_rank lag lead first_value last_value string_agg array_agg'.split(
		' ',
	);
