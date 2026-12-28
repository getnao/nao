// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { TestDataDiff } from '@/components/settings/test-run-types';
import { TestDataDiffView } from '@/components/settings/test-data-diff';

const SIDES = { removed: 'main', added: 'improve-revenue' };

const DIFF: TestDataDiff = {
	columns: ['month', 'total'],
	missingColumns: [],
	extraColumns: ['orders'],
	expectedRowCount: 3,
	actualRowCount: 3,
	isTruncated: false,
	rows: [
		{ expected: ['feb', 210], actual: ['feb', 200], statuses: ['match', 'differ'] },
		{ expected: ['jan', 100], actual: ['jan', 100], statuses: ['match', 'match'] },
		{ expected: ['mar', 300], actual: null, statuses: null },
		{ expected: null, actual: ['may', 500], statuses: null },
	],
	tolerances: { decimals: 2, rtol: 0.001, atol: 0 },
};

describe('TestDataDiffView', () => {
	afterEach(cleanup);

	it('sums up the differences above the grid', () => {
		render(<TestDataDiffView diff={DIFF} sides={SIDES} />);

		expect(
			screen.getByText('1 value differs · 1 row missing from improve-revenue · 1 row not in main'),
		).toBeTruthy();
		expect(screen.getByText('Not compared: orders, only in improve-revenue.')).toBeTruthy();
	});

	it('counts a column the answer lacks once, not as a changed value on every row', () => {
		const diff = {
			...DIFF,
			missingColumns: ['total'],
			rows: [{ expected: ['jan', 100], actual: ['jan', null], statuses: ['match', 'differ'] }],
		} as TestDataDiff;
		render(<TestDataDiffView diff={diff} sides={SIDES} />);

		expect(screen.getByRole('paragraph').textContent).toBe('1 column missing from improve-revenue');
	});

	it.each([
		{ isTruncated: false, summary: 'All 1 row match.' },
		{ isTruncated: true, summary: 'In the first 1 row: everything matches.' },
	])('says when every stored row matches, truncated: $isTruncated', ({ isTruncated, summary }) => {
		render(<TestDataDiffView diff={{ ...DIFF, rows: [DIFF.rows[1]], isTruncated }} sides={SIDES} />);

		expect(screen.getByRole('paragraph').textContent).toBe(summary);
	});

	it('shows a changed value next to the one it should match, and says which rows only one side has', () => {
		render(<TestDataDiffView diff={DIFF} sides={SIDES} />);

		expect(screen.getByText('200').closest('td')?.textContent).toBe('200main 210');
		expect(readColumn(2)).toEqual(['', '', 'missing from improve-revenue', 'not in main']);
	});

	it('says how numbers were compared and links to the comparison settings when a number differs', () => {
		const ratio = { expected: ['jan', 0.0036], actual: ['jan', 0.36], statuses: ['match', 'differ'] };
		render(<TestDataDiffView diff={{ ...DIFF, extraColumns: [], rows: [ratio] } as TestDataDiff} sides={SIDES} />);

		const cell = screen.getByText('0.36').closest('td');
		expect(cell?.textContent).toBe('0.36main 0.0036');
		expect(cell?.firstElementChild?.getAttribute('title')).toContain('rounded to 2 decimals');
		expect(screen.getByText(/^Floats rounded/).textContent).toBe(
			'Floats rounded to 2 decimals (at least 2 significant digits), then numbers compared with rtol 0.001 and atol 0. Set in test.comparison',
		);
		expect(screen.getByRole('link', { name: 'Set in test.comparison' }).getAttribute('href')).toContain(
			'#comparison-tolerances',
		);
	});

	it('does not mention rounding when the project sets no decimals', () => {
		render(<TestDataDiffView diff={{ ...DIFF, tolerances: { rtol: 0.001, atol: 0 } }} sides={SIDES} />);

		expect(screen.getByText(/compared with rtol/).textContent).toBe(
			'Numbers compared with rtol 0.001 and atol 0. Set in test.comparison',
		);
	});

	it('leaves the comparison settings out when no number differs', () => {
		render(<TestDataDiffView diff={{ ...DIFF, extraColumns: [], rows: [DIFF.rows[1]] }} sides={SIDES} />);

		expect(screen.queryByText(/^Floats rounded/)).toBeNull();
	});

	it('numbers every row, like a spreadsheet', () => {
		render(<TestDataDiffView diff={DIFF} sides={SIDES} />);

		expect(readColumn(-1)).toEqual(['1', '2', '3', '4']);
	});

	it('sorts the rows by a column, as numbers', () => {
		render(<TestDataDiffView diff={DIFF} sides={SIDES} />);

		fireEvent.click(screen.getByRole('button', { name: 'total' }));

		expect(readColumn(0)).toEqual(['jan', 'feb', 'mar', 'may']);
	});

	it("sorts a row by the answer's value even when the answer is null", () => {
		const rows = [...DIFF.rows, { expected: ['apr', 50], actual: ['apr', null], statuses: ['match', 'differ'] }];
		render(<TestDataDiffView diff={{ ...DIFF, rows } as TestDataDiff} sides={SIDES} />);

		fireEvent.click(screen.getByRole('button', { name: 'total' }));

		expect(readColumn(0)).toEqual(['jan', 'feb', 'mar', 'may', 'apr']);
	});

	it('sizes each column to its header and its longest value, both sides of a changed one', () => {
		const changedDate = {
			expected: ['2018-04-01T00:00:00', 1],
			actual: ['2018-04-01', 1],
			statuses: ['differ', 'match'],
		};
		render(<TestDataDiffView diff={{ ...DIFF, rows: [changedDate] } as TestDataDiff} sides={SIDES} />);

		const [month, total] = screen.getAllByRole('columnheader').slice(1, 3) as HTMLElement[];
		expect(parseFloat(month.style.width)).toBeGreaterThan(200);
		expect(parseFloat(total.style.width)).toBeLessThan(80);
	});

	it('says when neither side has rows', () => {
		render(<TestDataDiffView diff={{ ...DIFF, extraColumns: [], rows: [] }} sides={SIDES} />);

		expect(screen.getByText('No rows on either side.')).toBeTruthy();
	});
});

function readColumn(index: number): string[] {
	return screen
		.getAllByRole('row')
		.slice(1)
		.map((row) => row.querySelectorAll('td')[index + 1]?.textContent ?? '');
}
