import { Block } from '../../lib/markdown';
import { truncateMiddle } from '../../utils/utils';

/**
 * Renders query rows as a markdown table, so each column name is written once instead of on every row.
 * `startIndex` controls the row number shown in the `#` column (1-based).
 */
export const QueryRows = ({
	rows,
	startIndex = 0,
	maxValueLength = DEFAULT_MAX_VALUE_LENGTH,
}: {
	rows: Record<string, unknown>[];
	startIndex?: number;
	maxValueLength?: number;
}) => {
	const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
	const lines = [
		toTableLine(['#', ...columns.map(escapeCell)]),
		toTableLine(['#', ...columns].map(() => '---')),
		...rows.map((row, i) =>
			toTableLine([
				String(startIndex + i + 1),
				...columns.map((column) =>
					column in row ? escapeCell(formatRowValue(row[column], maxValueLength)) : '',
				),
			]),
		),
	];
	return <Block separator={'\n'}>{lines}</Block>;
};

const DEFAULT_MAX_VALUE_LENGTH = 255;
export const TABLE_CELL_OVERHEAD = ' | '.length;

export const formatRowValue = (value: unknown, maxLength: number = DEFAULT_MAX_VALUE_LENGTH) => {
	const strValue = typeof value === 'object' ? JSON.stringify(value) : String(value);
	return truncateMiddle(strValue, maxLength);
};

function toTableLine(cells: string[]): string {
	return `| ${cells.join(' | ')} |`;
}

function escapeCell(value: string): string {
	return value.replace(/\|/g, '\\|').replace(/\r?\n/g, '\\n');
}
