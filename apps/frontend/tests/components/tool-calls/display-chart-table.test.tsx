// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { deferred } from '../../helpers/deferred';
import { createTestQueryClient } from '../../helpers/query-client';
import type { ReactNode } from 'react';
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
vi.mock('@/hooks/use-source-query', () => ({
	useSourceQuery: () => ({
		sourceData: {
			columns: ['customer_id', 'revenue'],
			data: [{ customer_id: 1, revenue: 10 }],
		},
		isLoadingRows: false,
	}),
}));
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
						const columns = columnEditing.columns.map((column) =>
							column.key === 'customer_id' ? { ...column, label: 'Customer ID' } : column,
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

		secondSave.resolve();
	});
});

function renderTable() {
	return render(
		<QueryClientProvider client={createTestQueryClient()}>
			<DisplayChartTable toolCallId='tool-1' config={{ chart_type: 'table', query_id: 'query-1' }} />
		</QueryClientProvider>,
	);
}
