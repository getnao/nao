import type { Page } from 'puppeteer-core';
import { beforeAll, expect, it } from 'vitest';

import { signInThroughLoginPage, useE2eBrowser } from '../helpers/e2e-browser';
import { useE2eStack } from '../helpers/e2e-server';

const stack = useE2eStack();
const browser = useE2eBrowser();
const user = { email: 'charts@e2e.test', password: 'charts-password-1234', name: 'Charts' };

const STATUSES = ['Completed', 'Placed', 'Return Pending', 'Returned', 'Shipped'];
const MONTHS = ['2018-01', '2018-02', '2018-03'];
const ORDERS_PER_STATUS = [
	'completed|orders|67',
	'placed|orders|13',
	'return_pending|orders|2',
	'returned|orders|4',
	'shipped|orders|13',
];
const ORDERS_PER_MONTH = [
	'2018-01|completed|24',
	'2018-02|completed|26',
	'2018-03|completed|17',
	'2018-01|other|5',
	'2018-02|other|1',
	'2018-03|other|18',
];

/** Each bar's length relative to the longest one, rounded to two decimals. */
const ORDERS_PER_STATUS_LENGTHS = [1, 0.19, 0.03, 0.06, 0.19];
/** The completed then other shares of each month, as 100% stacked bars draw them. */
const SHARES_PER_MONTH_LENGTHS = [0.86, 1, 0.5, 0.18, 0.04, 0.53];

/** What each `display_chart` type in `recordings/chart-types.yaml` must draw. */
const CHARTS: { type: string; drawn: Partial<DrawnChart> }[] = [
	{
		type: 'bar',
		drawn: {
			marks: { bars: 5, barValueLabels: 0 },
			points: ORDERS_PER_STATUS,
			xTicks: STATUSES,
			barHeights: ORDERS_PER_STATUS_LENGTHS,
		},
	},
	{
		type: 'horizontal_bar',
		drawn: {
			marks: { bars: 5, barValueLabels: 5 },
			points: ORDERS_PER_STATUS,
			yTicks: STATUSES,
			barWidths: ORDERS_PER_STATUS_LENGTHS,
		},
	},
	{ type: 'pie', drawn: { marks: { pieSectors: 5 }, points: ORDERS_PER_STATUS, arcsPerSector: 1 } },
	{ type: 'donut', drawn: { marks: { pieSectors: 5 }, points: ORDERS_PER_STATUS, arcsPerSector: 2 } },
	{ type: 'radar', drawn: { marks: { radarPolygons: 1 }, radarEdges: 5 } },
	{
		type: 'stacked_bar',
		drawn: {
			marks: { bars: 6 },
			points: ORDERS_PER_MONTH,
			xTicks: MONTHS,
			topValueTick: '36',
			barHeights: [0.92, 1, 0.65, 0.19, 0.04, 0.69],
		},
	},
	{
		type: 'stacked_bar_100',
		drawn: {
			marks: { bars: 6 },
			points: ORDERS_PER_MONTH,
			xTicks: MONTHS,
			topValueTick: '100%',
			barHeights: SHARES_PER_MONTH_LENGTHS,
		},
	},
	{
		type: 'horizontal_bar_100',
		drawn: {
			marks: { bars: 6 },
			points: ORDERS_PER_MONTH,
			yTicks: MONTHS,
			topValueTick: '100%',
			barWidths: SHARES_PER_MONTH_LENGTHS,
		},
	},
	{
		type: 'line',
		drawn: { marks: { areaCurves: 2, unfilledAreas: 2 }, points: ORDERS_PER_MONTH, xTicks: MONTHS },
	},
	{
		type: 'area',
		drawn: { marks: { areaCurves: 2, unfilledAreas: 0 }, points: ORDERS_PER_MONTH, xTicks: MONTHS },
	},
	{
		type: 'stacked_area',
		drawn: { marks: { areaCurves: 2 }, points: ORDERS_PER_MONTH, xTicks: MONTHS, topValueTick: '36' },
	},
	{
		type: 'stacked_area_100',
		drawn: { marks: { areaCurves: 2 }, points: ORDERS_PER_MONTH, xTicks: MONTHS, topValueTick: '100%' },
	},
	{
		type: 'mixed',
		drawn: {
			marks: { bars: 3, lineCurves: 1 },
			points: ORDERS_PER_MONTH,
			xTicks: MONTHS,
			barHeights: [0.92, 1, 0.65],
		},
	},
	{
		type: 'scatter',
		drawn: { marks: { scatterSymbols: 10 }, points: expect.arrayContaining(['3|amount|99', '5|amount|57']) },
	},
	{ type: 'kpi_card', drawn: { kpi: { value: '139', comparison: expect.stringContaining('77.7%') } } },
	{
		type: 'table',
		drawn: { cells: ['completed', '67', 'placed', '13', 'return_pending', '2', 'returned', '4', 'shipped', '13'] },
	},
	{
		type: 'progress-bars',
		drawn: {
			customChartTexts: [
				'completed',
				'67',
				'placed',
				'13',
				'shipped',
				'13',
				'returned',
				'4',
				'return_pending',
				'2',
			],
		},
	},
];

const chatIds = new Map<string, string>();

beforeAll(async () => {
	const client = stack.client();
	expect((await client.signUp(user)).status).toBe(200);
	for (const { type } of CHARTS) {
		chatIds.set(type, (await client.ask({ text: `Show the ${type} chart` })).chatId);
	}
});

it.each(CHARTS)('draws a $type chart', async ({ type, drawn }) => {
	const { page } = browser;
	await signInThroughLoginPage(page, stack.server.baseUrl, user);

	await page.goto(`${stack.server.baseUrl}/${chatIds.get(type)}`);
	await page.waitForSelector(`::-p-text(Here is the ${type} chart.)`);

	expect(await readDrawnChart(page)).toMatchObject(drawn);
});

interface DrawnChart {
	marks: Record<keyof typeof MARK_SELECTORS, number>;
	/** `category|series|value` of every data point. */
	points: string[];
	xTicks: string[];
	yTicks: string[];
	topValueTick: string | undefined;
	radarEdges: number;
	/** Each bar's height, then width, relative to the largest one. */
	barHeights: number[];
	barWidths: number[];
	/** Arcs in a pie sector's outline: one for a pie, two for a donut's ring. */
	arcsPerSector: number;
	kpi: { value: string | null; comparison: string | null };
	cells: string[];
	customChartTexts: string[];
}

const MARK_SELECTORS = {
	bars: '.recharts-bar-rectangle',
	barValueLabels: '.recharts-horizontal-bar-value-label',
	pieSectors: '.recharts-pie-sector',
	radarPolygons: '.recharts-radar-polygon',
	areaCurves: '.recharts-area-curve',
	unfilledAreas: '.recharts-area-area[fill="none"]',
	lineCurves: '.recharts-line-curve',
	scatterSymbols: '.recharts-scatter-symbol',
};

/** Reads the chart once it stops changing, as charts animate in when they render. */
async function readDrawnChart(page: Page): Promise<DrawnChart> {
	return page.evaluate(async (markSelectors) => {
		const texts = (selector: string) =>
			[...document.querySelectorAll(selector)].map((element) => element.textContent?.trim() ?? '');
		const relativeToLargest = (sizes: number[]) =>
			sizes.map((size) => Math.round((size / Math.max(...sizes)) * 100) / 100);
		const attributes = (selector: string, name: string) =>
			[...document.querySelectorAll(selector)].map((element) => element.getAttribute(name) ?? '');
		const read = (): DrawnChart => {
			const valueTicks = texts('.recharts-yAxis [data-nao-part="axis-tick"]').concat(
				texts('.recharts-xAxis [data-nao-part="axis-tick"]'),
			);
			const firstSector = document.querySelector('.recharts-pie-sector path')?.getAttribute('d') ?? '';
			const radarOutline = document.querySelector('.recharts-radar-polygon path')?.getAttribute('d') ?? '';
			const bars = [
				...document.querySelectorAll<SVGGraphicsElement>('.recharts-bar-rectangle .recharts-rectangle'),
			].map((bar) => bar.getBBox());
			return {
				marks: Object.fromEntries(
					Object.entries(markSelectors).map(([name, selector]) => [
						name,
						document.querySelectorAll(selector).length,
					]),
				) as DrawnChart['marks'],
				points: [...document.querySelectorAll('[data-nao-part="data-point"]')].map((point) =>
					['category', 'series', 'value']
						.map((name) => point.getAttribute(`data-nao-part-${name}`))
						.join('|'),
				),
				xTicks: texts('.recharts-xAxis [data-nao-part="axis-tick"]'),
				yTicks: texts('.recharts-yAxis [data-nao-part="axis-tick"]'),
				topValueTick: valueTicks.filter((tick) => /^\d+%?$/.test(tick)).at(-1),
				radarEdges: (radarOutline.match(/L/g) ?? []).length,
				barHeights: relativeToLargest(bars.map((bar) => bar.height)),
				barWidths: relativeToLargest(bars.map((bar) => bar.width)),
				arcsPerSector: (firstSector.match(/A/g) ?? []).length,
				kpi: {
					value:
						document.querySelector('[data-nao-part="kpi-value"]')?.getAttribute('data-nao-part-value') ??
						null,
					comparison: document.querySelector('.nao-kpi-card__comparison')?.textContent ?? null,
				},
				cells: attributes('td[data-nao-part="cell"]', 'data-nao-part-value'),
				customChartTexts: texts('span[style*="font-size: 12px"]'),
			};
		};
		let drawn = read();
		for (let settledFrames = 0; settledFrames < 10; ) {
			await new Promise(requestAnimationFrame);
			const next = read();
			settledFrames = JSON.stringify(next) === JSON.stringify(drawn) ? settledFrames + 1 : 0;
			drawn = next;
		}
		return drawn;
	}, MARK_SELECTORS);
}
