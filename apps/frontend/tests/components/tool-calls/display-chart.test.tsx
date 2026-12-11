// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubResizeObserver } from '../../helpers/browser-stubs';
import { ChartDisplay, DisplayChartToolCall } from '@/components/tool-calls/display-chart';

vi.mock('@/hooks/use-date-format', () => ({
	useDateFormat: () => ({ preset: 'european' }),
}));

vi.mock('@/hooks/use-resize-observer', () => ({
	useResizeObserver: () => undefined,
}));

vi.mock('@/main', () => {
	const procedure = { mutationOptions: () => ({}), queryOptions: () => ({}), queryKey: () => [] };
	return {
		trpc: {
			analyticsEvent: { logChatDownload: procedure },
			story: { createVersion: procedure, listVersions: procedure, listAll: procedure, getLatest: procedure },
			chart: { download: procedure },
		},
	};
});

vi.mock('@tanstack/react-query', () => ({
	useMutation: () => ({ mutate: vi.fn() }),
	useQueryClient: () => ({}),
}));

vi.mock('@/contexts/agent.provider', () => ({
	useOptionalAgentContext: () => undefined,
	useOptionalAgentActions: () => undefined,
	useAgentRunning: () => false,
}));
vi.mock('@/contexts/side-panel', () => ({ useSidePanelActions: () => ({ open: vi.fn(), getState: vi.fn() }) }));
vi.mock('@/contexts/tool-call', () => ({ useToolCallContext: () => ({ isSettled: true }) }));
vi.mock('@/hooks/use-chat-id', () => ({ useChatId: () => 'chat-1' }));
vi.mock('@/hooks/use-story-ids', () => ({ useStoryIds: () => [] }));
vi.mock('@/hooks/use-append-custom-story-block', () => ({
	useAppendCustomStoryBlock: () => ({ mutate: vi.fn(), error: null }),
}));
vi.mock('@/hooks/use-source-query', () => ({
	useSourceQuery: () => ({ sourceQuery: undefined, sourceData: undefined, isLoadingRows: false }),
}));
vi.mock('@/components/tool-calls/tool-call-wrapper', () => ({
	ToolCallWrapper: ({ title, children }: { title: string; children: React.ReactNode }) => (
		<div>
			<span>{title}</span>
			{children}
		</div>
	),
}));
vi.mock('@/components/tool-calls/display-chart-table', () => ({
	DisplayChartTable: () => <div>table-variant</div>,
}));

describe('ChartDisplay', () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('renders a left-aligned title for KPI cards', () => {
		render(
			<ChartDisplay
				title='Messages'
				titleStyle='left'
				data={[{ totalMessages: 12, uniqueUsers: 4 }]}
				chartType='kpi_card'
				xAxisKey='date'
				xAxisType='category'
				series={[
					{ data_key: 'totalMessages', label: 'Total messages' },
					{ data_key: 'uniqueUsers', label: 'Unique users' },
				]}
			/>,
		);

		expect(screen.getByText('Messages')).toBeDefined();
		expect(screen.getByText('Total messages')).toBeDefined();
		expect(screen.getByText('Unique users')).toBeDefined();
	});

	it('marks the left-aligned chart title as a citable title part', () => {
		stubResizeObserver();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		render(
			<ChartDisplay
				title='Revenue by month'
				titleStyle='left'
				data={[
					{ month: '2018-01', revenue: 10 },
					{ month: '2018-02', revenue: 26 },
				]}
				chartType='bar'
				xAxisKey='month'
				xAxisType='category'
				series={[{ data_key: 'revenue' }]}
			/>,
		);

		expect(screen.getByText('Revenue by month').getAttribute('data-nao-part')).toBe('title');
	});

	it.each([
		[120, '200px'],
		[600, '600px'],
		[50000, '2000px'],
	])('clamps rendered ChartDisplay height %s to %s', (height, expected) => {
		stubResizeObserver();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { container } = render(
			<ChartDisplay
				data={[{ month: '2018-01', revenue: 10 }]}
				chartType='bar'
				xAxisKey='month'
				xAxisType='category'
				series={[{ data_key: 'revenue' }]}
				height={height}
			/>,
		);

		expect((container.firstElementChild as HTMLElement).style.height).toBe(expected);
	});

	it('leaves small horizontal bar charts at their container default height without scrolling', () => {
		stubResizeObserver();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const data = Array.from({ length: 6 }, (_, index) => ({
			customer: `Customer ${index + 1}`,
			revenue: index + 1,
		}));

		const { container } = render(
			<ChartDisplay
				data={data}
				chartType='horizontal_bar'
				xAxisKey='customer'
				xAxisType='category'
				series={[{ data_key: 'revenue' }]}
				defaultHeight={400}
			/>,
		);

		expect(screen.queryByRole('region', { name: 'Scrollable chart' })).toBeNull();
		expect((container.firstElementChild as HTMLElement).style.height).toBe('');
	});

	it.each([
		{ requestedHeight: undefined, viewportHeight: '800px', rowCount: 60, contentHeight: '1160px' },
		{ requestedHeight: 224, viewportHeight: '224px', rowCount: 60, contentHeight: '1160px' },
		{ requestedHeight: undefined, viewportHeight: '800px', rowCount: 500, contentHeight: '2000px' },
	])(
		'scrolls $rowCount horizontal bars in a $viewportHeight viewport with $contentHeight content and pinned legend',
		({ requestedHeight, viewportHeight, rowCount, contentHeight }) => {
			stubResizeObserver();
			vi.spyOn(console, 'warn').mockImplementation(() => {});
			const data = Array.from({ length: rowCount }, (_, index) => ({
				customer: `Customer ${index + 1}`,
				revenue: index + 1,
			}));

			const { container } = render(
				<ChartDisplay
					data={data}
					chartType='horizontal_bar'
					xAxisKey='customer'
					xAxisType='category'
					series={[{ data_key: 'revenue', label: 'Revenue' }]}
					height={requestedHeight}
					defaultHeight={400}
				/>,
			);

			const root = container.firstElementChild as HTMLElement;
			const scrollRegion = screen.getByRole('region', { name: 'Scrollable chart' });
			const innerChart = scrollRegion.querySelector<HTMLElement>('[style*="height"]');
			const legend = screen.getByText('Revenue');

			expect(root.style.height).toBe(viewportHeight);
			expect(scrollRegion.tabIndex).toBe(0);
			expect(innerChart?.style.height).toBe(contentHeight);
			expect(scrollRegion.contains(legend)).toBe(false);
		},
	);

	it('avoids nested scrollbars when maxAutoViewportHeight is null and height is unset', () => {
		stubResizeObserver();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const data = Array.from({ length: 60 }, (_, index) => ({
			customer: `Customer ${index + 1}`,
			revenue: index + 1,
		}));

		const { container } = render(
			<ChartDisplay
				data={data}
				chartType='horizontal_bar'
				xAxisKey='customer'
				xAxisType='category'
				series={[{ data_key: 'revenue' }]}
				defaultHeight={400}
				maxAutoViewportHeight={null}
			/>,
		);

		expect(screen.queryByRole('region', { name: 'Scrollable chart' })).toBeNull();
		expect((container.firstElementChild as HTMLElement).style.height).toBe('1160px');
	});

	describe('DisplayChartToolCall with invalid persisted parts', () => {
		const renderToolCall = (toolPart: Record<string, unknown>) =>
			render(<DisplayChartToolCall toolPart={toolPart as never} />);

		it.each([
			['an empty chart_type', { chart_type: '', query_id: 'q1', x_axis_key: 'x' }],
			['markup in chart_type', { chart_type: '>table</table', query_id: 'q1', title: 'T' }],
			['a chart without series', { chart_type: 'bar', query_id: 'q1', title: 'T' }],
		])('renders a placeholder for %s', (_label, input) => {
			renderToolCall({ state: 'output-error', toolCallId: 'c1', input, errorText: 'Invalid input' });

			expect(screen.getByText('Chart unavailable')).toBeDefined();
			expect(screen.getByText('Invalid input')).toBeDefined();
		});

		it.each([
			['an empty chart_type', { chart_type: '', query_id: 'q1', x_axis_key: 'x' }],
			['markup in chart_type', { chart_type: '>table</table', query_id: 'q1', title: 'T' }],
			['a chart without series', { chart_type: 'bar', query_id: 'q1', title: 'T' }],
		])('renders a placeholder with the default message for %s when the output is available', (_label, input) => {
			renderToolCall({ state: 'output-available', toolCallId: 'c1', input, output: { success: true } });

			expect(screen.getByText('Chart unavailable')).toBeDefined();
			expect(screen.getByText('The chart configuration is invalid.')).toBeDefined();
		});

		it('renders a placeholder when the input is missing', () => {
			renderToolCall({ state: 'output-error', toolCallId: 'c1', input: undefined, errorText: 'Boom' });

			expect(screen.getByText('Chart unavailable')).toBeDefined();
		});

		it('still renders a table without series', () => {
			renderToolCall({
				state: 'output-available',
				toolCallId: 'c1',
				input: { chart_type: 'table', query_id: 'q1' },
				output: { success: true },
			});

			expect(screen.getByText('table-variant')).toBeDefined();
		});
	});
});
