// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubResizeObserver } from '../../helpers/browser-stubs';
import type * as ChartBuilder from '@nao/shared/chart-builder';
import type * as StoryHost from '@/story-runtime/story-host';
import { BarChart } from '@/story-runtime/story-kit/bar-chart';

const host = vi.hoisted(() => ({ print: false }));
vi.mock('@/story-runtime/story-host', async (importOriginal) => ({
	...(await importOriginal<typeof StoryHost>()),
	isPrintMode: () => host.print,
}));

const drawn = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
vi.mock('@nao/shared/chart-builder', async (importOriginal) => {
	const chartBuilder = await importOriginal<typeof ChartBuilder>();
	return {
		...chartBuilder,
		buildChart: (options: Parameters<typeof ChartBuilder.buildChart>[0]) => {
			drawn.rows = options.data;
			return chartBuilder.buildChart(options);
		},
	};
});

afterEach(() => {
	cleanup();
	host.print = false;
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('ChartBlock horizontal bar sizing', () => {
	const makeRows = (count: number) =>
		Array.from({ length: count }, (_, index) => ({ customer: `Customer ${index + 1}`, revenue: index + 1 }));

	it('keeps small horizontal bar charts at the default story-kit height without scrolling', () => {
		stubResizeObserver();
		vi.spyOn(console, 'warn').mockImplementation(() => {});

		const { container } = render(<BarChart horizontal data={makeRows(6)} xKey='customer' series={['revenue']} />);

		expect(screen.queryByRole('region', { name: 'Scrollable chart' })).toBeNull();
		expect(container.querySelector<HTMLElement>('.nao-chart')?.style.height).toBe('260px');
	});

	it.each([
		{ print: false, rowCount: 60, scrolls: true, expectedHeight: '1160px' },
		{ print: true, rowCount: 60, scrolls: false, expectedHeight: '1160px' },
		{ print: true, rowCount: 500, scrolls: false, expectedHeight: '2000px' },
	])(
		'renders $rowCount horizontal bars at $expectedHeight (print=$print, scrolls=$scrolls)',
		({ print, rowCount, scrolls, expectedHeight }) => {
			host.print = print;
			stubResizeObserver();
			vi.spyOn(console, 'warn').mockImplementation(() => {});

			const { container } = render(
				<BarChart horizontal data={makeRows(rowCount)} xKey='customer' series={['revenue']} />,
			);

			const scrollRegion = screen.queryByRole('region', { name: 'Scrollable chart' });
			expect(scrollRegion !== null).toBe(scrolls);
			if (scrollRegion) {
				expect(scrollRegion.className).toContain('nao-chart-scroll');
			}
			expect(container.querySelector<HTMLElement>('.nao-chart')?.style.height).toBe(expectedHeight);
		},
	);
});

describe('ChartBlock date axis', () => {
	it('draws a date axis in chronological order whatever the query order', () => {
		stubResizeObserver();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const rows = [
			{ month: '2026-03-01', orders: 3 },
			{ month: '2026-01-01', orders: 1 },
		];

		render(<BarChart data={rows} xKey='month' xAxisType='date' series={['orders']} />);

		expect(drawn.rows.map((row) => row.month)).toEqual(['2026-01-01', '2026-03-01']);
	});
});
