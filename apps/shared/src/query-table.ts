import z from 'zod/v3';

import { sanitizeConditionalFormats } from './conditional-formatting';
import { formatCellValue, sortTableRows } from './story-table-utils';
import { displayChart } from './tools';

/** A table the answer shows from a query result, instead of copying its rows into a markdown table. */
export const QUERY_TABLE_TAG = 'query-table';
export const QUERY_TABLE_TAG_REGEX = new RegExp(
	`<${QUERY_TABLE_TAG}\\b[^>]*?/?>(?:\\s*</${QUERY_TABLE_TAG}\\s*>)?`,
	'g',
);
const QUERY_TABLE_LINE_PATTERN = new RegExp(
	`^\\s*(<${QUERY_TABLE_TAG}\\b[^>]*?/?>)(?:\\s*</${QUERY_TABLE_TAG}\\s*>)?\\s*$`,
);
export const CODE_FENCE_PATTERN = /^\s*(```|~~~)/;
const ATTRIBUTE_PATTERN = /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const LIST_SEPARATOR = ',';
const LABEL_SEPARATOR = ':';

export const TableColumnSchema = z.object({
	key: z.string(),
	label: z.string().optional(),
});

export const TableSortSchema = z.object({
	column: z.string(),
	direction: z.enum(['asc', 'desc']),
});

export const QueryTableSchema = displayChart.TableInputSchema.omit({ chart_type: true }).extend({
	query_id: z.string().trim().min(1),
	columns: z.array(TableColumnSchema).min(1).optional(),
	sort: TableSortSchema.optional(),
	limit: z.number().int().positive().optional(),
});

export type TableColumn = z.infer<typeof TableColumnSchema>;
export type TableSort = z.infer<typeof TableSortSchema>;
export type QueryTable = z.infer<typeof QueryTableSchema>;
export type TableLayout = Pick<QueryTable, 'columns' | 'sort' | 'limit'>;

type TableRow = Record<string, unknown>;

export interface QueryTableRows {
	columns: string[];
	columnLabels: Record<string, string>;
	rows: TableRow[];
}

/** The query table written alone on a line, or null when the line holds anything else. */
export function parseQueryTableLine(line: string): { tag: string; table: QueryTable } | null {
	const match = QUERY_TABLE_LINE_PATTERN.exec(line);
	if (!match) {
		return null;
	}
	const table = parseQueryTableTag(match[1]);
	return table ? { tag: match[0].trim(), table } : null;
}

export function parseQueryTableTag(tag: string): QueryTable | null {
	const attributes = readAttributes(tag);
	const queryId = attributes.query_id?.trim();
	if (!queryId) {
		return null;
	}
	return compact({
		query_id: queryId,
		title: attributes.title?.trim() || undefined,
		...parseTableLayoutAttributes(attributes),
		conditional_formats: parseFormats(attributes.formatting),
	});
}

/** The columns, sort and limit written as tag attributes, shared by the chat and story table tags. */
export function parseTableLayoutAttributes(attributes: Record<string, string | undefined>): TableLayout {
	return compact({
		columns: parseColumns(attributes.columns),
		sort: parseSort(attributes.sort),
		limit: parseLimit(attributes.limit),
	});
}

/** The attribute values of a table layout, unescaped, in the order tags write them. */
export function formatTableLayoutAttributes(layout: TableLayout): [string, string][] {
	const attributes: [string, string | undefined][] = [
		['columns', layout.columns?.map(formatColumn).join(`${LIST_SEPARATOR} `)],
		['sort', layout.sort && `${encodeListValue(layout.sort.column)}${LABEL_SEPARATOR}${layout.sort.direction}`],
		['limit', layout.limit?.toString()],
	];
	return attributes.filter((attribute): attribute is [string, string] => Boolean(attribute[1]));
}

export function formatQueryTableTag(table: QueryTable): string {
	const attributes: [string, string | undefined][] = [
		['query_id', table.query_id],
		['title', table.title],
		...formatTableLayoutAttributes(table),
		['formatting', hasFormats(table.conditional_formats) ? JSON.stringify(table.conditional_formats) : undefined],
	];
	const written = attributes
		.filter((attribute): attribute is [string, string] => Boolean(attribute[1]))
		.map(([name, value]) => `${name}="${encodeAttribute(value)}"`);
	return `<${QUERY_TABLE_TAG} ${written.join(' ')} />`;
}

/** The rows and headers a table layout shows. Columns the result no longer has are skipped. */
export function applyTableLayout(columns: string[], rows: TableRow[], layout: TableLayout): QueryTableRows {
	const available = new Set(columns);
	const shownColumns = (layout.columns ?? []).filter((column) => available.has(column.key));
	const columnLabels = Object.fromEntries(
		shownColumns.filter((column) => column.label).map((column) => [column.key, column.label as string]),
	);
	const sortedRows =
		layout.sort && available.has(layout.sort.column)
			? sortTableRows(rows, layout.sort.column, layout.sort.direction)
			: rows;
	return {
		columns: shownColumns.length > 0 ? shownColumns.map((column) => column.key) : columns,
		columnLabels,
		rows: layout.limit ? sortedRows.slice(0, layout.limit) : sortedRows,
	};
}

/** Replaces each query table written alone on a line, outside code fences, for outputs that cannot draw the tag. */
export function replaceQueryTableLines(text: string, render: (table: QueryTable) => string): string {
	let isInFence = false;
	return text
		.split('\n')
		.map((line) => {
			if (CODE_FENCE_PATTERN.test(line)) {
				isInFence = !isInFence;
			}
			const parsed = isInFence ? null : parseQueryTableLine(line);
			return parsed ? render(parsed.table) : line;
		})
		.join('\n');
}

/** The table as a markdown table, with its layout applied. */
export function queryTableToMarkdown(table: QueryTable, columns: string[], rows: TableRow[]): string {
	const shown = applyTableLayout(columns, rows, table);
	const headers = shown.columns.map((column) => shown.columnLabels[column] ?? column);
	const lines = [
		headers,
		headers.map(() => '---'),
		...shown.rows.map((row) => shown.columns.map((column) => formatMarkdownCell(row[column]))),
	].map((cells) => `| ${cells.map(escapeMarkdownCell).join(' | ')} |`);
	return [table.title ? `**${table.title}**` : null, lines.join('\n')].filter(Boolean).join('\n\n');
}

/** Swaps the first copy of a query table tag in a text, or returns null when the text does not hold it. */
export function replaceQueryTableTag(text: string, previousTag: string, nextTag: string): string | null {
	const offset = text.indexOf(previousTag);
	if (offset === -1) {
		return null;
	}
	return text.slice(0, offset) + nextTag + text.slice(offset + previousTag.length);
}

function formatMarkdownCell(value: unknown): string {
	return value === null || value === undefined ? '' : formatCellValue(value);
}

function escapeMarkdownCell(cell: string): string {
	return cell
		.replaceAll('\\', '\\\\')
		.replaceAll('|', '\\|')
		.replace(/[\r\n]+/g, ' ');
}

function readAttributes(tag: string): Record<string, string> {
	const attributes: Record<string, string> = {};
	for (const match of tag.matchAll(ATTRIBUTE_PATTERN)) {
		attributes[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? '');
	}
	return attributes;
}

function parseColumns(value: string | undefined): TableColumn[] | undefined {
	const columns = splitList(value).map((entry) => {
		const separatorOffset = entry.indexOf(LABEL_SEPARATOR);
		const key = decodeListValue(separatorOffset === -1 ? entry : entry.slice(0, separatorOffset)).trim();
		const label = separatorOffset === -1 ? '' : decodeListValue(entry.slice(separatorOffset + 1)).trim();
		return label ? { key, label } : { key };
	});
	const named = columns.filter((column) => column.key);
	return named.length > 0 ? named : undefined;
}

function parseSort(value: string | undefined): TableSort | undefined {
	const match = value ? /^(.+?)(?:\s*[:\s]\s*(asc|desc))?$/i.exec(value.trim()) : null;
	if (!match) {
		return undefined;
	}
	const direction = match[2]?.toLowerCase() === 'desc' ? 'desc' : 'asc';
	return { column: decodeListValue(match[1]).trim(), direction };
}

function parseLimit(value: string | undefined): number | undefined {
	const limit = Number(value);
	return Number.isInteger(limit) && limit > 0 ? limit : undefined;
}

function parseFormats(value: string | undefined): displayChart.ColumnConditionalFormats | undefined {
	if (!value) {
		return undefined;
	}
	try {
		const formats = sanitizeConditionalFormats(JSON.parse(value));
		return hasFormats(formats) ? formats : undefined;
	} catch {
		return undefined;
	}
}

function compact<T extends object>(value: T): T {
	return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

function hasFormats(formats: displayChart.ColumnConditionalFormats | undefined): boolean {
	return Boolean(formats && Object.keys(formats).length > 0);
}

function formatColumn(column: TableColumn): string {
	const key = encodeListValue(column.key);
	return column.label ? `${key}${LABEL_SEPARATOR}${encodeListValue(column.label)}` : key;
}

function splitList(value: string | undefined): string[] {
	return (value ?? '')
		.split(LIST_SEPARATOR)
		.map((entry) => entry.trim())
		.filter(Boolean);
}

function encodeListValue(value: string): string {
	return value.replaceAll('%', '%25').replaceAll(LIST_SEPARATOR, '%2C').replaceAll(LABEL_SEPARATOR, '%3A');
}

function decodeListValue(value: string): string {
	return value.replaceAll('%2C', LIST_SEPARATOR).replaceAll('%3A', LABEL_SEPARATOR).replaceAll('%25', '%');
}

function encodeAttribute(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('"', '&quot;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replace(/[\r\n]+/g, ' ');
}

function decodeEntities(value: string): string {
	return value
		.replaceAll('&quot;', '"')
		.replaceAll('&#39;', "'")
		.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>')
		.replaceAll('&amp;', '&');
}
