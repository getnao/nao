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
import type { ResolvedStory } from '@/hooks/use-mentioned-stories';
import { DisplayChartTable } from '@/components/tool-calls/display-chart-table';

const mocks = vi.hoisted(() => ({
	updateChart: vi.fn(),
	getTableTotalsOptions: vi.fn(),
	calculateTableTotals: vi.fn(),
	setMessages: vi.fn(),
	useSourceQuery: vi.fn(),
	returnedRowTotals: vi.fn(),
	matchingRowTotals: vi.fn(),
	approximateColumns: vi.fn(),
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
	},
}));

vi.mock('@/contexts/agent.provider', () => ({
	useOptionalAgentActions: () => ({ isReadonly: false, setMessages: mocks.setMessages }),
	useAgentRunning: () => false,
	useAgentMessagesGetter: () => () => [],
}));

vi.mock('@/hooks/use-chat-id', () => ({ useChatId: () => 'chat-1' }));
vi.mock('@/hooks/use-source-query', () => ({ useSourceQuery: mocks.useSourceQuery }));
vi.mock('@/hooks/use-mentioned-stories', () => ({
	useEditableChatStories: (): ResolvedStory[] => [
		{
			storyId: 'story-1',
			chatId: 'chat-1',
			slug: 'customers',
			title: 'Customers',
			format: 'custom',
			appKind: 'react',
			summary: { segments: [] },
			isOwner: true,
			canEdit: true,
			isArchived: false,
			projectId: 'project-1',
		},
	],
}));
vi.mock('@/components/add-to-story-menu', () => ({
	AddChartToStoryMenu: ({ children }: { children: ReactNode }) => children,
}));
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
		mocks.returnedRowTotals(rowTotals?.scope === 'matching' ? undefined : rowTotals?.values);
		mocks.matchingRowTotals(rowTotals?.scope === 'matching' ? rowTotals : undefined);
		mocks.approximateColumns(rowTotals?.approximateColumns);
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
		mocks.approximateColumns.mockClear();
		mocks.skippedValueCounts.mockClear();
		mocks.nonFiniteRowIndexes.mockClear();
		mocks.calculateTableTotals.mockReset();
		mocks.getTableTotalsOptions.mockReset().mockResolvedValue({
			summable_columns: ['revenue'],
			can_total_all_matching_rows: false,
		});
		mocks.useSourceQuery.mockReturnValue({
			sourceQuery: { toolCallId: 'query-call', output: {} },
			sourceData: {
				columns: ['customer_id', 'revenue'],
				data: [{ customer_id: 1, revenue: 10 }],
				row_count: 1,
				exact_column_sums: [['revenue', '10']],
			},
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
					exact_column_sums: [
						['customer_id', '7260'],
						['revenue', String(returned)],
					],
					approximate_column_sums: [
						['refunds', '0'],
						['conversion_rate', '30'],
					],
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
							['revenue', String(expected)],
							['refunds', '0'],
						]),
					),
				);
				expect(mocks.approximateColumns).toHaveBeenLastCalledWith(new Set(['refunds']));
				expect(mocks.skippedValueCounts).toHaveBeenLastCalledWith(new Map());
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
		{ name: 'exact value with a known unreadable cell', exactSums: [['revenue', '123456789012345.68']] },
		{ name: 'legacy result without exact sums', exactSums: undefined },
		{ name: 'result without an exact total for this column', exactSums: [] },
	])('only shows a returned-row subtotal for a $name when it can be verified', async ({ exactSums }) => {
		mocks.getTableTotalsOptions.mockResolvedValue({
			summable_columns: ['revenue'],
			can_total_all_matching_rows: false,
		});
		mocks.useSourceQuery.mockReturnValue({
			sourceQuery: { toolCallId: 'query-call', output: {} },
			sourceData: {
				columns: ['revenue'],
				data: [{ revenue: 123456789012345.67 }, { revenue: null }],
				row_count: 2,
				exact_column_sums: exactSums,
				non_finite_value_counts: [['revenue', 1]],
			},
			isLoadingRows: false,
		});
		renderTable({ chart_type: 'table', query_id: 'query-1', show_totals: true });

		if (!exactSums?.length) {
			expect(await screen.findByText(exactSums ? /Totals aren’t available/ : /Rerun the query/)).toBeTruthy();
			expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(undefined);
			return;
		}
		await waitFor(() =>
			expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(new Map([['revenue', '123456789012345.68']])),
		);
		expect(mocks.skippedValueCounts).toHaveBeenLastCalledWith(new Map([['revenue', 1]]));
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
		await waitFor(() => expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(new Map([['revenue', '10']])));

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

	it('shows when totals for all results are unavailable without blocking returned-row totals', async () => {
		stubResizeObserver();
		renderTable({ chart_type: 'table', query_id: 'query-1', show_totals: true });
		await waitFor(() => expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(new Map([['revenue', '10']])));

		fireEvent.click(screen.getByRole('button', { name: 'Edit table' }));
		fireEvent.click(await screen.findByRole('tab', { name: 'Totals' }));
		expect(screen.getByText('Totals for all results are unavailable for this query.')).toBeTruthy();
		expect(screen.getByRole('switch', { name: 'Show totals row' }).getAttribute('aria-checked')).toBe('true');
		expect(screen.getByRole<HTMLInputElement>('radio', { name: 'All results' }).disabled).toBe(true);
	});

	it('persists matching scope across reopening and calculates only when requested', async () => {
		stubResizeObserver();
		const eligibility = {
			summable_columns: ['revenue'],
			can_total_all_matching_rows: true,
		};
		const options = deferred<typeof eligibility>();
		const preferenceSave = deferred<void>();
		mocks.getTableTotalsOptions.mockReturnValue(options.promise);
		mocks.updateChart.mockReturnValueOnce(preferenceSave.promise);
		mocks.calculateTableTotals.mockResolvedValueOnce({ count: '120', sums: [['revenue', '120']] });
		const table = renderTable({ chart_type: 'table', query_id: 'query-1' });
		fireEvent.click(screen.getByRole('button', { name: 'Edit table' }));
		fireEvent.click(await screen.findByRole('tab', { name: 'Totals' }));
		fireEvent.click(screen.getByRole('switch', { name: 'Show totals row' }));
		const returned = screen.getByRole<HTMLInputElement>('radio', { name: 'Returned rows' });
		const matching = screen.getByRole<HTMLInputElement>('radio', {
			name: 'All results',
			description: /Include rows beyond the table’s limit, using the same filters\./,
		});
		expect(returned.checked).toBe(true);
		expect(matching.disabled).toBe(true);
		expect(screen.getByRole('status').textContent).toMatch(/Checking whether all results/);

		await act(async () => options.resolve(eligibility));
		await waitFor(() => expect(matching.disabled).toBe(false));
		fireEvent.click(matching);
		expect(matching.checked).toBe(true);
		expect(mocks.updateChart).not.toHaveBeenCalled();
		expect(mocks.calculateTableTotals).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole('button', { name: 'Calculate totals' }));
		await waitFor(() =>
			expect(mocks.updateChart.mock.calls[0]?.[0].config).toMatchObject({
				show_totals: true,
				totals_scope: 'matching',
			}),
		);
		expect(mocks.calculateTableTotals).not.toHaveBeenCalled();
		preferenceSave.resolve();
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(mocks.calculateTableTotals).toHaveBeenCalledExactlyOnceWith({
			toolCallId: 'tool-1',
			sourceToolCallId: 'query-call',
			revision: undefined,
		});

		const savedConfig = mocks.updateChart.mock.calls[0]?.[0].config;
		table.unmount();
		renderTable(savedConfig);
		await screen.findByRole('button', { name: 'Recalculate totals' });
		expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(undefined);
		expect(mocks.calculateTableTotals).toHaveBeenCalledTimes(1);

		await openTotalsSettings();
		expect((await findAllResultsOption()).checked).toBe(true);
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(mocks.calculateTableTotals).toHaveBeenCalledTimes(1);

		mocks.calculateTableTotals.mockResolvedValueOnce({
			count: '120',
			sums: [['revenue', '120']],
			approximate_columns: ['revenue'],
		});
		fireEvent.click(screen.getByRole('button', { name: 'Recalculate totals' }));
		await waitFor(() =>
			expect(mocks.matchingRowTotals).toHaveBeenLastCalledWith({
				scope: 'matching',
				values: new Map([['revenue', '120']]),
				approximateColumns: new Set(['revenue']),
			}),
		);
		expect(mocks.calculateTableTotals).toHaveBeenCalledTimes(2);
	});

	it('keeps matching scope when recalculation fails or the source changes, until returned rows are saved', async () => {
		stubResizeObserver();
		mocks.getTableTotalsOptions.mockResolvedValue({
			summable_columns: ['revenue'],
			can_total_all_matching_rows: true,
		});
		const response = { count: '120', sums: [['revenue', '120']] };
		const config = {
			chart_type: 'table' as const,
			query_id: 'query-1',
			show_totals: true,
			totals_scope: 'matching' as const,
		};
		const table = renderTable(config);
		const pending = deferred<typeof response>();
		mocks.calculateTableTotals.mockReturnValueOnce(pending.promise);

		fireEvent.click(await screen.findByRole('button', { name: 'Recalculate totals' }));
		expect(await screen.findByText('Calculating totals in the warehouse…')).toBeTruthy();
		const previousSource = mocks.useSourceQuery();
		mocks.useSourceQuery.mockReturnValue({
			...previousSource,
			sourceQuery: { toolCallId: 'query-call', output: { revision: 1 } },
		});
		table.rerender(<DisplayChartTable toolCallId='tool-1' config={config} />);
		await act(async () => pending.resolve(response));
		expect(mocks.matchingRowTotals).toHaveBeenLastCalledWith(undefined);

		mocks.calculateTableTotals.mockRejectedValueOnce(new Error('Warehouse unavailable.'));
		fireEvent.click(await screen.findByRole('button', { name: 'Recalculate totals' }));
		expect((await screen.findByRole('alert')).textContent).toBe('Warehouse unavailable.');
		expect(mocks.matchingRowTotals).toHaveBeenLastCalledWith(undefined);
		expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(undefined);

		await openTotalsSettings();
		expect((await findAllResultsOption()).checked).toBe(true);
		fireEvent.click(screen.getByRole('radio', { name: 'Returned rows' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		const savedConfig = mocks.updateChart.mock.calls[0]?.[0].config;
		expect(savedConfig.totals_scope).toBe('returned');
		table.rerender(<DisplayChartTable toolCallId='tool-1' config={savedConfig} />);
		await waitFor(() => expect(mocks.returnedRowTotals).toHaveBeenLastCalledWith(new Map([['revenue', '10']])));
		expect(mocks.calculateTableTotals).toHaveBeenCalledTimes(2);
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
			totals_scope: 'returned',
			conditional_formats: formats,
		});

		fireEvent.click(await screen.findByRole('button', { name: 'Reorder' }));
		await waitFor(() => expect(mocks.updateChart).toHaveBeenCalledTimes(2));
		expect(mocks.updateChart.mock.calls[1]?.[0].config).toMatchObject({
			columns: [{ key: 'revenue' }, { key: 'customer_id' }],
			show_totals: true,
			totals_scope: 'returned',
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
		const addToStory = screen.getByRole('button', { name: 'Add to story' });
		expect(addToStory).toHaveProperty('disabled', false);
		fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
		await waitFor(() => expect(mocks.updateChart).toHaveBeenCalledTimes(1));
		expect(addToStory).toHaveProperty('disabled', true);

		fireEvent.click(screen.getByRole('button', { name: 'Reorder' }));
		expect(mocks.updateChart).toHaveBeenCalledTimes(1);

		firstSave.resolve();
		await waitFor(() => expect(mocks.updateChart).toHaveBeenCalledTimes(2));
		expect(addToStory).toHaveProperty('disabled', true);
		expect(mocks.updateChart.mock.calls[1]?.[0].config.columns).toEqual([
			{ key: 'revenue' },
			{ key: 'customer_id', label: 'Customer ID' },
		]);
		expect(mocks.updateChart.mock.calls[1]?.[0].config.original_columns).toEqual([
			{ key: 'customer_id' },
			{ key: 'revenue' },
		]);

		secondSave.resolve();
		await waitFor(() => expect(addToStory).toHaveProperty('disabled', false));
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

function findAllResultsOption() {
	return waitFor(() => {
		const option = screen.getByRole<HTMLInputElement>('radio', { name: 'All results' });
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
