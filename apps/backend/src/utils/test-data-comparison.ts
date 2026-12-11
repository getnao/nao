import {
	DEFAULT_TEST_COMPARISON_TOLERANCES,
	type TestComparisonTolerances,
	type TestDataCell,
	type TestDataCellStatus,
	type TestDataDiff,
	type TestVerdict,
} from '../types/test-run';

type Cell = TestDataCell;
type ColumnKind = 'integer' | 'float' | 'other';

interface NormalizedTable {
	kinds: ColumnKind[];
	rows: Cell[][];
}

interface TestDataComparisonInput {
	/** Rows of the agent answer, or null when no answer could be extracted. */
	actual: Record<string, unknown>[] | null;
	expected: Record<string, unknown>[];
	expectedColumns: string[];
	error?: string | null;
}

const MAX_REPORTED_DIFFERENCES = 20;

const CURRENCY_PREFIX = /^([+-]?)\s*[$€£¥₹]/;
const WHITESPACE = /[\s\u00a0\u202f]/g;
const US_NUMBER = /^\d{1,3}(,\d{3})+(\.\d+)?$/;
const PLAIN_NUMBER = /^\d+(\.\d+)?$/;
const EU_NUMBER = /^[\d.]+,\d+$/;
const EU_THOUSANDS = /^\d{1,3}(\.\d{3})+$/;
const LEADING_ZERO = /^0\d/;
const UTC_TIMESTAMP = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(:\d{2})?(\.\d+)?)?\s*(?:Z|UTC|[+-]00:?00)?$/;
const OFFSET_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;
const SCIENTIFIC_NUMBER = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)[eE][+-]?\d+$/;
const ACCOUNTING_NUMBER = /^\((.+)\)$/;
const TRAILING_CURRENCY = /^(.+?)\s*[$€£¥₹]$/;
const PERCENTAGE = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))%$/;
const BOOLEAN_TEXT = /^(true|false)$/i;
const YEAR = /^\d{4}$/;
const QUARTER = /^(\d{4})-Q([1-4])$/i;
const ISO_WEEK = /^(\d{4})-W(\d{1,2})$/i;
const MONTH_NAME =
	/^(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})$/i;
const MIDNIGHT = '00:00:00';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;

/**
 * Compares the agent answer to the expected rows the way `nao test` always has: column order,
 * row order and display formatting are ignored, floats are rounded, then numbers are compared
 * within tolerances.
 */
export function compareTestData(
	{ actual, expected, expectedColumns, error }: TestDataComparisonInput,
	tolerances: TestComparisonTolerances = DEFAULT_TEST_COMPARISON_TOLERANCES,
): TestVerdict {
	if (actual === null) {
		return failed(error || 'no data returned', 'hard_failure');
	}
	const actualColumns = collectColumns(actual);
	const expectedDataColumns = collectColumns(expected);
	const actualIsEmpty = actual.length === 0;
	const expectedIsEmpty = expected.length === 0;
	if (actualIsEmpty && expectedIsEmpty) {
		return passed('both empty', 'strict');
	}
	if (actualIsEmpty) {
		return failed('actual is empty', 'hard_failure');
	}
	if (expectedIsEmpty) {
		return failed('expected is empty', 'hard_failure');
	}

	const columns = comparedColumns(expected, expectedColumns);
	const missingColumns = columns.filter((column) => !actualColumns.includes(column));
	if (missingColumns.length > 0) {
		return failed(`missing columns: ${missingColumns.join(', ')}`, 'hard_failure');
	}
	const missingExpectedColumns = columns.filter((column) => !expectedDataColumns.includes(column));
	if (missingExpectedColumns.length > 0) {
		return failed(`expected data is missing columns: ${missingExpectedColumns.join(', ')}`, 'hard_failure');
	}
	if (actual.length !== expected.length) {
		return failed(`row count: ${actual.length} vs ${expected.length}`, 'strict');
	}

	const sortedColumns = [...columns].sort();
	const { actualTable, expectedTable } = normalizeTables(actual, expected, sortedColumns, tolerances.decimals, false);

	if (areTablesEqual(actualTable, expectedTable)) {
		return passed('match', 'strict');
	}
	if (areTablesClose(actualTable, expectedTable, tolerances)) {
		return passed('match (approximate)', 'strict');
	}

	const normalized = normalizeTables(actual, expected, sortedColumns, tolerances.decimals, true);
	if (
		areTablesEqual(normalized.actualTable, normalized.expectedTable) ||
		areTablesClose(normalized.actualTable, normalized.expectedTable, tolerances)
	) {
		return passed('match (normalized)', 'normalized');
	}
	return {
		passed: false,
		message: 'values differ',
		comparison: describeDifferences(normalized.actualTable, normalized.expectedTable, sortedColumns),
		decidedBy: 'normalized',
	};
}

/**
 * Pairs the expected and actual rows cell by cell, normalized and sorted like `compareTestData` does, so
 * what the diff shows is what the verdict compared. When the row counts differ, which fails the verdict
 * before any value is compared, identical rows are lined up instead so the missing and extra ones stand out.
 * Returns null when there is no answer data to show.
 */
export function buildTestDataDiff(
	{ actual, expected, expectedColumns }: Omit<TestDataComparisonInput, 'error'>,
	tolerances: TestComparisonTolerances = DEFAULT_TEST_COMPARISON_TOLERANCES,
	rowCounts: { actual?: number | null; expected?: number | null } = {},
): TestDataDiff | null {
	if (actual === null) {
		return null;
	}
	const actualColumns = collectColumns(actual);
	const declaredColumns = comparedColumns(expected, expectedColumns);
	const columns = declaredColumns.length > 0 ? declaredColumns : actualColumns;
	if (columns.length === 0) {
		return null;
	}

	const sortedColumns = [...columns].sort();
	const displayOrder = columns.map((column) => sortedColumns.indexOf(column));
	const { actualTable, expectedTable, sortOrder } = normalizeTables(
		actual,
		expected,
		sortedColumns,
		tolerances.decimals,
		true,
	);
	const toDisplayOrder = <T>(values: T[]) => displayOrder.map((index) => values[index]);
	const pairs =
		actualTable.rows.length === expectedTable.rows.length
			? actualTable.rows.map((row, index) => ({ actualRow: row, expectedRow: expectedTable.rows[index] }))
			: mergeSortedRows(actualTable.rows, expectedTable.rows, sortOrder);
	const rows = pairs.map(({ actualRow, expectedRow }) => {
		return {
			expected: expectedRow ? toDisplayOrder(expectedRow) : null,
			actual: actualRow ? toDisplayOrder(actualRow) : null,
			statuses:
				actualRow && expectedRow
					? toDisplayOrder(
							sortedColumns.map((_, index) =>
								cellStatus(actualRow[index], expectedRow[index], {
									isNumeric:
										actualTable.kinds[index] !== 'other' &&
										expectedTable.kinds[index] !== 'other' &&
										(actualTable.kinds[index] === 'float' ||
											expectedTable.kinds[index] === 'float'),
									tolerances,
								}),
							),
						)
					: null,
		};
	});

	const actualRowCount = rowCounts.actual ?? actual.length;
	const expectedRowCount = rowCounts.expected ?? expected.length;
	return {
		columns,
		missingColumns: declaredColumns.filter((column) => !actualColumns.includes(column)),
		extraColumns: actualColumns.filter((column) => !columns.includes(column)),
		expectedRowCount,
		actualRowCount,
		rows,
		isTruncated: actualRowCount > actual.length || expectedRowCount > expected.length,
	};
}

/** The columns the verdict compares: the declared ones, else every column of the expected rows. */
export function comparedColumns(expected: Record<string, unknown>[], expectedColumns: string[]): string[] {
	return expectedColumns.length > 0 ? expectedColumns : collectColumns(expected);
}

/** Sorts records the way the verdict compares them, so keeping the first ones keeps rows that pair up. */
export function orderRecordsForComparison(
	records: Record<string, unknown>[],
	columns: string[],
	decimals?: number,
): Record<string, unknown>[] {
	const sortedColumns = [...(columns.length > 0 ? columns : collectColumns(records))].sort();
	const { rows } = normalizeRows(records, sortedColumns, decimals);
	return rows
		.map((row, index) => ({ row, record: records[index] }))
		.sort((left, right) => compareRows(left.row, right.row))
		.map(({ record }) => record);
}

/**
 * Lines up two sorted tables of different lengths so a missing or extra row does not shift the rows after it:
 * identical rows pair up, the others stand alone on their side.
 */
function mergeSortedRows(
	actual: Cell[][],
	expected: Cell[][],
	sortOrder: number[],
): { actualRow?: Cell[]; expectedRow?: Cell[] }[] {
	const pairs: { actualRow?: Cell[]; expectedRow?: Cell[] }[] = [];
	let actualIndex = 0;
	let expectedIndex = 0;
	while (actualIndex < actual.length || expectedIndex < expected.length) {
		const order =
			actualIndex >= actual.length
				? 1
				: expectedIndex >= expected.length
					? -1
					: compareRows(actual[actualIndex], expected[expectedIndex], sortOrder);
		if (order === 0) {
			pairs.push({ actualRow: actual[actualIndex++], expectedRow: expected[expectedIndex++] });
		} else if (order < 0) {
			pairs.push({ actualRow: actual[actualIndex++] });
		} else {
			pairs.push({ expectedRow: expected[expectedIndex++] });
		}
	}
	return pairs;
}

function cellStatus(
	actual: Cell,
	expected: Cell,
	{ isNumeric, tolerances }: { isNumeric: boolean; tolerances: TestComparisonTolerances },
): TestDataCellStatus {
	if (actual === expected) {
		return 'match';
	}
	return isNumeric && areNumbersClose(actual, expected, tolerances) ? 'close' : 'differ';
}

/**
 * Parses locale-formatted number strings (`$1,234.50`, `1.234,5`) so they compare equal to raw numbers.
 * Text with leading zeros (`00123`) is an identifier, not a number, and stays text.
 */
export function normalizeFormattedNumber(value: unknown): unknown {
	if (typeof value !== 'string') {
		return value;
	}
	const text = value.trim();
	if (!text) {
		return value;
	}
	const cleaned = text.replace(CURRENCY_PREFIX, '$1').trim().replace(WHITESPACE, '');
	return parseNumericString(cleaned) ?? value;
}

function parseNumericString(value: string): number | null {
	const negative = value.startsWith('-');
	let unsigned = negative ? value.slice(1) : value;
	if (unsigned.startsWith('+')) {
		unsigned = unsigned.slice(1);
	}
	if (LEADING_ZERO.test(unsigned)) {
		return null;
	}
	if (unsigned.replace(/\D/g, '').length > 15) {
		return null;
	}

	let parsed: number | null = null;
	if (US_NUMBER.test(unsigned)) {
		parsed = Number(unsigned.replaceAll(',', ''));
	} else if (PLAIN_NUMBER.test(unsigned)) {
		parsed = Number(unsigned);
	} else if (EU_NUMBER.test(unsigned)) {
		parsed = Number(unsigned.replaceAll('.', '').replace(',', '.'));
	} else if (EU_THOUSANDS.test(unsigned)) {
		parsed = Number(unsigned.replaceAll('.', ''));
	}

	if (parsed === null || Number.isNaN(parsed)) {
		return null;
	}
	return negative ? -parsed : parsed;
}

function collectColumns(rows: Record<string, unknown>[]): string[] {
	const columns = new Set<string>();
	for (const row of rows) {
		for (const key of Object.keys(row)) {
			columns.add(key);
		}
	}
	return [...columns];
}

function normalizeTables(
	actual: Record<string, unknown>[],
	expected: Record<string, unknown>[],
	columns: string[],
	decimals: number | undefined,
	loose = false,
): { actualTable: NormalizedTable; expectedTable: NormalizedTable; sortOrder: number[] } {
	const actualTable = normalizeRows(actual, columns, decimals);
	const expectedTable = normalizeRows(expected, columns, decimals);
	if (loose) {
		columns.forEach((_, index) => normalizeColumnPair(actualTable, expectedTable, index, decimals));
	}
	const sortOrder = columnSortOrder(actualTable.kinds, expectedTable.kinds, loose);
	return {
		actualTable: sortTable(actualTable, sortOrder),
		expectedTable: sortTable(expectedTable, sortOrder),
		sortOrder,
	};
}

/** One column order for both tables, so rows sorted on each side still line up when merged. */
function columnSortOrder(actualKinds: ColumnKind[], expectedKinds: ColumnKind[], labelsFirst: boolean): number[] {
	const indexes = actualKinds.map((_, index) => index);
	if (!labelsFirst) {
		return indexes;
	}
	const isLabel = (index: number) => actualKinds[index] === 'other' || expectedKinds[index] === 'other';
	return indexes.sort((left, right) => Number(!isLabel(left)) - Number(!isLabel(right)));
}

function sortTable({ kinds, rows }: NormalizedTable, sortOrder: number[]): NormalizedTable {
	return { kinds, rows: [...rows].sort((left, right) => compareRows(left, right, sortOrder)) };
}

function normalizeRows(
	records: Record<string, unknown>[],
	columns: string[],
	decimals: number | undefined,
): NormalizedTable {
	const rows = records.map((record) => columns.map((column) => normalizeStrictValue(record[column])));
	const table = { kinds: columns.map((_, index) => inferColumnKind(rows.map((row) => row[index]))), rows };
	columns.forEach((_, index) => roundFloatColumn(table, index, decimals));
	return table;
}

function roundFloatColumn({ kinds, rows }: NormalizedTable, index: number, decimals: number | undefined): void {
	if (decimals === undefined || kinds[index] !== 'float') {
		return;
	}
	for (const row of rows) {
		const cell = row[index];
		if (typeof cell === 'number') {
			row[index] = roundHalfEven(cell, decimals);
		}
	}
}

function normalizeStrictValue(value: unknown): Cell {
	const cell = toCell(value);
	return typeof cell === 'string' ? normalizeTimestamp(cell) : cell;
}

/**
 * Writes UTC dates and timestamps one way (`2018-04-01 00:00:00.000Z` → `2018-04-01`), so a date
 * returned as a midnight timestamp equals the same date returned as a plain date.
 */
function normalizeTimestamp(value: string): string {
	const match = UTC_TIMESTAMP.exec(value.trim());
	if (!match) {
		return value;
	}
	const [, date, hoursAndMinutes, seconds = ':00', fraction = ''] = match;
	if (!hoursAndMinutes) {
		return date;
	}
	const time = `${hoursAndMinutes}${seconds}`;
	const significantFraction = fraction.replace(/\.?0+$/, '');
	if (time === MIDNIGHT && !significantFraction) {
		return date;
	}
	return `${date}T${time}${significantFraction}`;
}

function normalizeColumnPair(
	actual: NormalizedTable,
	expected: NormalizedTable,
	index: number,
	decimals: number | undefined,
): void {
	normalizeTimezoneColumn(actual.rows, index);
	normalizeTimezoneColumn(expected.rows, index);
	normalizePeriodColumnPair(actual.rows, expected.rows, index);
	normalizePercentageColumnPair(actual.rows, expected.rows, index);
	normalizeNumberColumnPair(actual.rows, expected.rows, index);
	normalizeBooleanColumn(actual.rows, index);
	normalizeBooleanColumn(expected.rows, index);
	normalizeLabelColumnPair(actual.rows, expected.rows, index);
	actual.kinds[index] = inferColumnKind(actual.rows.map((row) => row[index]));
	expected.kinds[index] = inferColumnKind(expected.rows.map((row) => row[index]));
	roundFloatColumn(actual, index, decimals);
	roundFloatColumn(expected, index, decimals);
}

function normalizeTimezoneColumn(rows: Cell[][], index: number): void {
	for (const row of rows) {
		const cell = row[index];
		if (typeof cell !== 'string' || !OFFSET_TIMESTAMP.test(cell.trim())) {
			continue;
		}
		const text = cell
			.trim()
			.replace(/([+-]\d{2})$/, '$1:00')
			.replace(' ', 'T');
		const fraction = /\.\d+/.exec(text)?.[0] ?? '';
		const timestamp = Date.parse(text.replace(fraction, ''));
		if (!Number.isNaN(timestamp)) {
			row[index] = normalizeTimestamp(new Date(timestamp).toISOString().replace('.000Z', `${fraction}Z`));
		}
	}
}

function normalizePeriodColumnPair(actual: Cell[][], expected: Cell[][], index: number): void {
	const actualPeriods = periodValues(actual, index);
	const expectedPeriods = periodValues(expected, index);
	if (!actualPeriods || !expectedPeriods) {
		return;
	}
	const hasCoarsePeriod = [...actualPeriods, ...expectedPeriods].some((value) => value.isCoarse);
	if (!hasCoarsePeriod) {
		return;
	}
	actualPeriods.forEach(({ value }, rowIndex) => {
		actual[rowIndex][index] = value;
	});
	expectedPeriods.forEach(({ value }, rowIndex) => {
		expected[rowIndex][index] = value;
	});
}

function periodValues(rows: Cell[][], index: number): { value: string; isCoarse: boolean }[] | null {
	const values: { value: string; isCoarse: boolean }[] = [];
	for (const row of rows) {
		const parsed = parsePeriod(row[index]);
		if (!parsed) {
			return null;
		}
		values.push(parsed);
	}
	return values.length > 0 ? values : null;
}

function parsePeriod(value: Cell): { value: string; isCoarse: boolean } | null {
	const text = typeof value === 'number' && Number.isInteger(value) ? String(value) : value;
	if (typeof text !== 'string') {
		return null;
	}
	if (DATE.test(text)) {
		return { value: text, isCoarse: false };
	}
	if (MONTH.test(text)) {
		return { value: `${text}-01`, isCoarse: true };
	}
	if (YEAR.test(text)) {
		return { value: `${text}-01-01`, isCoarse: true };
	}
	const quarter = QUARTER.exec(text);
	if (quarter) {
		return {
			value: `${quarter[1]}-${String((Number(quarter[2]) - 1) * 3 + 1).padStart(2, '0')}-01`,
			isCoarse: true,
		};
	}
	const monthName = MONTH_NAME.exec(text);
	if (monthName) {
		const month = new Date(`${monthName[1]} 1, 2000`).getMonth() + 1;
		return { value: `${monthName[2]}-${String(month).padStart(2, '0')}-01`, isCoarse: true };
	}
	const week = ISO_WEEK.exec(text);
	if (week) {
		const date = isoWeekStart(Number(week[1]), Number(week[2]));
		return date ? { value: date, isCoarse: true } : null;
	}
	return null;
}

function isoWeekStart(year: number, week: number): string | null {
	if (week < 1 || week > 53) {
		return null;
	}
	const januaryFourth = new Date(Date.UTC(year, 0, 4));
	const day = januaryFourth.getUTCDay() || 7;
	januaryFourth.setUTCDate(januaryFourth.getUTCDate() - day + 1 + (week - 1) * 7);
	return januaryFourth.toISOString().slice(0, 10);
}

function normalizePercentageColumnPair(actual: Cell[][], expected: Cell[][], index: number): void {
	if (isPercentageColumn(actual, index) && isNumericColumn(expected, index)) {
		convertPercentages(actual, index);
	} else if (isPercentageColumn(expected, index) && isNumericColumn(actual, index)) {
		convertPercentages(expected, index);
	}
}

function isPercentageColumn(rows: Cell[][], index: number): boolean {
	const present = rows.map((row) => row[index]).filter((cell) => cell !== null);
	return present.length > 0 && present.every((cell) => typeof cell === 'string' && PERCENTAGE.test(cell.trim()));
}

function isNumericColumn(rows: Cell[][], index: number): boolean {
	const present = rows.map((row) => row[index]).filter((cell) => cell !== null);
	return present.length > 0 && present.every((cell) => typeof cell === 'number');
}

function convertPercentages(rows: Cell[][], index: number): void {
	for (const row of rows) {
		const cell = row[index];
		const match = typeof cell === 'string' ? PERCENTAGE.exec(cell.trim()) : null;
		if (match) {
			row[index] = Number(match[1]) / 100;
		}
	}
}

/**
 * Digit-only text (`110001`) stays text when neither side holds numbers, so identifiers compare exactly instead of
 * within the float tolerance.
 */
function normalizeNumberColumnPair(actual: Cell[][], expected: Cell[][], index: number): void {
	const keepDigitText = !isNumericColumn(actual, index) && !isNumericColumn(expected, index);
	normalizeNumberColumn(actual, index, keepDigitText);
	normalizeNumberColumn(expected, index, keepDigitText);
}

function normalizeNumberColumn(rows: Cell[][], index: number, keepDigitText: boolean): void {
	const strings = rows
		.map((row) => row[index])
		.filter((cell): cell is string => typeof cell === 'string' && cell.trim() !== '');
	const decimalComma = strings.some((value) => /,\d{1,2}$/.test(value.trim()));
	for (const row of rows) {
		const cell = row[index];
		if (typeof cell !== 'string') {
			continue;
		}
		const normalized = normalizeLooseNumber(cell, decimalComma, keepDigitText);
		if (normalized !== null) {
			row[index] = Number.isNaN(normalized) ? null : normalized;
		}
	}
}

function normalizeLooseNumber(value: string, decimalComma: boolean, keepDigitText: boolean): number | null {
	const text = value.trim();
	if (text.startsWith('+') || (keepDigitText && /^\d{5,}$/.test(text))) {
		return null;
	}
	if (/^nan$/i.test(text)) {
		return Number.NaN;
	}
	if (SCIENTIFIC_NUMBER.test(text)) {
		return Number(text);
	}
	const accounting = ACCOUNTING_NUMBER.exec(text);
	if (accounting) {
		const parsed = normalizeFormattedNumber(accounting[1]);
		return typeof parsed === 'number' ? -parsed : null;
	}
	const trailingCurrency = TRAILING_CURRENCY.exec(text);
	const withoutCurrency = trailingCurrency?.[1] ?? text;
	if (decimalComma && EU_NUMBER.test(withoutCurrency)) {
		return Number(withoutCurrency.replaceAll('.', '').replace(',', '.'));
	}
	if (/^\d{1,3}(,\d{3})$/.test(withoutCurrency)) {
		return null;
	}
	const parsed = normalizeFormattedNumber(withoutCurrency);
	return typeof parsed === 'number' ? parsed : null;
}

function normalizeBooleanColumn(rows: Cell[][], index: number): void {
	const present = rows.map((row) => row[index]).filter((cell) => cell !== null);
	if (
		present.length === 0 ||
		!present.every(
			(cell) => typeof cell === 'boolean' || (typeof cell === 'string' && BOOLEAN_TEXT.test(cell.trim())),
		)
	) {
		return;
	}
	for (const row of rows) {
		const cell = row[index];
		if (typeof cell === 'string') {
			row[index] = cell.trim().toLowerCase() === 'true';
		}
	}
}

function normalizeLabelColumnPair(actual: Cell[][], expected: Cell[][], index: number): void {
	if (hasLabelCollision(actual, index) || hasLabelCollision(expected, index)) {
		return;
	}
	normalizeLabels(actual, index);
	normalizeLabels(expected, index);
}

function hasLabelCollision(rows: Cell[][], index: number): boolean {
	const labels = rows
		.map((row) => row[index])
		.filter((cell): cell is string => typeof cell === 'string' && isPlainLabel(cell));
	const normalized = new Map<string, string>();
	for (const label of labels) {
		const key = label.trim().toLowerCase();
		const existing = normalized.get(key);
		if (existing !== undefined && existing !== label) {
			return true;
		}
		normalized.set(key, label);
	}
	return false;
}

function normalizeLabels(rows: Cell[][], index: number): void {
	for (const row of rows) {
		if (typeof row[index] === 'string' && isPlainLabel(row[index])) {
			row[index] = row[index].trim().toLowerCase();
		}
	}
}

function isPlainLabel(value: string): boolean {
	const text = value.trim();
	return !text.startsWith('{') && !text.startsWith('[');
}

function toCell(value: unknown): Cell {
	if (value === null || value === undefined) {
		return null;
	}
	if (typeof value === 'number') {
		return Number.isNaN(value) ? null : value;
	}
	if (typeof value === 'bigint') {
		return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
			? Number(value)
			: value.toString();
	}
	if (typeof value === 'string' || typeof value === 'boolean') {
		return value;
	}
	if (value instanceof Date) {
		return value.toISOString();
	}
	return stableStringify(value);
}

function stableStringify(value: unknown): string {
	if (Array.isArray(value)) {
		return `[${value.map(stableStringify).join(',')}]`;
	}
	if (value !== null && typeof value === 'object') {
		return `{${Object.entries(value)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
			.join(',')}}`;
	}
	return JSON.stringify(value);
}

function inferColumnKind(values: Cell[]): ColumnKind {
	const present = values.filter((value) => value !== null);
	if (present.length === 0 || !present.every((value) => typeof value === 'number')) {
		return 'other';
	}
	const hasMissingValues = present.length !== values.length;
	return !hasMissingValues && present.every((value) => Number.isInteger(value)) ? 'integer' : 'float';
}

/** Rounds half to even, like numpy, so results match what the Python CLI produced. */
function roundHalfEven(value: number, decimals: number): number {
	const factor = 10 ** decimals;
	const scaled = value * factor;
	const floor = Math.floor(scaled);
	const fraction = scaled - floor;
	if (fraction > 0.5) {
		return (floor + 1) / factor;
	}
	if (fraction < 0.5) {
		return floor / factor;
	}
	return (floor % 2 === 0 ? floor : floor + 1) / factor;
}

function compareRows(left: Cell[], right: Cell[], indexes = left.map((_, index) => index)): number {
	for (const index of indexes) {
		const order = compareCells(left[index], right[index]);
		if (order !== 0) {
			return order;
		}
	}
	return 0;
}

function compareCells(left: Cell, right: Cell): number {
	if (left === right) {
		return 0;
	}
	if (left === null) {
		return 1;
	}
	if (right === null) {
		return -1;
	}
	if (typeof left !== typeof right) {
		return typeof left < typeof right ? -1 : 1;
	}
	if (typeof left === 'number' && typeof right === 'number') {
		return left - right;
	}
	return String(left) < String(right) ? -1 : 1;
}

function areTablesEqual(actual: NormalizedTable, expected: NormalizedTable): boolean {
	return (
		actual.kinds.every((kind, index) => kind === expected.kinds[index]) &&
		actual.rows.every((row, rowIndex) => row.every((cell, index) => cell === expected.rows[rowIndex][index]))
	);
}

function areTablesClose(
	actual: NormalizedTable,
	expected: NormalizedTable,
	tolerances: TestComparisonTolerances,
): boolean {
	return actual.kinds.every((actualKind, index) => {
		const expectedKind = expected.kinds[index];
		const isNumeric =
			actualKind !== 'other' && expectedKind !== 'other' && (actualKind === 'float' || expectedKind === 'float');
		if (!isNumeric && actualKind !== expectedKind) {
			return false;
		}
		return actual.rows.every((row, rowIndex) => {
			const actualCell = row[index];
			const expectedCell = expected.rows[rowIndex][index];
			return isNumeric ? areNumbersClose(actualCell, expectedCell, tolerances) : actualCell === expectedCell;
		});
	});
}

function areNumbersClose(actual: Cell, expected: Cell, { rtol, atol }: TestComparisonTolerances): boolean {
	if (actual === null || expected === null) {
		return actual === expected;
	}
	const actualNumber = Number(actual);
	const expectedNumber = Number(expected);
	if (actualNumber === expectedNumber) {
		return true;
	}
	return Math.abs(actualNumber - expectedNumber) <= atol + rtol * Math.abs(expectedNumber);
}

function describeDifferences(actual: NormalizedTable, expected: NormalizedTable, columns: string[]): string {
	const differences: string[] = [];
	actual.rows.forEach((row, rowIndex) => {
		row.forEach((cell, index) => {
			const expectedCell = expected.rows[rowIndex][index];
			if (cell !== expectedCell) {
				differences.push(
					`row ${rowIndex}, ${columns[index]}: actual=${formatCell(cell)}, expected=${formatCell(expectedCell)}`,
				);
			}
		});
	});
	const reported = differences.slice(0, MAX_REPORTED_DIFFERENCES);
	const remaining = differences.length - reported.length;
	return remaining > 0 ? [...reported, `... and ${remaining} more`].join('\n') : reported.join('\n');
}

function formatCell(cell: Cell): string {
	return cell === null ? 'null' : JSON.stringify(cell);
}

function passed(message: string, decidedBy: NonNullable<TestVerdict['decidedBy']>): TestVerdict {
	return { passed: true, message, comparison: null, decidedBy };
}

function failed(message: string, decidedBy: NonNullable<TestVerdict['decidedBy']>): TestVerdict {
	return { passed: false, message, comparison: null, decidedBy };
}
