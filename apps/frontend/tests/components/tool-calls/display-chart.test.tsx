// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubResizeObserver } from '../../helpers/browser-stubs';
import { ChartDisplay } from '@/components/tool-calls/display-chart';

vi.mock('@/hooks/use-date-format', () => ({
	useDateFormat: () => ({ preset: 'european' }),
}));

vi.mock('@/hooks/use-resize-observer', () => ({
	useResizeObserver: () => undefined,
}));

vi.mock('@/main', () => ({
	trpc: {},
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
		{ requestedHeight: undefined, viewportHeight: '800px' },
		{ requestedHeight: 200, viewportHeight: '200px' },
	])(
		'keeps every dense horizontal bar row readable in a $viewportHeight viewport',
		({ requestedHeight, viewportHeight }) => {
			stubResizeObserver();
			const data = Array.from({ length: 60 }, (_, index) => ({
				customer: `Customer ${index + 1}`,
				revenue: index + 1,
			}));

			render(
				<ChartDisplay
					data={data}
					chartType='horizontal_bar'
					xAxisKey='customer'
					xAxisType='category'
					series={[{ data_key: 'revenue' }]}
					height={requestedHeight}
				/>,
			);

			const scrollRegion = screen.getByRole('region', { name: 'Scrollable chart' });
			const chart = scrollRegion.firstElementChild as HTMLElement;

			expect(scrollRegion.style.height).toBe(viewportHeight);
			expect(scrollRegion.tabIndex).toBe(0);
			expect(chart.style.height).toBe('920px');
		},
	);
});
