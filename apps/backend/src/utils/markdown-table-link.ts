import {
	CODE_FENCE_PATTERN,
	formatQueryTableTag,
	type QueryTable,
	type TableColumn,
	type TableSort,
} from '@nao/shared/query-table';
import { formatColumnLabel, sortTableRows } from '@nao/shared/story-table-utils';

import type { QueryResult } from '../types/tools';

type Row = Record<string, unknown>;

interface MarkdownTable {
	headers: string[];
	rows: string[][];
}

interface RowOrder {
	rows: Row[];
	sort?: TableSort;
}

interface DisplayedNumber {
	value: number;
	precision: number;
}

const SEPARATOR_ROW_PATTERN = /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?$/;
const CITATION_PATTERN = /<citation-number\b[^>]*>([\s\S]*?)<\/citation-number\s*>/g;
const EMPHASIS_PATTERN = /^(\*\*|__|\*|_|`)(.+)\1$/;
const NULL_TEXTS = new Set(['', 'null', 'none', 'n/a', '-', '–', '—']);
const TRUE_TEXTS = new Set(['true', 'yes', '✓', '✔', '✅']);
const FALSE_TEXTS = new Set(['false', 'no', '✗', '✘', '❌']);
const NUMERIC_VALUE_PATTERN = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}(-\d{2})?/;
const CURRENCY_PATTERN = /[€$£¥₹]|\b(?:usd|eur|gbp|chf)\b/gi;
const MULTIPLIERS: Record<string, number> = { k: 1e3, m: 1e6, mm: 1e6, b: 1e9, bn: 1e9 };
const MIN_LINKED_CELLS = 2;

/**
 * The query table showing the same cells as a markdown table, written as a `<query-table>` tag, or null
 * when no query result holds every cell. Rounded numbers match; a row or column the result lacks does not.
 */
export function linkMarkdownTable(markdown: string, queryResults: Map<string, QueryResult>): string | null {
	const table = matchMarkdownTable(markdown, queryResults);
	return table && formatQueryTableTag(table);
}

/** Swaps every markdown table of a finished text that shows a query result, outside code fences. */
export function linkMarkdownTablesInText(
	text: string,
	queryResults: Map<string, QueryResult>,
	formatTable: (table: QueryTable) => string,
): string {
	const output: string[] = [];
	let tableLines: string[] = [];
	let isInFence = false;
	const flushTable = () => {
		const table = tableLines.length > 0 ? matchMarkdownTable(tableLines.join('\n'), queryResults) : null;
		output.push(...(table ? [formatTable(table)] : tableLines));
		tableLines = [];
	};

	for (const line of text.split('\n')) {
		if (!isInFence && line.trimStart().startsWith('|')) {
			tableLines.push(line);
			continue;
		}
		flushTable();
		if (CODE_FENCE_PATTERN.test(line)) {
			isInFence = !isInFence;
		}
		output.push(line);
	}
	flushTable();
	return output.join('\n');
}

/** The query result a markdown table shows, with the layout it shows it in, or null. */
export function matchMarkdownTable(markdown: string, queryResults: Map<string, QueryResult>): QueryTable | null {
	const table = parseMarkdownTable(markdown);
	if (!table || table.rows.length * table.headers.length < MIN_LINKED_CELLS) {
		return null;
	}

	for (const [queryId, result] of [...queryResults.entries()].reverse()) {
		const layout = result.accessDenied ? null : matchQueryResult(table, result);
		if (layout) {
			return { query_id: queryId, ...layout };
		}
	}
	return null;
}

function parseMarkdownTable(markdown: string): MarkdownTable | null {
	const lines = markdown
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean);
	if (lines.length < 3 || !SEPARATOR_ROW_PATTERN.test(lines[1])) {
		return null;
	}

	const headers = splitCells(lines[0]);
	const rows = lines.slice(2).map(splitCells);
	return rows.every((row) => row.length === headers.length) ? { headers, rows } : null;
}

function matchQueryResult(table: MarkdownTable, result: QueryResult): Omit<QueryTable, 'query_id'> | null {
	if (table.rows.length > result.data.length) {
		return null;
	}

	for (const order of listRowOrders(table, result)) {
		const shownRows = order.rows.slice(0, table.rows.length);
		const keys = matchColumns(table, shownRows, result.columns);
		if (keys) {
			return {
				columns: describeColumns(table.headers, keys, result.columns),
				sort: order.sort,
				limit: table.rows.length < result.data.length ? table.rows.length : undefined,
			};
		}
	}
	return null;
}

/**
 * The query order first, then the result sorted by each of its columns. A table showing every row in an
 * order of its own, such as statuses in lifecycle order, is lined up on its first column and shows in query order.
 */
function* listRowOrders(table: MarkdownTable, result: QueryResult): Generator<RowOrder> {
	yield { rows: result.data };
	for (const column of result.columns) {
		for (const direction of ['desc', 'asc'] as const) {
			yield { rows: sortTableRows(result.data, column, direction), sort: { column, direction } };
		}
	}
	if (table.rows.length !== result.data.length) {
		return;
	}
	for (const column of result.columns) {
		const rows = alignRows(
			table.rows.map((cells) => cells[0]),
			result.data,
			column,
		);
		if (rows) {
			yield { rows };
		}
	}
}

function alignRows(cells: string[], rows: Row[], column: string): Row[] | null {
	const unused = new Set(rows);
	const aligned: Row[] = [];
	for (const cell of cells) {
		const row = [...unused].find((candidate) => cellMatches(cell, candidate[column]));
		if (!row) {
			return null;
		}
		unused.delete(row);
		aligned.push(row);
	}
	return aligned;
}

function matchColumns(table: MarkdownTable, rows: Row[], columns: string[]): string[] | null {
	const used = new Set<string>();
	const keys: string[] = [];
	for (const [index, header] of table.headers.entries()) {
		const candidates = columns.filter(
			(column) =>
				!used.has(column) && table.rows.every((cells, row) => cellMatches(cells[index], rows[row][column])),
		);
		const key = candidates.find((column) => isHeaderOf(header, column)) ?? candidates[0];
		if (!key) {
			return null;
		}
		used.add(key);
		keys.push(key);
	}
	return keys;
}

/** Columns are only written when the table hides, moves or renames some of them. */
function describeColumns(headers: string[], keys: string[], columns: string[]): TableColumn[] | undefined {
	const described = keys.map((key, index) =>
		isHeaderOf(headers[index], key) ? { key } : { key, label: headers[index] },
	);
	const keepsEveryColumn = keys.length === columns.length && keys.every((key, index) => key === columns[index]);
	return keepsEveryColumn && described.every((column) => !column.label) ? undefined : described;
}

function isHeaderOf(header: string, column: string): boolean {
	const normalized = header.toLowerCase();
	return normalized === column.toLowerCase() || normalized === formatColumnLabel(column).toLowerCase();
}

function cellMatches(cell: string, value: unknown): boolean {
	const text = cell.toLowerCase();
	if (value === null || value === undefined) {
		return NULL_TEXTS.has(text);
	}
	if (typeof value === 'boolean') {
		return (value ? TRUE_TEXTS : FALSE_TEXTS).has(text);
	}
	if (typeof value === 'number' || (typeof value === 'string' && NUMERIC_VALUE_PATTERN.test(value.trim()))) {
		return numberMatches(text, Number(value));
	}
	const valueText = value instanceof Date ? value.toISOString() : String(value).trim();
	return normalizeText(valueText) === normalizeText(text) || dateMatches(text, valueText);
}

/** Labels often humanize values: return_pending shows as Return pending. */
function normalizeText(text: string): string {
	return text.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** A shown number matches the value it rounds or truncates; a percentage may show a ratio. */
function numberMatches(text: string, value: number): boolean {
	const isPercent = text.endsWith('%');
	return readDisplayedNumbers(text).some(
		(shown) =>
			isWithinPrecision(shown.value, shown.precision, value) ||
			(isPercent && isWithinPrecision(shown.value / 100, shown.precision / 100, value)),
	);
}

/** The shown number is the value rounded to its last digit, or the value with the next digits cut off. */
function isWithinPrecision(shown: number, precision: number, value: number): boolean {
	const tolerance = Math.abs(value) * 1e-9;
	const isRounded = Math.abs(shown - value) <= precision / 2 + tolerance;
	const truncatedPart = Math.abs(value) - Math.abs(shown);
	const isTruncated = shown * value >= 0 && truncatedPart >= -tolerance && truncatedPart < precision - tolerance;
	return isRounded || isTruncated;
}

/** A displayed number can read two ways when it uses a single separator, such as 1,234 or 1.234. */
function readDisplayedNumbers(text: string): DisplayedNumber[] {
	let rest = text.replace(CURRENCY_PATTERN, '').replace(/[\s']/g, '').replace(/%$/, '');
	const isNegative = /^\(.*\)$/.test(rest) || rest.startsWith('-') || rest.startsWith('−');
	rest = rest.replace(/^[(+\-−]+|\)$/g, '');

	const multiplierMatch = /([a-z]+)$/.exec(rest);
	const multiplier = multiplierMatch ? MULTIPLIERS[multiplierMatch[1]] : 1;
	if (!multiplier) {
		return [];
	}
	rest = multiplierMatch ? rest.slice(0, -multiplierMatch[1].length) : rest;
	if (!/^\d[\d.,]*$/.test(rest)) {
		return [];
	}

	return [
		{ decimal: '.', thousands: ',' },
		{ decimal: ',', thousands: '.' },
	].flatMap(({ decimal, thousands }) => {
		const [integer, fraction = '', extra] = rest.split(decimal);
		if (extra !== undefined || !/^\d*$/.test(fraction) || !isGroupedInteger(integer, thousands)) {
			return [];
		}
		const value = Number(`${integer.replaceAll(thousands, '')}.${fraction || '0'}`);
		const sign = isNegative ? -1 : 1;
		return Number.isFinite(value)
			? [{ value: sign * value * multiplier, precision: 10 ** -fraction.length * multiplier }]
			: [];
	});
}

function isGroupedInteger(integer: string, thousands: string): boolean {
	return /^\d+$/.test(integer) || new RegExp(`^\\d{1,3}(\\${thousands}\\d{3})+$`).test(integer);
}

function dateMatches(text: string, value: string): boolean {
	const valueDate = ISO_DATE_PATTERN.exec(value)?.[0];
	if (!valueDate) {
		return false;
	}
	if (ISO_DATE_PATTERN.test(text)) {
		return valueDate.startsWith(text) || text.startsWith(valueDate);
	}
	if (!/\b\d{4}\b/.test(text)) {
		return false;
	}
	const shown = new Date(text);
	if (Number.isNaN(shown.getTime())) {
		return false;
	}
	const [year, month, day = '01'] = valueDate.split('-');
	return (
		shown.getFullYear() === Number(year) &&
		shown.getMonth() + 1 === Number(month) &&
		shown.getDate() === Number(day)
	);
}

function splitCells(line: string): string[] {
	const inner = line.replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
	return inner.split(/(?<!\\)\|/).map(normalizeCell);
}

function normalizeCell(cell: string): string {
	let text = cell.replace(CITATION_PATTERN, '$1').replaceAll('\\|', '|').trim();
	for (let match = EMPHASIS_PATTERN.exec(text); match; match = EMPHASIS_PATTERN.exec(text)) {
		text = match[2].trim();
	}
	return text.replace(/\s+/g, ' ');
}
