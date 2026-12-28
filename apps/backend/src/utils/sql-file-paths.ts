import { isStoragePath, toStorageRelativePath } from './tools';

export interface RewrittenSql {
	sql: string;
	/** Paths inside the user's storage space the query asks for, in the order they appear. */
	storagePaths: string[];
}

export interface SqlFilePathAccess {
	paths: string[];
	hasUnknownPath: boolean;
}

const FILE_READER_CALL =
	/\b(?:read_(?:blob|csv(?:_auto)?|json(?:_auto|_objects)?|ndjson(?:_auto|_objects)?|parquet|text|xlsx))\s*\(/gi;
const FILE_PATH_MARKER = '__nao_file_path__';
const EMPTY_LITERAL = "''";
const REMOTE_URL = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Rewrites the virtual paths in a query's string literals to the real paths DuckDB has to open.
 * A project path may stand for several files, so that a glob can become the list of its matches.
 *
 * Only literals naming a file are touched. Security does not rest on this being exhaustive —
 * DuckDB is confined to an allowlist of files and directories, so a literal this misses fails to
 * open rather than reaching somewhere it should not.
 */
export const rewriteFileLiterals = (
	sql: string,
	toRealStoragePath: (relativePath: string) => string,
	toRealProjectPaths: (projectPath: string, isWholePath: boolean) => string[] = (projectPath) => [projectPath],
): RewrittenSql => {
	const storagePaths: string[] = [];

	const rewritten = mapStringLiterals(sql, (literal, beforeLiteral, afterLiteral) => {
		const position = filePathPosition(beforeLiteral);
		if (!position) {
			return quoteLiteral(literal);
		}
		if (isProjectFileLiteral(literal)) {
			const paths = toRealProjectPaths(literal, isEndOfItem(afterLiteral)).map(quoteLiteral);
			return position === 'argument' && paths.length > 1 ? `[${paths.join(', ')}]` : paths.join(', ');
		}
		if (!isStoragePath(literal)) {
			return quoteLiteral(literal);
		}

		const relativePath = toStorageRelativePath(literal);
		if (relativePath === '') {
			throw new Error(
				`'${literal}' is the root of your saved files, not a file. Name the file you want, e.g. '/home/uploads/sales.csv'.`,
			);
		}

		storagePaths.push(relativePath);
		return quoteLiteral(toRealStoragePath(relativePath));
	});

	return { sql: rewritten, storagePaths };
};

/** The saved files a query asks for, as paths inside the user's storage space. */
export const storagePathsIn = (sql: string): string[] => {
	return rewriteFileLiterals(sql, (relativePath) => relativePath).storagePaths;
};

/** Neither a saved file nor a remote URL: what is left can only name a file of the project. */
export const isProjectFileLiteral = (literal: string): boolean => {
	return !isStoragePath(literal) && !REMOTE_URL.test(literal);
};

export const filePathAccessIn = (sql: string): SqlFilePathAccess => {
	const paths: string[] = [];
	const masked = mapStringLiterals(sql, (literal, beforeLiteral) => {
		if (!filePathPosition(beforeLiteral)) {
			return EMPTY_LITERAL;
		}
		paths.push(literal);
		return quoteLiteral(FILE_PATH_MARKER);
	});
	const withoutComments = stripSqlComments(masked);
	const calls = [...withoutComments.matchAll(FILE_READER_CALL)];

	return {
		paths,
		hasUnknownPath: calls.some((call) => !hasKnownFilePathArgument(withoutComments, call)),
	};
};

/**
 * The query-result tables a query asks for, by the id they are named after. Literals are ignored so
 * that an id appearing inside a file path is not mistaken for a table.
 */
export const referencedQueryIds = (sql: string): string[] => {
	const withoutLiterals = mapStringLiterals(sql, () => EMPTY_LITERAL);
	const withoutComments = stripSqlComments(withoutLiterals);
	return [...new Set(withoutComments.match(/\bquery_[A-Za-z0-9_]+/g) ?? [])];
};

/**
 * Replaces each single-quoted literal with the SQL `map` returns for it, honouring the
 * doubled-quote escape. Dollar-quoted strings are left alone: they are vanishingly rare in a path
 * argument, and leaving one is the safe failure.
 */
const mapStringLiterals = (
	sql: string,
	map: (literal: string, beforeLiteral: string, afterLiteral: string) => string,
): string => {
	let result = '';
	let index = 0;

	while (index < sql.length) {
		const character = sql[index]!;
		const next = sql[index + 1];

		if (character === '-' && next === '-') {
			const end = sql.indexOf('\n', index + 2);
			const endIndex = end === -1 ? sql.length : end;
			result += sql.slice(index, endIndex);
			index = endIndex;
			continue;
		}

		if (character === '/' && next === '*') {
			const close = sql.indexOf('*/', index + 2);
			const endIndex = close === -1 ? sql.length : close + 2;
			result += sql.slice(index, endIndex);
			index = endIndex;
			continue;
		}

		if (character !== "'") {
			result += character;
			index += 1;
			continue;
		}

		const literal = readLiteral(sql, index);
		if (!literal) {
			// Unterminated quote: hand the rest back untouched and let the parser complain.
			result += sql.slice(index);
			break;
		}

		result += map(literal.value, result, sql.slice(literal.endIndex));
		index = literal.endIndex;
	}

	return result;
};

/** Whether a literal is a file reader's path argument itself, an item of its list of paths, or neither. */
const filePathPosition = (beforeLiteral: string): 'argument' | 'list-item' | null => {
	const withoutLiterals = mapStringLiterals(beforeLiteral, () => EMPTY_LITERAL);
	const withoutComments = stripSqlComments(withoutLiterals);
	const calls = [...withoutComments.matchAll(FILE_READER_CALL)];
	const latest = calls.at(-1);
	if (latest?.index === undefined) {
		return null;
	}

	const afterOpenParen = withoutComments.slice(latest.index + latest[0].length);
	const structure = afterOpenParen.replaceAll("''", '');
	if (/^\s*$/.test(structure)) {
		return 'argument';
	}
	return /^\s*\[\s*(?:,\s*)*$/.test(structure) ? 'list-item' : null;
};

/** Whether a literal is a whole argument or list item, rather than part of a computed one. */
const isEndOfItem = (afterLiteral: string): boolean => {
	return /^\s*[,)\]]/.test(stripSqlComments(afterLiteral));
};

const hasKnownFilePathArgument = (sql: string, call: RegExpMatchArray): boolean => {
	if (call.index === undefined) {
		return false;
	}
	const argument = sql.slice(call.index + call[0].length);
	const marker = `'${FILE_PATH_MARKER}'`;
	if (new RegExp(`^\\s*${marker}\\s*(?=[,)])`).test(argument)) {
		return true;
	}
	const array = argument.match(/^\s*\[([^\]]*)\]\s*(?=[,)])/);
	return (
		array !== null && array[1]!.split(',').every((item) => item.trim() === marker) && array[1]!.trim().length > 0
	);
};

const stripSqlComments = (sql: string): string => {
	return sql.replace(/--[^\r\n]*|\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\r\n]/g, ' '));
};

const readLiteral = (sql: string, openIndex: number): { value: string; endIndex: number } | null => {
	let value = '';

	for (let index = openIndex + 1; index < sql.length; index += 1) {
		if (sql[index] !== "'") {
			value += sql[index];
			continue;
		}

		if (sql[index + 1] === "'") {
			value += "'";
			index += 1;
			continue;
		}

		return { value, endIndex: index + 1 };
	}

	return null;
};

const quoteLiteral = (value: string): string => {
	return `'${value.replaceAll("'", "''")}'`;
};
