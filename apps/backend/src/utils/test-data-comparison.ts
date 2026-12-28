import {
	DEFAULT_TEST_COMPARISON_TOLERANCES,
	type TestComparisonTolerances,
	type TestDataCell,
	type TestDataCellStatus,
	type TestDataDiff,
	type TestVerdict,
} from '../types/test-run';

type Cell = TestDataCell;
type PresentCell = Exclude<Cell, null>;
type ColumnKind = 'integer' | 'float' | 'other';

interface NormalizedTable {
	kinds: ColumnKind[];
	/** Floats rounded when `decimals` is set, as the verdict compares them. */
	rows: Cell[][];
	/** The same rows before rounding, as the diff shows them. */
	unroundedRows: Cell[][];
}

interface DiffSideRow {
	compared: Cell[];
	shown: Cell[];
}

interface TestDataComparisonInput {
	/** Rows of the agent answer, or null when no answer could be extracted. */
	actual: Record<string, unknown>[] | null;
	expected: Record<string, unknown>[];
	expectedColumns: string[];
	error?: string | null;
}

const MAX_REPORTED_DIFFERENCES = 20;
/** Values needing more decimals, close to where `10 ** decimals` overflows, are compared unrounded. */
const MAX_ROUNDING_DECIMALS = 300;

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
 * row order and display formatting are ignored, floats are rounded when `decimals` is set, then numbers are compared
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
 * the diff lines up what the verdict compared. Cells show their values before floats are rounded, and
 * their status says how the rounded values compared. When the row counts differ, which fails the verdict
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
	const actualRows = toDiffSideRows(actualTable);
	const expectedRows = toDiffSideRows(expectedTable);
	const pairs =
		actualRows.length === expectedRows.length
			? actualRows.map((row, index) => ({ actualRow: row, expectedRow: expectedRows[index] }))
			: mergeSortedRows(actualRows, expectedRows, sortOrder);
	const rows = pairs.map(({ actualRow, expectedRow }) => {
		return {
			expected: expectedRow ? toDisplayOrder(expectedRow.shown) : null,
			actual: actualRow ? toDisplayOrder(actualRow.shown) : null,
			statuses:
				actualRow && expectedRow
					? toDisplayOrder(
							sortedColumns.map((_, index) =>
								cellStatus(actualRow.compared[index], expectedRow.compared[index], {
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
		tolerances,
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
	const { rows } = roundFloatColumns(normalizeStrictRows(records, sortedColumns), sortedColumns, decimals);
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
	actual: DiffSideRow[],
	expected: DiffSideRow[],
	sortOrder: number[],
): { actualRow?: DiffSideRow; expectedRow?: DiffSideRow }[] {
	const pairs: { actualRow?: DiffSideRow; expectedRow?: DiffSideRow }[] = [];
	let actualIndex = 0;
	let expectedIndex = 0;
	while (actualIndex < actual.length || expectedIndex < expected.length) {
		const order =
			actualIndex >= actual.length
				? 1
				: expectedIndex >= expected.length
					? -1
					: compareRows(actual[actualIndex].compared, expected[expectedIndex].compared, sortOrder);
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

function toDiffSideRows({ rows, unroundedRows }: NormalizedTable): DiffSideRow[] {
	return rows.map((compared, index) => ({ compared, shown: unroundedRows[index] }));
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

	if (parsed === null || Number.isNaN(parsed) || (Number.isInteger(parsed) && !Number.isSafeInteger(parsed))) {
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
	const actualRows = normalizeStrictRows(actual, columns);
	const expectedRows = normalizeStrictRows(expected, columns);
	if (loose) {
		columns.forEach((_, index) => normalizeColumnPair(actualRows, expectedRows, index));
	}
	const actualTable = roundFloatColumns(actualRows, columns, decimals);
	const expectedTable = roundFloatColumns(expectedRows, columns, decimals);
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

function sortTable({ kinds, rows, unroundedRows }: NormalizedTable, sortOrder: number[]): NormalizedTable {
	const order = rows.map((_, index) => index).sort((left, right) => compareRows(rows[left], rows[right], sortOrder));
	return {
		kinds,
		rows: order.map((index) => rows[index]),
		unroundedRows: order.map((index) => unroundedRows[index]),
	};
}

function normalizeStrictRows(records: Record<string, unknown>[], columns: string[]): Cell[][] {
	return records.map((record) => columns.map((column) => normalizeStrictValue(record[column])));
}

function roundFloatColumns(unroundedRows: Cell[][], columns: string[], decimals: number | undefined): NormalizedTable {
	const kinds = columns.map((_, index) => inferColumnKind(unroundedRows.map((row) => row[index])));
	const rows = unroundedRows.map((row) =>
		row.map((cell, index) =>
			decimals !== undefined && kinds[index] === 'float' && typeof cell === 'number'
				? roundForComparison(cell, decimals)
				: cell,
		),
	);
	return { kinds, rows, unroundedRows };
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

function normalizeColumnPair(actual: Cell[][], expected: Cell[][], index: number): void {
	normalizeTimezoneColumn(actual, index);
	normalizeTimezoneColumn(expected, index);
	normalizePeriodColumnPair(actual, expected, index);
	normalizePercentageColumnPair(actual, expected, index);
	normalizeNumberColumnPair(actual, expected, index);
	normalizeBooleanColumn(actual, index);
	normalizeBooleanColumn(expected, index);
	normalizeLabelColumnPair(actual, expected, index);
}

function normalizeTimezoneColumn(rows: Cell[][], index: number): void {
	convertPresentCells(rows, index, toUtcTimestamp);
}

function toUtcTimestamp(cell: PresentCell): Cell {
	if (typeof cell !== 'string' || !OFFSET_TIMESTAMP.test(cell.trim())) {
		return cell;
	}
	const text = cell
		.trim()
		.replace(/([+-]\d{2})$/, '$1:00')
		.replace(' ', 'T');
	const fraction = /\.\d+/.exec(text)?.[0] ?? '';
	const timestamp = Date.parse(text.replace(fraction, ''));
	return Number.isNaN(timestamp)
		? cell
		: normalizeTimestamp(new Date(timestamp).toISOString().replace('.000Z', `${fraction}Z`));
}

function normalizePeriodColumnPair(actual: Cell[][], expected: Cell[][], index: number): void {
	const isPeriodColumn = (rows: Cell[][]) => everyPresentCell(rows, index, (cell) => parsePeriod(cell) !== null);
	if (!isPeriodColumn(actual) || !isPeriodColumn(expected)) {
		return;
	}
	const hasCoarsePeriod = [...actual, ...expected].some((row) => parsePeriod(row[index])?.isCoarse);
	if (!hasCoarsePeriod) {
		return;
	}
	const toPeriodStart = (cell: PresentCell) => parsePeriod(cell)?.value ?? cell;
	convertPresentCells(actual, index, toPeriodStart);
	convertPresentCells(expected, index, toPeriodStart);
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
	return everyPresentCell(rows, index, (cell) => typeof cell === 'string' && PERCENTAGE.test(cell.trim()));
}

function isNumericColumn(rows: Cell[][], index: number): boolean {
	return everyPresentCell(rows, index, (cell) => typeof cell === 'number');
}

function convertPercentages(rows: Cell[][], index: number): void {
	convertPresentCells(rows, index, (cell) => {
		const match = typeof cell === 'string' ? PERCENTAGE.exec(cell.trim()) : null;
		return match ? Number(match[1]) / 100 : cell;
	});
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
	const decimalComma = presentCells(rows, index).some(
		(cell) => typeof cell === 'string' && /,\d{1,2}$/.test(cell.trim()),
	);
	convertPresentCells(rows, index, (cell) => {
		const normalized = typeof cell === 'string' ? normalizeLooseNumber(cell, decimalComma, keepDigitText) : null;
		if (normalized === null) {
			return cell;
		}
		return Number.isNaN(normalized) ? null : normalized;
	});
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
	const isBooleanColumn = everyPresentCell(
		rows,
		index,
		(cell) => typeof cell === 'boolean' || (typeof cell === 'string' && BOOLEAN_TEXT.test(cell.trim())),
	);
	if (isBooleanColumn) {
		convertPresentCells(rows, index, (cell) =>
			typeof cell === 'string' ? cell.trim().toLowerCase() === 'true' : cell,
		);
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
	const labels = presentCells(rows, index).filter(
		(cell): cell is string => typeof cell === 'string' && isPlainLabel(cell),
	);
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
	convertPresentCells(rows, index, (cell) =>
		typeof cell === 'string' && isPlainLabel(cell) ? cell.trim().toLowerCase() : cell,
	);
}

function isPlainLabel(value: string): boolean {
	const text = value.trim();
	return !text.startsWith('{') && !text.startsWith('[');
}

/** Nulls never decide whether a column fits: it fits when it holds at least one value and every value fits. */
function everyPresentCell(rows: Cell[][], index: number, fits: (cell: PresentCell) => boolean): boolean {
	const present = presentCells(rows, index);
	return present.length > 0 && present.every(fits);
}

function convertPresentCells(rows: Cell[][], index: number, convert: (cell: PresentCell) => Cell): void {
	for (const row of rows) {
		const cell = row[index];
		if (cell !== null) {
			row[index] = convert(cell);
		}
	}
}

function presentCells(rows: Cell[][], index: number): PresentCell[] {
	return rows.map((row) => row[index]).filter((cell): cell is PresentCell => cell !== null);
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
	return present.every((value) => Number.isInteger(value)) ? 'integer' : 'float';
}

/**
 * Rounds to `decimals` decimals, but keeps at least `decimals` significant digits so that small values such as
 * ratios do not collapse to 0 (0.0036 stays 0.0036 with 2 decimals).
 */
function roundForComparison(value: number, decimals: number): number {
	if (value === 0 || decimals === 0 || !Number.isFinite(value)) {
		return roundHalfEven(value, decimals);
	}
	const leadingDigitPosition = Math.floor(Math.log10(Math.abs(value)));
	const significantDecimals = decimals - 1 - leadingDigitPosition;
	if (significantDecimals > MAX_ROUNDING_DECIMALS) {
		return value;
	}
	return roundHalfEven(value, Math.max(decimals, significantDecimals));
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
