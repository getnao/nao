// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openDropdownMenu } from '../helpers/dropdown-menu';
import { createTestQueryClient } from '../helpers/query-client';
import type { ReactNode } from 'react';
import type { EditableTableColumn } from '@/components/data-table-card';
import type * as TableExport from '@/lib/table-export';
import { DataTableCard } from '@/components/data-table-card';

const { downloadCsv } = vi.hoisted(() => ({ downloadCsv: vi.fn() }));

vi.mock('@/lib/table-export', async (importOriginal) => ({
	...(await importOriginal<typeof TableExport>()),
	downloadCsv,
}));

vi.mock('@/main', () => ({
	trpc: {
		analyticsEvent: {
			logChatDownload: {
				mutationOptions: () => ({ mutationFn: vi.fn() }),
			},
		},
		project: {
			getDisplaySettings: {
				queryOptions: () => ({
					queryKey: ['project', 'display-settings'],
					queryFn: () => Promise.resolve({}),
				}),
			},
		},
	},
}));

describe('DataTableCard', () => {
	afterEach(() => {
		cleanup();
		downloadCsv.mockClear();
		vi.restoreAllMocks();
	});

	it.each([
		{ rowCount: 120, total: 120, scope: 'returned', skipped: 0 },
		{ rowCount: 100, total: 100, scope: 'returned', skipped: 0 },
		{ rowCount: 100, total: 120, scope: 'matching', skipped: 0 },
		{ rowCount: 120, total: 119, scope: 'returned', skipped: 1 },
	] as const)('keeps $scope totals across pages and fullscreen', ({ rowCount, total, scope, skipped }) => {
		const data = Array.from({ length: rowCount }, (_, index) => ({
			customer_id: index + 1,
			conversion_rate: 0.25,
			revenue: index < rowCount - skipped ? 1 : null,
		}));
		const rowTotals = {
			values: new Map([['revenue', String(total)]]),
			scope,
			...(skipped > 0 && { skippedValueCounts: new Map([['revenue', skipped]]) }),
		};
		const { rerender } = renderCard(
			<DataTableCard columns={['customer_id', 'conversion_rate', 'revenue']} data={data} rowTotals={rowTotals} />,
		);
		const footerValue = skipped > 0 ? `Subtotal${total}1 unreadable value skipped` : String(total);
		const footerCells = ['Σ', '', '', footerValue];
		const totalsLabel = scope === 'matching' ? 'Totals: all results' : 'Totals: returned rows';
		const rowCountSummary = `${rowCount} rows · ${totalsLabel}`;
		expect(readTotalsFooter(screen.getByRole('table'))).toEqual(footerCells);
		expect(screen.getByRole('rowheader', { name: totalsLabel }).textContent).toBe('Σ');
		expect(screen.getByText(rowCountSummary)).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Go to last page' }));
		expect(screen.getByText(`Page ${rowCount / 10} of ${rowCount / 10}`)).toBeTruthy();
		expect(readTotalsFooter(screen.getByRole('table'))).toEqual(footerCells);

		rerender(
			<DataTableCard
				columns={['revenue', 'customer_id', 'conversion_rate']}
				columnLabels={{ revenue: 'Sales ($)' }}
				data={data}
				rowTotals={rowTotals}
			/>,
		);
		fireEvent.click(screen.getByRole('button', { name: 'Sales ($)' }));
		const reorderedFooter = ['Σ', footerValue, '', ''];
		expect(readTotalsFooter(screen.getByRole('table'))).toEqual(reorderedFooter);

		fireEvent.click(screen.getByRole('button', { name: 'View fullscreen' }));
		const fullscreen = within(screen.getByRole('dialog'));
		expect(readTotalsFooter(fullscreen.getByRole('table'))).toEqual(reorderedFooter);
		expect(fullscreen.getByText(rowCountSummary)).toBeTruthy();
	});

	it('keeps unreadable cells on the original rows when paging, sorting, reordering, and going fullscreen', () => {
		const data = Array.from({ length: 120 }, (_, index) => ({
			customer_id: index + 1,
			revenue: index >= 118 ? null : index === 117 ? 0 : 1,
		}));
		const props = { data, nonFiniteRowIndexes: [['revenue', [119]]] as [string, number[]][] };
		const { rerender } = renderCard(<DataTableCard columns={['customer_id', 'revenue']} {...props} />);

		expect(screen.queryByText('Unreadable')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Go to last page' }));
		expect(screen.getByRole('row', { name: '120 120 Unreadable' })).toBeTruthy();
		expect(screen.getByRole('row', { name: '119 119 NULL' })).toBeTruthy();
		expect(screen.getByRole('row', { name: '118 118 0' })).toBeTruthy();

		rerender(<DataTableCard columns={['revenue', 'customer_id']} columnLabels={{ revenue: 'Sales' }} {...props} />);
		expect(screen.getByRole('row', { name: '120 Unreadable 120' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Customer Id' }));
		fireEvent.click(screen.getByRole('button', { name: 'Customer Id' }));
		expect(screen.getByRole('row', { name: '1 Unreadable 120' })).toBeTruthy();
		expect(screen.getByRole('row', { name: '2 NULL 119' })).toBeTruthy();
		expect(screen.getByRole('row', { name: '3 0 118' })).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'View fullscreen' }));
		const fullscreen = within(screen.getByRole('dialog'));
		fireEvent.click(fullscreen.getByRole('button', { name: 'Go to last page' }));
		expect(fullscreen.getByRole('row', { name: '120 Unreadable 120' })).toBeTruthy();
	});

	it('leaves table-only labels and the totals footer out of raw CSV exports', async () => {
		renderCard(
			<DataTableCard
				columns={['revenue']}
				data={[{ revenue: 1 }, { revenue: null }]}
				nonFiniteRowIndexes={[['revenue', [1]]]}
				rowTotals={{ values: new Map([['revenue', '3']]), scope: 'matching' }}
			/>,
		);
		expect(readTotalsFooter(screen.getByRole('table'))).toEqual(['Σ', '3']);
		expect(screen.getByText('2 rows · Totals: all results')).toBeTruthy();

		openDropdownMenu('Export data');
		fireEvent.click(await screen.findByRole('menuitem', { name: 'CSV' }));

		expect(downloadCsv).toHaveBeenCalledWith('table.csv', 'revenue\n1\nNULL');
	});

	it('commits an edited column label on blur', () => {
		const onCommit = vi.fn();
		renderCard(<EditableTableHarness onCommit={onCommit} />);

		expect(screen.getByLabelText('Display label for revenue').classList.contains('text-left')).toBe(true);
		const label = screen.getByLabelText('Display label for customer_id');
		fireEvent.change(label, { target: { value: 'Customer ID' } });
		fireEvent.blur(label);

		expect(onCommit).toHaveBeenCalledWith([
			{ key: 'customer_id', label: 'Customer ID' },
			{ key: 'revenue', label: 'Revenue' },
		]);
	});

	it.each([
		['Display label for revenue', false],
		['Sort by Revenue', false],
		['Reorder revenue', true],
	])('starts a pointer drag from %s: %s', (targetLabel, shouldDrag) => {
		stubColumnRects();
		renderCard(<EditableTableHarness onCommit={vi.fn()} />);

		const header = screen.getByRole('button', { name: 'Reorder revenue' });
		fireEvent.pointerDown(screen.getByLabelText(targetLabel), { button: 0, isPrimary: true, clientX: 20 });
		fireEvent.pointerMove(document, { clientX: 40 });
		const isDragging = header.getAttribute('aria-pressed') === 'true';
		fireEvent.pointerUp(document);

		expect(isDragging).toBe(shouldDrag);
	});

	it('moves the whole table column order and commits it after keyboard dragging', async () => {
		stubColumnRects();
		const onCommit = vi.fn();
		renderCard(<EditableTableHarness onCommit={onCommit} />);

		const revenueHandle = screen.getByRole('button', { name: 'Reorder revenue' });
		revenueHandle.focus();
		fireEvent.keyDown(revenueHandle, { key: ' ', code: 'Space' });
		await waitFor(() => expect(revenueHandle.getAttribute('aria-pressed')).toBe('true'));
		expect(screen.getAllByText('10')).toHaveLength(2);
		fireEvent.keyDown(document, { key: 'ArrowLeft', code: 'ArrowLeft' });
		const customerHeader = screen.getByLabelText('Display label for customer_id').closest('th');
		const customerCell = document.querySelector<HTMLElement>(
			'[data-nao-part="cell"][data-nao-part-series="customer_id"]',
		);
		await waitFor(() => expect(customerHeader?.style.transform).not.toBe(''));
		expect(customerCell?.style.transform).toBe(customerHeader?.style.transform);
		fireEvent.keyDown(document, { key: ' ', code: 'Space' });

		await waitFor(() =>
			expect(screen.getAllByRole('textbox').map((input) => input.getAttribute('aria-label'))).toEqual([
				'Display label for revenue',
				'Display label for customer_id',
			]),
		);
		expect(onCommit).toHaveBeenCalledWith([{ key: 'revenue', label: 'Revenue' }, { key: 'customer_id' }]);
	});

	it('uses the sorted visible rows in the dragged column', async () => {
		stubColumnRects();
		const columns = [{ key: 'customer_id' }, { key: 'revenue', label: 'Revenue' }];
		renderCard(
			<DataTableCard
				columns={columns.map(({ key }) => key)}
				data={[
					{ customer_id: 1, revenue: 10 },
					{ customer_id: 2, revenue: 20 },
				]}
				maxRowsBeforePagination={1}
				columnEditing={{ columns, onChange: vi.fn(), onCommit: vi.fn() }}
			/>,
		);

		const sortRevenue = screen.getByRole('button', { name: 'Sort by Revenue' });
		fireEvent.click(sortRevenue);
		fireEvent.click(sortRevenue);
		await waitFor(() => expect(screen.getByText('20')).toBeTruthy());

		const revenueHeader = screen.getByRole('button', { name: 'Reorder revenue' });
		revenueHeader.focus();
		fireEvent.keyDown(revenueHeader, { key: ' ', code: 'Space' });

		await waitFor(() => expect(screen.getAllByText('20')).toHaveLength(2));
		expect(screen.queryByText('10')).toBeNull();
	});
});

function EditableTableHarness({ onCommit }: { onCommit: (columns: EditableTableColumn[]) => void }) {
	const [columns, setColumns] = useState<EditableTableColumn[]>([
		{ key: 'customer_id' },
		{ key: 'revenue', label: 'Revenue' },
	]);

	return (
		<DataTableCard
			columns={columns.map(({ key }) => key)}
			columnLabels={Object.fromEntries(
				columns.flatMap(({ key, label }) => (label === undefined ? [] : [[key, label]])),
			)}
			data={[{ customer_id: 1, revenue: 10 }]}
			columnEditing={{ columns, onChange: setColumns, onCommit }}
		/>
	);
}

function renderCard(card: ReactNode) {
	const queryClient = createTestQueryClient();
	return render(card, {
		wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
	});
}

function readTotalsFooter(table: HTMLElement): (string | null)[] {
	const cells = (table as HTMLTableElement).tFoot?.rows[0]?.cells ?? [];
	return Array.from(cells, (cell) => cell.textContent);
}

function stubColumnRects() {
	vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
		const left = this.textContent?.includes('Revenue') ? 160 : 0;
		return {
			x: left,
			y: 0,
			top: 0,
			left,
			right: left + 160,
			bottom: 40,
			width: 160,
			height: 40,
			toJSON: () => ({}),
		};
	});
}
