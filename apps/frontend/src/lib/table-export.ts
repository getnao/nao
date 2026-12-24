import { formatCellValue } from '@nao/shared/story-table-utils';
import type { DateFormatSettings } from '@nao/shared/date';
import type { StoryFrameMessage } from '@nao/shared/story-app';
import type { Cell, Row } from 'write-excel-file/universal';
import { triggerDownload } from '@/lib/download';

type TableRow = Record<string, unknown>;

const MAX_EXPORT_FILENAME_LENGTH = 100;

const neutralizeFormula = (value: string, preserveNegativeNumericValue = false) =>
	/^[=+\-@\t\r]/.test(value) && !(preserveNegativeNumericValue && value.startsWith('-')) ? `'${value}` : value;

const escapeCsvCell = (value: string, preserveNegativeNumericValue = false) => {
	const safe = neutralizeFormula(value, preserveNegativeNumericValue);
	return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

function getColumnLabel(column: string, columnLabels?: Record<string, string>): string {
	return columnLabels && Object.hasOwn(columnLabels, column) ? columnLabels[column] : column;
}

export function tableToCsv(
	columns: string[],
	rows: TableRow[],
	dateFormat: DateFormatSettings | null,
	columnLabels?: Record<string, string>,
): string {
	return [
		columns.map((column) => escapeCsvCell(getColumnLabel(column, columnLabels))).join(','),
		...rows.map((row) =>
			columns
				.map((column) => {
					const value = row[column];
					return escapeCsvCell(formatCellValue(value, dateFormat), isNegativeNumber(value));
				})
				.join(','),
		),
	].join('\n');
}

export function tableToTsv(
	columns: string[],
	rows: TableRow[],
	dateFormat: DateFormatSettings | null,
	columnLabels?: Record<string, string>,
): string {
	const clean = (value: string, preserveNegativeNumericValue = false) =>
		neutralizeFormula(value, preserveNegativeNumericValue).replace(/\r\n|[\t\r\n]/g, ' ');
	return [
		columns.map((column) => clean(getColumnLabel(column, columnLabels))).join('\t'),
		...rows.map((row) =>
			columns
				.map((column) => {
					const value = row[column];
					return clean(formatCellValue(value, dateFormat), isNegativeNumber(value));
				})
				.join('\t'),
		),
	].join('\n');
}

function isNegativeNumber(value: unknown): boolean {
	return typeof value === 'number' && Number.isFinite(value) && value < 0;
}

async function tableToXlsxBlob(
	columns: string[],
	rows: TableRow[],
	dateFormat: DateFormatSettings | null,
	columnLabels?: Record<string, string>,
): Promise<Blob> {
	const { default: writeXlsxFile } = await import('write-excel-file/universal');
	const header: Row = columns.map((column) => ({ value: getColumnLabel(column, columnLabels), fontWeight: 'bold' }));
	const body: Row[] = rows.map((row) => columns.map((column) => toXlsxCell(row[column], dateFormat)));
	return writeXlsxFile([header, ...body]).toBlob();
}

function toXlsxCell(value: unknown, dateFormat: DateFormatSettings | null): Cell {
	if (value === null || value === undefined) {
		return null;
	}
	if (typeof value === 'number') {
		return Number.isFinite(value) ? { type: Number, value } : null;
	}
	if (typeof value === 'boolean') {
		return { type: Boolean, value };
	}
	return { type: String, value: formatCellValue(value, dateFormat) };
}

export function downloadCsv(filename: string, csv: string): void {
	triggerDownload(filename, new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
}

export async function downloadXlsx(
	filename: string,
	columns: string[],
	rows: TableRow[],
	dateFormat: DateFormatSettings | null,
	columnLabels?: Record<string, string>,
): Promise<void> {
	triggerDownload(filename, await tableToXlsxBlob(columns, rows, dateFormat, columnLabels));
}

/** Downloads a table a story asked to export, under a filename the story cannot use to escape the download folder. */
export function exportStoryTable(
	{ format, filename, columns, columnLabels, rows }: Extract<StoryFrameMessage, { type: 'nao-story:export-table' }>,
	dateFormat: DateFormatSettings | null,
): void {
	const safeName = toSafeFilename(filename);
	if (format === 'csv') {
		downloadCsv(`${safeName}.csv`, tableToCsv(columns, rows, dateFormat, columnLabels));
	} else {
		void downloadXlsx(`${safeName}.xlsx`, columns, rows, dateFormat, columnLabels);
	}
}

function toSafeFilename(name: string): string {
	const safe = name
		.replace(/[^\p{L}\p{N} ._-]+/gu, '_')
		.replace(/^[.\s]+/, '')
		.slice(0, MAX_EXPORT_FILENAME_LENGTH)
		.trim();
	return safe || 'table';
}
