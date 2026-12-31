import { describe, expect, it } from 'vitest';

import { DEFAULT_TEST_COMPARISON_TOLERANCES } from '../../src/types/test-run';
import {
	buildTestDataDiff,
	compareTestData,
	normalizeFormattedNumber,
	orderRecordsForComparison,
} from '../../src/utils/test-data-comparison';

describe('compareTestData', () => {
	it('treats comma-formatted numbers as equal to raw numbers', () => {
		const verdict = compareTestData({
			actual: [{ total: '52,123,123' }],
			expected: [{ total: 52123123 }],
			expectedColumns: ['total'],
		});

		expect(verdict).toEqual({
			passed: true,
			message: 'match (normalized)',
			comparison: null,
			decidedBy: 'normalized',
		});
	});

	it('still detects a mismatch on formatted numbers', () => {
		const verdict = compareTestData({
			actual: [{ total: '52,000,000' }],
			expected: [{ total: 52123123 }],
			expectedColumns: ['total'],
		});

		expect(verdict.passed).toBe(false);
		expect(verdict.message).toBe('values differ');
		expect(verdict.comparison).toBe('row 0, total: actual=52000000, expected=52123123');
	});

	it('keeps ID-like text with leading zeros apart from the number it looks like', () => {
		const verdict = compareTestData({
			actual: [{ code: '00123' }],
			expected: [{ code: 123 }],
			expectedColumns: ['code'],
		});

		expect(verdict.passed).toBe(false);
	});

	it('does not round floats by default', () => {
		const verdict = compareTestData({
			actual: [{ value: 1.234, label: 'a' }],
			expected: [{ value: 1.231, label: 'a' }],
			expectedColumns: ['value', 'label'],
		});

		expect(verdict.passed).toBe(false);
	});

	it.each([
		{ actual: 1.234, expected: 1.231, passed: true },
		{ actual: '1.234', expected: 1.231, passed: true },
		{ actual: 0.00361, expected: 0.0036, passed: true },
		{ actual: 0.0036, expected: 0.0012, passed: false },
		{ actual: 0.0036, expected: 0.0037, passed: false },
	])(
		'rounds $actual and $expected to two decimals and two significant digits when decimals is 2',
		({ actual, expected, passed }) => {
			const verdict = compareTestData(
				{ actual: [{ value: actual }], expected: [{ value: expected }], expectedColumns: ['value'] },
				{ rtol: 0, atol: 0, decimals: 2 },
			);

			expect(verdict.passed).toBe(passed);
		},
	);

	it('reports the verification error when no data was produced', () => {
		const verdict = compareTestData({
			actual: null,
			expected: [{ total: 1 }],
			expectedColumns: ['total'],
			error: 'Binder Error: column total does not exist',
		});

		expect(verdict).toEqual({
			passed: false,
			message: 'Binder Error: column total does not exist',
			comparison: null,
			decidedBy: 'hard_failure',
		});
	});

	it('ignores row order, column order and extra columns', () => {
		const verdict = compareTestData({
			actual: [
				{ extra: 'x', revenue: 20, country: 'FR' },
				{ extra: 'y', revenue: 10, country: 'DE' },
			],
			expected: [
				{ country: 'DE', revenue: 10 },
				{ country: 'FR', revenue: 20 },
			],
			expectedColumns: ['country', 'revenue'],
		});

		expect(verdict).toEqual({ passed: true, message: 'match', comparison: null, decidedBy: 'strict' });
	});

	it('compares whole numbers exactly', () => {
		const verdict = compareTestData({
			actual: [{ count: 1000000 }],
			expected: [{ count: 1000001 }],
			expectedColumns: ['count'],
		});

		expect(verdict.passed).toBe(false);
	});

	it('fails on missing columns', () => {
		const verdict = compareTestData({
			actual: [{ total: 1 }],
			expected: [{ total: 1, country: 'FR' }],
			expectedColumns: ['total', 'country'],
		});

		expect(verdict.message).toBe('missing columns: country');
	});

	it('fails on columns of the expected rows missing from the answer when the column list is unknown', () => {
		const verdict = compareTestData({
			actual: [{ total: 1 }],
			expected: [{ total: 1, country: 'FR' }],
			expectedColumns: [],
		});

		expect(verdict.message).toBe('missing columns: country');
	});

	it('fails on a row count difference', () => {
		const verdict = compareTestData({
			actual: [{ total: 1 }],
			expected: [{ total: 1 }, { total: 2 }],
			expectedColumns: ['total'],
		});

		expect(verdict.message).toBe('row count: 1 vs 2');
	});

	it.each([
		{ actual: [], expected: [], passed: true, message: 'both empty' },
		{ actual: [], expected: [{ total: 1 }], passed: false, message: 'actual is empty' },
		{ actual: [{ total: 1 }], expected: [], passed: false, message: 'expected is empty' },
		{ actual: [], expected: [{ id: 0, total: 0 }], passed: false, message: 'actual is empty' },
		{ actual: [{ id: 0, total: 0 }], expected: [], passed: false, message: 'expected is empty' },
	])('handles empty results: $message', ({ actual, expected, passed, message }) => {
		const verdict = compareTestData({ actual, expected, expectedColumns: ['total'] });

		expect(verdict).toMatchObject({ passed, message });
	});

	it('compares missing values as equal to each other only', () => {
		expect(
			compareTestData({
				actual: [{ total: null }, { total: 1.5 }],
				expected: [{ total: null }, { total: 1.5 }],
				expectedColumns: ['total'],
			}).passed,
		).toBe(true);
		expect(
			compareTestData({
				actual: [{ total: null }],
				expected: [{ total: 0 }],
				expectedColumns: ['total'],
			}).passed,
		).toBe(false);
	});

	it('compares dates by their ISO representation', () => {
		const verdict = compareTestData({
			actual: [{ day: '2026-01-01T00:00:00.000Z' }],
			expected: [{ day: new Date('2026-01-01T00:00:00.000Z') }],
			expectedColumns: ['day'],
		});

		expect(verdict.passed).toBe(true);
	});

	it('treats a midnight timestamp as equal to the same date', () => {
		const verdict = compareTestData({
			actual: [{ order_month: '2018-04-01' }, { order_month: '2018-02-01' }],
			expected: [{ order_month: '2018-02-01T00:00:00' }, { order_month: '2018-04-01 00:00:00.000 UTC' }],
			expectedColumns: ['order_month'],
		});

		expect(verdict).toEqual({ passed: true, message: 'match', comparison: null, decidedBy: 'strict' });
	});

	it('writes timestamps one way but keeps their time of day', () => {
		const compareTimestamps = (actual: string, expected: string) =>
			compareTestData({ actual: [{ at: actual }], expected: [{ at: expected }], expectedColumns: ['at'] }).passed;

		expect(compareTimestamps('2018-04-01 12:30:00', '2018-04-01T12:30:00.000Z')).toBe(true);
		expect(compareTimestamps('2018-04-01T12:30', '2018-04-01T12:30:00')).toBe(true);
		expect(compareTimestamps('2018-04-01T12:30:00', '2018-04-01')).toBe(false);
		expect(compareTimestamps('2018-04-01T00:00:00+02:00', '2018-04-01')).toBe(false);
	});

	it('treats a month as equal to its first day when a whole column holds months', () => {
		const verdict = compareTestData({
			actual: [
				{ order_month: '2018-04', revenue: 24 },
				{ order_month: '2018-01', revenue: 218 },
			],
			expected: [
				{ order_month: '2018-01-01T00:00:00', revenue: 218 },
				{ order_month: '2018-04-01T00:00:00', revenue: 24 },
			],
			expectedColumns: ['order_month', 'revenue'],
		});

		expect(verdict).toEqual({
			passed: true,
			message: 'match (normalized)',
			comparison: null,
			decidedBy: 'normalized',
		});
	});

	it('keeps comparing days when a date column is not only first days of months', () => {
		const verdict = compareTestData({
			actual: [{ order_month: '2018-04' }, { order_month: '2018-01' }],
			expected: [{ order_month: '2018-04-01' }, { order_month: '2018-01-15' }],
			expectedColumns: ['order_month'],
		});

		expect(verdict.passed).toBe(false);
	});
});

type Rows = Record<string, unknown>[];
type ComparisonCase = [name: string, passed: boolean, actual: Rows, expected: Rows];

const singleCell = (name: string, actual: unknown, expected: unknown, passed: boolean): ComparisonCase => [
	name,
	passed,
	[{ v: actual }],
	[{ v: expected }],
];

function comparesAsPassed(actual: Rows, expected: Rows): boolean {
	const expectedColumns = Object.keys(expected[0] ?? actual[0] ?? {});
	return compareTestData({ actual, expected, expectedColumns }).passed;
}

describe('compareTestData tricky cases it already gets right', () => {
	const cases: ComparisonCase[] = [
		singleCell('a different label', 'One-time', 'Recurring', false),
		singleCell('a percentage against its ratio', 12.5, 0.125, false),
		singleCell('a wrong percentage string', '12.5%', 0.135, false),
		singleCell('a k-suffixed amount', '1.2k', 1200, false),
		singleCell('a different leading-zero code', '01234', '01235', false),
		singleCell('a different year', 2019, 2018, false),
		singleCell('a different month', '2018-05', '2018-04-01', false),
		singleCell('a different time of day', '2018-04-01 12:30:00', '2018-04-01T12:31:00', false),
		singleCell('a different boolean', false, true, false),
		singleCell('a numeric NaN against null', Number.NaN, null, true),
		['a different multiset of duplicates', false, [{ v: 1 }, { v: 1 }, { v: 2 }], [{ v: 1 }, { v: 2 }, { v: 2 }]],
		[
			'values swapped between rows when the label sorts first',
			false,
			[
				{ country: 'DE', revenue: 20 },
				{ country: 'FR', revenue: 10 },
			],
			[
				{ country: 'DE', revenue: 10 },
				{ country: 'FR', revenue: 20 },
			],
		],
		[
			'values swapped between rows when the amount sorts first',
			false,
			[
				{ amount: 20, country: 'DE' },
				{ amount: 10, country: 'FR' },
			],
			[
				{ amount: 10, country: 'DE' },
				{ amount: 20, country: 'FR' },
			],
		],
		[
			'an extra grand total row',
			false,
			[
				{ c: 'DE', r: 10 },
				{ c: 'FR', r: 20 },
				{ c: 'Total', r: 30 },
			],
			[
				{ c: 'DE', r: 10 },
				{ c: 'FR', r: 20 },
			],
		],
		[
			'labels swapped between rows that differ only by case',
			false,
			[
				{ k: 'a', v: 2 },
				{ k: 'B', v: 1 },
			],
			[
				{ k: 'A', v: 1 },
				{ k: 'b', v: 2 },
			],
		],
		singleCell('different decimal values', 16.89, 16.9, false),
		singleCell('an ambiguous slash date', '01/04/2018', '2018-04-01', false),
		singleCell('yes against a boolean', 'yes', true, false),
		singleCell('object values with different casing', { label: 'Paris' }, { label: 'paris' }, false),
		[
			'labels that would merge when case is ignored',
			false,
			[{ v: 'Paris' }, { v: 'paris' }],
			[{ v: 'paris' }, { v: 'paris' }],
		],
	];

	it.each(cases)('%s: passed=%s', (_, passed, actual, expected) => {
		expect(comparesAsPassed(actual, expected)).toBe(passed);
	});
});

describe('compareTestData fixed normalization and safety cases', () => {
	const cases: ComparisonCase[] = [
		singleCell('label casing', 'One-time', 'one-time', true),
		singleCell('trailing whitespace', 'FR ', 'FR', true),
		singleCell('a percentage string against its ratio', '12.5%', 0.125, true),
		singleCell('float noise on a former rounding boundary', 0.12500000000000003, 0.125, true),
		singleCell('scientific notation', '1e5', 100000, true),
		singleCell('an accounting negative', '(1,234)', -1234, true),
		singleCell('DuckDB NaN text against null', 'NaN', null, true),
		singleCell('a boolean against its text', true, 'true', true),
		singleCell('the DuckDB +00 offset', '2018-04-01 00:00:00+00', '2018-04-01T00:00:00+00:00', true),
		singleCell('the same instant at another offset', '2018-04-01T02:00:00+02:00', '2018-04-01T00:00:00Z', true),
		singleCell(
			'the same sub-millisecond instant at another offset',
			'2018-04-01T01:00:00.1234+01:00',
			'2018-04-01T00:00:00.1234Z',
			true,
		),
		singleCell(
			'instants a fraction of a millisecond apart',
			'2018-04-01T01:00:00.1234+01:00',
			'2018-04-01T02:00:00.1239+02:00',
			false,
		),
		singleCell('a long whole number as text', '100000', 100000, true),
		singleCell('a month name', 'April 2018', '2018-04-01', true),
		singleCell('a quarter label', '2018-Q1', '2018-01-01', true),
		singleCell('a year number', 2018, '2018-01-01', true),
		singleCell('an ISO week', '2018-W14', '2018-04-02', true),
		singleCell('object key order', { a: 1, b: 2 }, { b: 2, a: 1 }, true),
		[
			'rows paired by labels before the tolerance check',
			true,
			[
				{ amount: 100.0000004, region: 'East' },
				{ amount: 200.0000002, region: 'West' },
			],
			[
				{ amount: 100, region: 'East' },
				{ amount: 200, region: 'West' },
			],
		],
		singleCell('a sign flip on a small rate', -0.003, 0.003, false),
		singleCell('an integer zero against a small rate', 0, 0.004, false),
		singleCell('an id off by one', 100001, 100000, false),
		singleCell('a date key a month off', 20180501, 20180401, false),
		['a postal code off by one', false, [{ v: '110002' }, { v: null }], [{ v: '110001' }, { v: null }]],
		['a nullable id as text', true, [{ v: '110001' }, { v: null }], [{ v: 110001 }, { v: null }]],
		['a nullable id as text off by one', false, [{ v: '110002' }, { v: null }], [{ v: 110001 }, { v: null }]],
		['a nullable id off by one', false, [{ v: 110002 }, { v: null }], [{ v: 110001 }, { v: null }]],
		singleCell('an id beyond float precision', '9007199254740993', 9007199254740992, false),
		singleCell('a decimal with more than 15 digits as text', '0.30000000000000004', 0.30000000000000004, true),
		['a month column with nulls', true, [{ v: '2018-04' }, { v: null }], [{ v: '2018-04-01' }, { v: null }]],
		singleCell('an ambiguous comma number', '1,234', 1234, false),
		[
			'a European decimal column read consistently',
			false,
			[{ v: '1,234' }, { v: '2,5' }],
			[{ v: 1234 }, { v: 2.5 }],
		],
		['rows without columns against no rows', false, [{}, {}], []],
	];

	it.each(cases)('%s: passed=%s', (_, passed, actual, expected) => {
		expect(comparesAsPassed(actual, expected)).toBe(passed);
	});
});

describe('normalizeFormattedNumber', () => {
	it.each([
		['52,123,123', 52123123],
		['1,234.56', 1234.56],
		['  9,999  ', 9999],
		['-1,000', -1000],
		['1.234.567,89', 1234567.89],
		['1.234.567', 1234567],
		['$1,234.50', 1234.5],
		['-$1,234.50', -1234.5],
		['12,5', 12.5],
		['1,23', 1.23],
		['0.5', 0.5],
		['0,5', 0.5],
		['0', 0],
		['00123', '00123'],
		['-007', '-007'],
		['01.5', '01.5'],
		['$1.5', 1.5],
		[52123123, 52123123],
		['not a number', 'not a number'],
		['', ''],
		[',', ','],
	])('normalizes %j to %j', (value, expected) => {
		expect(normalizeFormattedNumber(value)).toBe(expected);
	});
});

describe('buildTestDataDiff', () => {
	it('shows months and dates the way the verdict compared them', () => {
		const diff = buildTestDataDiff({
			actual: [{ order_month: '2018-04' }],
			expected: [{ order_month: '2018-04-01T00:00:00' }],
			expectedColumns: ['order_month'],
		});

		expect(diff?.rows).toEqual([{ expected: ['2018-04-01'], actual: ['2018-04-01'], statuses: ['match'] }]);
	});

	it('pairs the rows in the order the verdict compares them, columns as the test declares them', () => {
		const diff = buildTestDataDiff({
			actual: [
				{ total: 200, month: 'feb' },
				{ total: 100.004, month: 'jan' },
			],
			expected: [
				{ month: 'jan', total: 100 },
				{ month: 'feb', total: 210 },
			],
			expectedColumns: ['total', 'month'],
		});

		expect(diff).toEqual({
			columns: ['total', 'month'],
			missingColumns: [],
			extraColumns: [],
			expectedRowCount: 2,
			actualRowCount: 2,
			isTruncated: false,
			rows: [
				{ expected: [210, 'feb'], actual: [200, 'feb'], statuses: ['differ', 'match'] },
				{ expected: [100, 'jan'], actual: [100.004, 'jan'], statuses: ['differ', 'match'] },
			],
			tolerances: DEFAULT_TEST_COMPARISON_TOLERANCES,
		});
	});

	it.each([100.004, '$100.004'])('shows %j before rounding when its rounded value matches', (total) => {
		const diff = buildTestDataDiff(
			{ actual: [{ total }], expected: [{ total: 100.001 }], expectedColumns: [] },
			{ rtol: 0, atol: 0, decimals: 2 },
		);

		expect(diff?.rows).toEqual([{ expected: [100.001], actual: [100.004], statuses: ['match'] }]);
	});

	it('marks numbers within the tolerances as close', () => {
		const diff = buildTestDataDiff(
			{ actual: [{ total: 100.5 }], expected: [{ total: 100 }], expectedColumns: [] },
			{ ...DEFAULT_TEST_COMPARISON_TOLERANCES, rtol: 0.01 },
		);

		expect(diff?.rows[0].statuses).toEqual(['close']);
	});

	it('reports the expected columns the answer misses and the ones it adds', () => {
		const diff = buildTestDataDiff({
			actual: [{ month: 'jan', orders: 3 }],
			expected: [{ month: 'jan', total: 100 }],
			expectedColumns: [],
		});

		expect(diff).toMatchObject({
			columns: ['month', 'total'],
			missingColumns: ['total'],
			extraColumns: ['orders'],
			rows: [{ expected: ['jan', 100], actual: ['jan', null], statuses: ['match', 'differ'] }],
		});
	});

	it('lines up identical rows when the row counts differ, so the missing and extra ones stand out', () => {
		const diff = buildTestDataDiff({
			actual: [
				{ month: 'jan', total: 100 },
				{ month: 'mar', total: 300 },
				{ month: 'may', total: 500 },
			],
			expected: [
				{ month: 'jan', total: 100 },
				{ month: 'feb', total: 200 },
				{ month: 'mar', total: 300 },
				{ month: 'apr', total: 400 },
			],
			expectedColumns: [],
		});

		expect(diff?.rows).toEqual([
			{ expected: ['apr', 400], actual: null, statuses: null },
			{ expected: ['feb', 200], actual: null, statuses: null },
			{ expected: ['jan', 100], actual: ['jan', 100], statuses: ['match', 'match'] },
			{ expected: ['mar', 300], actual: ['mar', 300], statuses: ['match', 'match'] },
			{ expected: null, actual: ['may', 500], statuses: null },
		]);
	});

	it('lines up identical rows by their labels when a number column sorts first by name', () => {
		const diff = buildTestDataDiff({
			actual: [{ amount: 10, region: 'B' }],
			expected: [
				{ amount: 20, region: 'A' },
				{ amount: 10, region: 'B' },
			],
			expectedColumns: [],
		});

		expect(diff?.rows).toEqual([
			{ expected: [20, 'a'], actual: null, statuses: null },
			{ expected: [10, 'b'], actual: [10, 'b'], statuses: ['match', 'match'] },
		]);
	});

	it('flags rows cut before they were stored', () => {
		const diff = buildTestDataDiff(
			{ actual: [{ total: 1 }], expected: [{ total: 1 }], expectedColumns: [] },
			DEFAULT_TEST_COMPARISON_TOLERANCES,
			{ actual: 120, expected: 1 },
		);

		expect(diff).toMatchObject({ actualRowCount: 120, expectedRowCount: 1, isTruncated: true });
	});

	it('has nothing to show without an answer', () => {
		expect(buildTestDataDiff({ actual: null, expected: [{ total: 1 }], expectedColumns: [] })).toBeNull();
	});
});

describe('orderRecordsForComparison', () => {
	it('sorts the raw records the way the verdict sorts their normalized rows', () => {
		const records = [
			{ month: 'mar', total: '3,000' },
			{ month: 'jan', total: '1,000' },
			{ month: 'feb', total: '2,000' },
		];

		expect(orderRecordsForComparison(records, ['total'])).toEqual([records[1], records[2], records[0]]);
	});
});
