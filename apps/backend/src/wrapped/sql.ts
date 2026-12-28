const STRINGS_AND_COMMENTS = /'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g;
const FUNCTIONS_WITH_FROM =
	/\b(?:extract|substring|trim|position|overlay)\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/gi;
/** A name after from or join, unless a call follows it: `from generate_series(...)` or `join lateral (...)`. */
const TABLE_REFERENCE =
	/\b(?:from|join)\s+((?:[`"[]?[\w$-]+[`"\]]?\.){0,2}[`"[]?[\w$-]+[`"\]]?)(?![\w$.`"\]-]|\s*\()/gi;
const CTE_NAME = /(?:\bwith|,)\s*(?:recursive\s+)?([`"[]?\w+[`"\]]?)(?:\s+|\s*\([^()]*\)\s*)as\s*\(/gi;
const SNAKE_CASE_IDENTIFIER = /(?<![\w.$'"])((?:\w+\.)?([a-z][a-z0-9]*(?:_[a-z0-9]+)+))\b(?!\s*[.(])/g;
const ALIAS = /\bas\s+([a-z_]\w*)/g;
const NOT_COLUMNS = new Set(['date_trunc', 'current_date', 'current_timestamp', 'row_number', 'information_schema']);

/** Tables a query reads, by their last name part, without the CTEs it defines. */
export function extractTables(sql: string): string[] {
	const code = stripLiterals(sql);
	const cteNames = new Set([...code.matchAll(CTE_NAME)].map((match) => unquote(match[1]).toLowerCase()));
	const tables = [...code.matchAll(TABLE_REFERENCE)]
		.map((match) => lastNamePart(match[1]).toLowerCase())
		.filter((table) => !cteNames.has(table) && !NOT_COLUMNS.has(table) && !/^query_[a-f0-9]{8}$/.test(table));
	return [...new Set(tables)];
}

/** snake_case identifiers that are not tables, CTEs, aliases or functions: a cheap stand-in for the columns a query uses. */
export function extractColumns(sql: string): string[] {
	const code = stripLiterals(sql).toLowerCase().replace(TABLE_REFERENCE, ' ');
	const notColumns = new Set([
		...[...code.matchAll(CTE_NAME)].map((match) => unquote(match[1])),
		...[...code.matchAll(ALIAS)].map((match) => match[1]),
	]);
	const columns = [...code.matchAll(SNAKE_CASE_IDENTIFIER)]
		.map((match) => match[2])
		.filter((column) => !notColumns.has(column) && !NOT_COLUMNS.has(column));
	return [...new Set(columns)];
}

function stripLiterals(sql: string): string {
	return sql.replace(STRINGS_AND_COMMENTS, ' ').replace(FUNCTIONS_WITH_FROM, ' ');
}

function lastNamePart(reference: string): string {
	return unquote(reference.split('.').at(-1) ?? reference);
}

function unquote(identifier: string): string {
	return identifier.replace(/^[`"[]|[`"\]]$/g, '');
}
