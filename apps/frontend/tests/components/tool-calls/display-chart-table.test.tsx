// @vitest-environment jsdom

import { QueryClientProvider, skipToken } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubResizeObserver } from '../../helpers/browser-stubs';
import { deferred } from '../../helpers/deferred';
import { createTestQueryClient } from '../../helpers/query-client';
import type { TableDisplayProps } from '@nao/shared/table-display';
import type { ComponentProps, ReactNode } from 'react';
import type { DataTableCard } from '@/components/data-table-card';
import { DisplayChartTable } from '@/components/tool-calls/display-chart-table';

const mocks = vi.hoisted(() => ({
	updateChart: vi.fn(),
	getTableTotalsOptions: vi.fn(),
	calculateTableTotals: vi.fn(),
	setMessages: vi.fn(),
	useSourceQuery: vi.fn(),
	returnedRowTotals: vi.fn(),
	matchingRowTotals: vi.fn(),
	skippedValueCounts: vi.fn(),
	nonFiniteRowIndexes: vi.fn(),
}));

vi.mock('@/main', () => ({
	trpc: {
		chart: {
			updateConfig: {
				mutationOptions: () => ({ mutationFn: mocks.updateChart }),
			},
			calculateTableTotals: {
				mutationOptions: (options: object) => ({
					...options,
					mutationFn: (input: unknown) => mocks.calculateTableTotals(input),
				}),
			},
			getTableTotalsOptions: {
				queryOptions: (input: unknown) =>
					input === skipToken
						? { queryKey: ['table-totals-options'], queryFn: skipToken }
						: {
								queryKey: ['table-totals-options', input],
								queryFn: () => mocks.getTableTotalsOptions(input),
							},
			},
		},
		story: {
			createVersion: {
				mutationOptions: () => ({ mutationFn: vi.fn() }),
			},
		},
	},
}));

vi.mock('@/contexts/agent.provider', () => ({
	useOptionalAgentActions: () => ({ isReadonly: false, setMessages: mocks.setMessages }),
	useAgentRunning: () => false,
	useAgentMessagesGetter: () => () => [],
}));

vi.mock('@/hooks/use-chat-id', () => ({ useChatId: () => 'chat-1' }));
vi.mock('@/hooks/use-story-ids', () => ({ useStoryIds: () => [] }));
vi.mock('@/hooks/use-source-query', () => ({ useSourceQuery: mocks.useSourceQuery }));
vi.mock('@/hooks/use-append-custom-story-block', () => ({
	useAppendCustomStoryBlock: () => ({
		mutate: vi.fn(),
		error: undefined,
		isPending: false,
	}),
}));
vi.mock('@/contexts/side-panel', () => ({
	useSidePanelActions: () => ({
		open: vi.fn(),
		getState: () => ({ isVisible: false }),
	}),
}));
vi.mock('@/components/side-panel/lazy-story-viewer', () => ({ LazyStoryViewer: () => null }));
vi.mock('@/components/data-table-card', () => ({
	DataTableCard: ({
		columnEditing,
		headerActions,
		nonFiniteRowIndexes,
		rowTotals,
	}: {
		columnEditing?: {
			columns: { key: string; label?: string }[];
			onChange: (columns: { key: string; label?: string }[]) => void;
			onCommit: (columns: { key: string; label?: string }[]) => void;
		};
		headerActions?: ReactNode;
		nonFiniteRowIndexes?: ComponentProps<typeof DataTableCard>['nonFiniteRowIndexes'];
		rowTotals?: TableDisplayProps['rowTotals'];
	}) => {
		mocks.nonFiniteRowIndexes(nonFiniteRowIndexes);
		mocks.returnedRowTotals(rowTotals?.matchingRowCount === undefined ? rowTotals?.values : undefined);
		mocks.matchingRowTotals(rowTotals?.matchingRowCount === undefined ? undefined : rowTotals);
		mocks.skippedValueCounts(rowTotals?.skippedValueCounts);
		if (!columnEditing) {
			return null;
		}
		return (
			<div>
				{headerActions}
				<button
					type='button'
					onClick={() => {
						const columns = columnEditing.columns.map((column, index) =>
							index === 0 ? { ...column, label: 'Customer ID' } : column,
						);
						columnEditing.onChange(columns);
						columnEditing.onCommit(columns);
					}}
				>
					Rename
				</button>
				<button
					type='button'
					onClick={() => {
						const columns = [...columnEditing.columns].reverse();
						columnEditing.onChange(columns);
						columnEditing.onCommit(columns);
					}}
				>
					Reorder
				</button>
			</div>
		);
	},
}));

describe('DisplayChartTable', () => {
	beforeEach(() => {
		mocks.updateChart.mockReset().mockResolvedValue(undefined);
		mocks.returnedRowTotals.mockClear();
		mocks.matchingRowTotals.mockClear();
		mocks.skippedValueCounts.mockClear();
		mocks.nonFiniteRowIndexes.mockClear();
		mocks.calculateTableTotals.mockReset();
		mocks.getTableTotalsOptions.mockReset().mockResolvedValue({
			summable_columns: ['revenue'],
			can_total_all_matching_rows: false,
		});
		mocks.useSourceQuery.mockReturnValue({
			sourceQuery: { toolCallId: 'query-call', output: {} },
			sourceData: { columns: ['customer_id', 'revenue'], data: [{ customer_id: 1, revenue: 10 }], row_count: 1 },
			isLoadingRows: false,
		});
	});

	afterEach(cleanup);

	it.each([
		{ name: 'full result', loaded: 120, returned: 120, showTotals: true, expected: 120 },
		{ name: 'SQL-limited result', loaded: 100, returned: 100, showTotals: true, expected: 100 },
		{ name: 'marked preview', loaded: 100, returned: 100, preview: true, showTotals: true },
		{ name: 'incomplete rows', loaded: 100, returned: 120, showTotals: true },
		{ name: 'disabled totals', loaded: 120, returned: 120, showTotals: false },
	])(
		'passes the correct returned-row totals for $name',
		async ({ loaded, returned, preview, showTotals, expected }) => {
			mocks.getTableTotalsOptions.mockResolvedValue({
				summable_columns: ['revenue', 'refunds', 'unavailable', 'stale_measure'],
				can_total_all_matching_rows: true,
			});
			mocks.useSourceQuery.mockReturnValue({
				sourceQuery: { toolCallId: 'query-call', output: {} },
				sourceData: {
					columns: ['customer_id', 'conversion_rate', 'revenue', 'refunds', 'unavailable', 'stale_measure'],
					data: Array.from({ length: loaded }, (_, index) => ({
						customer_id: index + 1,
						conversion_rate: 0.25,
						revenue: 1,
						refunds: index === 0 ? 0 : null,
						unavailable: null,
						stale_measure: index === 0 ? 10 : 'not numeric',
					})),
					row_count: returned,
					is_preview: preview,
					non_finite_value_counts: [['unavailable', returned]],
					non_finite_row_indexes: [['unavailable', [0]]],
				},
				isLoadingRows: false,
			});
			renderTable({
				chart_type: 'table',
				query_id: 'query-1',
				show_totals: showTotals,
			});

			expect(mocks.nonFiniteRowIndexes).toHaveBeenLastCalledWith(
				!preview && loaded === returned ? [['unavailable', [0]]] : undefined,
			);
			if (!showTotals) {
				expect(mocks.getTableTotalsOptions).not.toHaveBeenCalled();
				expect(mocks.calculateTableTotals).not.toHaveBeenCalled();
			} else if (expected === undefined) {
				expect(
					await screen.findByText(/Totals are unavailable until all returned rows are loaded/),
				).toBeTruthy();
			} else {
				await waitFor(() =>
					expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(
						new Map([
							['revenue', expected],
							['refunds', 0],
							['stale_measure', 10],
						]),
					),
				);
				expect(mocks.skippedValueCounts).toHaveBeenLastCalledWith(new Map([['stale_measure', loaded - 1]]));
				expect(mocks.getTableTotalsOptions).toHaveBeenCalledOnce();
				expect(mocks.getTableTotalsOptions).toHaveBeenCalledWith(
					expect.objectContaining({ toolCallId: 'tool-1', sourceToolCallId: 'query-call' }),
				);
				return;
			}
			expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(undefined);
		},
	);

	it.each([
		{ name: 'checked result with genuine nulls', metadata: { non_finite_value_counts: [] }, expected: 118 },
		{
			name: 'non-finite value and a genuine null after the preview',
			metadata: { non_finite_value_counts: [['revenue', 1]] },
			expected: 118,
			skipped: 1,
		},
		{ name: 'legacy result with an unflagged column', metadata: { non_finite_columns: [] }, expected: 118 },
		{ name: 'legacy result with a flagged column but no count', metadata: { non_finite_columns: ['revenue'] } },
		{ name: 'legacy result without metadata', metadata: {} },
		{
			name: 'invalid count larger than the number of blanks',
			metadata: { non_finite_value_counts: [['revenue', 3]] },
		},
	])('uses accurate subtotals for a $name', async ({ metadata, expected, skipped }) => {
		mocks.getTableTotalsOptions.mockResolvedValue({
			summable_columns: ['revenue', 'quantity'],
			can_total_all_matching_rows: false,
		});
		mocks.useSourceQuery.mockReturnValue({
			sourceQuery: { toolCallId: 'query-call', output: {} },
			sourceData: {
				columns: ['revenue', 'quantity'],
				data: Array.from({ length: 120 }, (_, index) => ({ revenue: index >= 118 ? null : 1, quantity: 1 })),
				row_count: 120,
				...metadata,
			},
			isLoadingRows: false,
		});
		renderTable({ chart_type: 'table', query_id: 'query-1', show_totals: true });

		const totals = new Map([['quantity', 120]]);
		if (expected !== undefined) {
			totals.set('revenue', expected);
		}
		await waitFor(() => expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(totals));
		expect(mocks.skippedValueCounts).toHaveBeenLastCalledWith(new Map(skipped ? [['revenue', skipped]] : []));
	});

	it('does not fall back to names or legacy chart metadata when the lookup finds no columns', async () => {
		mocks.getTableTotalsOptions.mockResolvedValue({ summable_columns: [], can_total_all_matching_rows: false });
		const legacyConfig = {
			chart_type: 'table' as const,
			query_id: 'query-1',
			show_totals: true,
			summable_columns: ['customer_id'],
		};
		renderTable(legacyConfig);

		expect(await screen.findByText(/No summable values were identified/)).toBeTruthy();
		expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(undefined);
	});

	it('loads eligibility again after the source SQL is edited in place', async () => {
		const config = { chart_type: 'table' as const, query_id: 'query-1', show_totals: true };
		const table = renderTable(config);
		await waitFor(() => expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(new Map([['revenue', 10]])));

		mocks.getTableTotalsOptions.mockResolvedValue({ summable_columns: [], can_total_all_matching_rows: false });
		mocks.useSourceQuery.mockReturnValue({
			sourceQuery: { toolCallId: 'query-call', output: { revision: 1 } },
			sourceData: { columns: ['customer_id', 'revenue'], data: [{ customer_id: 1, revenue: 20 }], row_count: 1 },
			isLoadingRows: false,
		});
		table.rerender(<DisplayChartTable toolCallId='tool-1' config={config} />);

		expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(undefined);
		expect(await screen.findByText(/No summable values were identified/)).toBeTruthy();
		expect(mocks.getTableTotalsOptions).toHaveBeenLastCalledWith(
			expect.objectContaining({ sourceToolCallId: 'query-call', revision: 1 }),
		);
	});

	it('shows when all matching rows is unavailable without blocking returned-row totals', async () => {
		stubResizeObserver();
		renderTable({ chart_type: 'table', query_id: 'query-1', show_totals: true });
		await waitFor(() => expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(new Map([['revenue', 10]])));

		fireEvent.click(screen.getByRole('button', { name: 'Edit table' }));
		fireEvent.click(await screen.findByRole('tab', { name: 'Totals' }));
		expect(screen.getByText('All matching rows is unavailable for this query.')).toBeTruthy();
		expect(screen.getByRole('switch', { name: 'Show totals row' }).getAttribute('aria-checked')).toBe('true');
		expect(screen.getByRole<HTMLInputElement>('radio', { name: 'All matching rows' }).disabled).toBe(true);
	});

	it('shows eligibility loading and runs matching totals only after explicit confirmation', async () => {
		stubResizeObserver();
		const eligibility = {
			summable_columns: ['revenue'],
			can_total_all_matching_rows: true,
		};
		const options = deferred<typeof eligibility>();
		const preferenceSave = deferred<void>();
		mocks.getTableTotalsOptions.mockReturnValue(options.promise);
		mocks.updateChart.mockReturnValueOnce(preferenceSave.promise);
		mocks.calculateTableTotals.mockResolvedValueOnce({ count: 120, sums: [['revenue', 120]] });
		renderTable({ chart_type: 'table', query_id: 'query-1' });
		fireEvent.click(screen.getByRole('button', { name: 'Edit table' }));
		fireEvent.click(await screen.findByRole('tab', { name: 'Totals' }));
		fireEvent.click(screen.getByRole('switch', { name: 'Show totals row' }));
		const returned = screen.getByRole<HTMLInputElement>('radio', { name: 'Returned rows' });
		const matching = screen.getByRole<HTMLInputElement>('radio', { name: 'All matching rows' });
		expect(returned.checked).toBe(true);
		expect(matching.disabled).toBe(true);
		expect(screen.getByRole('status').textContent).toMatch(/Checking whether all matching rows/);

		await act(async () => options.resolve(eligibility));
		await waitFor(() => expect(matching.disabled).toBe(false));
		fireEvent.click(matching);
		expect(matching.checked).toBe(true);
		expect(mocks.updateChart).not.toHaveBeenCalled();
		expect(mocks.calculateTableTotals).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole('button', { name: 'Calculate totals' }));
		await waitFor(() => expect(mocks.updateChart.mock.calls[0]?.[0].config.show_totals).toBe(true));
		expect(mocks.calculateTableTotals).not.toHaveBeenCalled();
		preferenceSave.resolve();
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(mocks.calculateTableTotals).toHaveBeenCalledExactlyOnceWith({
			toolCallId: 'tool-1',
			sourceToolCallId: 'query-call',
			revision: undefined,
		});
	});

	it('switches back to returned rows and ignores an in-flight result after the source changes', async () => {
		stubResizeObserver();
		mocks.getTableTotalsOptions.mockResolvedValue({
			summable_columns: ['revenue'],
			can_total_all_matching_rows: true,
		});
		const response = { count: 120, sums: [['revenue', 120]] };
		mocks.calculateTableTotals.mockResolvedValueOnce(response);
		const config = { chart_type: 'table' as const, query_id: 'query-1', show_totals: true };
		const table = renderTable(config);

		await openTotalsSettings();
		fireEvent.click(await findMatchingRowsOption());
		fireEvent.click(screen.getByRole('button', { name: 'Calculate totals' }));
		await waitFor(() =>
			expect(mocks.matchingRowTotals).toHaveBeenLastCalledWith({
				matchingRowCount: 120,
				values: new Map([['revenue', 120]]),
			}),
		);
		await openTotalsSettings();
		fireEvent.click(screen.getByRole('radio', { name: 'Returned rows' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(new Map([['revenue', 10]])));

		const pending = deferred<typeof response>();
		mocks.calculateTableTotals.mockReturnValueOnce(pending.promise);
		await openTotalsSettings();
		fireEvent.click(await findMatchingRowsOption());
		fireEvent.click(screen.getByRole('button', { name: 'Calculate totals' }));
		await screen.findByRole('button', { name: 'Calculating…' });
		expect(screen.getByText('Calculating totals in the warehouse…')).toBeTruthy();
		const previousSource = mocks.useSourceQuery();
		mocks.useSourceQuery.mockReturnValue({
			...previousSource,
			sourceQuery: { toolCallId: 'query-call', output: { revision: 1 } },
		});
		table.rerender(<DisplayChartTable toolCallId='tool-1' config={config} />);
		await act(async () => pending.resolve(response));
		await openTotalsSettings();
		expect(mocks.matchingRowTotals).toHaveBeenLastCalledWith(undefined);

		mocks.calculateTableTotals.mockRejectedValueOnce(new Error('Warehouse unavailable.'));
		fireEvent.click(await findMatchingRowsOption());
		fireEvent.click(screen.getByRole('button', { name: 'Calculate totals' }));
		expect((await screen.findByRole('alert')).textContent).toBe('Warehouse unavailable.');
		expect(mocks.matchingRowTotals).toHaveBeenLastCalledWith(undefined);
		expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(new Map([['revenue', 10]]));
		expect(mocks.calculateTableTotals).toHaveBeenCalledTimes(3);
	});

	it('saves one table-wide totals preference alongside conditional formatting and preserves it when reordering', async () => {
		stubResizeObserver();
		mocks.updateChart.mockReset().mockResolvedValue(undefined);
		const formats = { revenue: { type: 'threshold', operator: '>=', value: 5, color: 'rgb(1, 2, 3)' } } as const;
		renderTable({
			chart_type: 'table',
			query_id: 'query-1',
			conditional_formats: formats,
		});

		fireEvent.click(screen.getByRole('button', { name: 'Edit table' }));
		fireEvent.click(await screen.findByRole('tab', { name: 'Totals' }));
		const toggle = screen.getByRole('switch', { name: 'Show totals row' });
		expect(toggle.getAttribute('aria-checked')).toBe('false');
		expect(screen.queryByRole('tablist', { name: 'Table columns' })).toBeNull();
		fireEvent.click(toggle);
		expect(toggle.getAttribute('aria-checked')).toBe('true');
		expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
		expect(mocks.updateChart).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(mocks.updateChart).toHaveBeenCalledTimes(1));
		expect(mocks.updateChart.mock.calls[0]?.[0].config).toMatchObject({
			show_totals: true,
			conditional_formats: formats,
		});

		fireEvent.click(await screen.findByRole('button', { name: 'Reorder' }));
		await waitFor(() => expect(mocks.updateChart).toHaveBeenCalledTimes(2));
		expect(mocks.updateChart.mock.calls[1]?.[0].config).toMatchObject({
			columns: [{ key: 'revenue' }, { key: 'customer_id' }],
			show_totals: true,
		});
	});

	it('queues direct column edits and persists the latest complete configuration', async () => {
		const firstSave = deferred<void>();
		const secondSave = deferred<void>();
		mocks.updateChart
			.mockReset()
			.mockImplementationOnce(() => firstSave.promise)
			.mockImplementationOnce(() => secondSave.promise);

		renderTable();
		fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
		await waitFor(() => expect(mocks.updateChart).toHaveBeenCalledTimes(1));

		fireEvent.click(screen.getByRole('button', { name: 'Reorder' }));
		expect(mocks.updateChart).toHaveBeenCalledTimes(1);

		firstSave.resolve();
		await waitFor(() => expect(mocks.updateChart).toHaveBeenCalledTimes(2));
		expect(mocks.updateChart.mock.calls[1]?.[0].config.columns).toEqual([
			{ key: 'revenue' },
			{ key: 'customer_id', label: 'Customer ID' },
		]);
		expect(mocks.updateChart.mock.calls[1]?.[0].config.original_columns).toEqual([
			{ key: 'customer_id' },
			{ key: 'revenue' },
		]);

		secondSave.resolve();
	});

	it('reverts to the initial configured subset and labels', async () => {
		mocks.updateChart.mockReset().mockResolvedValue(undefined);

		renderTable({
			chart_type: 'table',
			query_id: 'query-1',
			columns: [{ key: 'revenue', label: 'Sales' }],
		});

		expect(screen.queryByRole('button', { name: 'Revert to original' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
		await waitFor(() => expect(screen.getByRole('button', { name: 'Revert to original' })).toBeTruthy());
		fireEvent.click(screen.getByRole('button', { name: 'Revert to original' }));

		await waitFor(() => expect(mocks.updateChart).toHaveBeenCalledTimes(2));
		expect(mocks.updateChart.mock.calls[1]?.[0].config.columns).toEqual([{ key: 'revenue', label: 'Sales' }]);
		expect(mocks.updateChart.mock.calls[1]?.[0].config.original_columns).toEqual([
			{ key: 'revenue', label: 'Sales' },
		]);
	});

	it('can revert persisted column edits after reopening', async () => {
		mocks.updateChart.mockReset().mockResolvedValue(undefined);

		renderTable({
			chart_type: 'table',
			query_id: 'query-1',
			columns: [{ key: 'revenue', label: 'Net sales' }],
			original_columns: [{ key: 'revenue', label: 'Sales' }],
		});

		fireEvent.click(screen.getByRole('button', { name: 'Revert to original' }));

		await waitFor(() => expect(mocks.updateChart).toHaveBeenCalledTimes(1));
		expect(mocks.updateChart.mock.calls[0]?.[0].config).toMatchObject({
			columns: [{ key: 'revenue', label: 'Sales' }],
			original_columns: [{ key: 'revenue', label: 'Sales' }],
		});
	});
});

async function openTotalsSettings() {
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	fireEvent.click(screen.getByRole('button', { name: 'Edit table' }));
	fireEvent.click(await screen.findByRole('tab', { name: 'Totals' }));
}

function findMatchingRowsOption() {
	return waitFor(() => {
		const option = screen.getByRole<HTMLInputElement>('radio', { name: 'All matching rows' });
		expect(option.disabled).toBe(false);
		return option;
	});
}

function renderTable(
	config: ComponentProps<typeof DisplayChartTable>['config'] = {
		chart_type: 'table',
		query_id: 'query-1',
	},
) {
	const client = createTestQueryClient();
	return render(<DisplayChartTable toolCallId='tool-1' config={config} />, {
		wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
	});
}
