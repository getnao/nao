// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { deferred } from '../../helpers/deferred';
import { createTestQueryClient } from '../../helpers/query-client';
import type { ComponentProps, ReactNode } from 'react';
import type { ResolvedStory } from '@/hooks/use-mentioned-stories';
import { DisplayChartTable } from '@/components/tool-calls/display-chart-table';

const mocks = vi.hoisted(() => ({
	updateChart: vi.fn(),
	setMessages: vi.fn(),
}));

vi.mock('@/main', () => ({
	trpc: {
		chart: {
			updateConfig: {
				mutationOptions: () => ({ mutationFn: mocks.updateChart }),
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
vi.mock('@/hooks/use-source-query', () => ({
	useSourceQuery: () => ({
		sourceData: {
			columns: ['customer_id', 'revenue'],
			data: [{ customer_id: 1, revenue: 10 }],
		},
		isLoadingRows: false,
	}),
}));
vi.mock('@/components/add-to-story-menu', () => ({
	AddChartToStoryMenu: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/components/tool-calls/lazy-edit-dialogs', () => ({ LazyTableFormatEditDialog: () => null }));
vi.mock('@/components/data-table-card', () => ({
	DataTableCard: ({
		columnEditing,
		headerActions,
	}: {
		columnEditing?: {
			columns: { key: string; label?: string }[];
			onChange: (columns: { key: string; label?: string }[]) => void;
			onCommit: (columns: { key: string; label?: string }[]) => void;
		};
		headerActions?: ReactNode;
	}) => {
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
	afterEach(cleanup);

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

function renderTable(
	config: ComponentProps<typeof DisplayChartTable>['config'] = {
		chart_type: 'table',
		query_id: 'query-1',
	},
) {
	return render(
		<QueryClientProvider client={createTestQueryClient()}>
			<DisplayChartTable toolCallId='tool-1' config={config} />
		</QueryClientProvider>,
	);
}
