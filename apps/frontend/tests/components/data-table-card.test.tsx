// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '../helpers/query-client';
import type { ReactNode } from 'react';
import type { EditableTableColumn } from '@/components/data-table-card';
import { DataTableCard } from '@/components/data-table-card';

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
		vi.restoreAllMocks();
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

function renderCard(children: ReactNode) {
	return render(<QueryClientProvider client={createTestQueryClient()}>{children}</QueryClientProvider>);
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
