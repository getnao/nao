import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { buildChart, type BuildChartProps } from '../src/chart-builder';
import { MAX_CHART_HEIGHT, resolveHorizontalBarHeightLayout } from '../src/chart-types';
import { findChartElement, findChartElements, renderChart } from './helpers/chart-elements';

const DENSE_CUSTOMERS = Array.from({ length: 60 }, (_, index) => ({
	category: `Customer ${index + 1}`,
	value: index + 1,
}));

describe('buildChart horizontal bars', () => {
	it('builds one horizontal bar series with category and value axes', () => {
		const chart = buildHorizontalBarChart({
			data: [
				{ category: 'First', value: 20 },
				{ category: 'Second', value: 50 },
			],
		});
		const bars = findChartElements(chart, 'Bar');
		const xAxis = findChartElement(chart, 'XAxis');
		const yAxis = findChartElement(chart, 'YAxis');

		expect(chart.type.displayName).toBe('BarChart');
		expect(chart.props.layout).toBe('vertical');
		expect(chart.props.stackOffset).toBeUndefined();
		expect(chart.props.barCategoryGap).toBeUndefined();
		expect(bars).toHaveLength(1);
		expect(bars[0].props).toMatchObject({
			radius: [999, 999, 999, 999],
			barSize: 10,
		});
		expect('stackId' in bars[0].props).toBe(false);
		expect('shape' in bars[0].props).toBe(false);
		expect('maxBarSize' in bars[0].props).toBe(false);
		expect(bars[0].props.background).toBeUndefined();
		expect(xAxis?.props).toMatchObject({ type: 'number' });
		expect(xAxis?.props.hide).not.toBe(true);
		expect(xAxis?.props.domain).toBeUndefined();
		expect(yAxis?.props).toMatchObject({ type: 'category', dataKey: 'category' });
	});

	it('adds vertical label room to caller-supplied margins', () => {
		const props = { data: [{ category: 'First', value: 50 }] };
		const chart = buildHorizontalBarChart(props);
		const chartWithMargin = buildHorizontalBarChart({ ...props, margin: { top: 5, right: 5, bottom: 5 } });
		const hiddenLabelsChart = buildHorizontalBarChart({ ...props, showDataLabels: false });

		expect(chart.props.margin.top).toBeGreaterThanOrEqual(8);
		expect(chart.props.margin.bottom).toBeGreaterThanOrEqual(8);
		expect(chartWithMargin.props.margin.top).toBe(chart.props.margin.top + 5);
		expect(chartWithMargin.props.margin.right).toBe(chart.props.margin.right + 5);
		expect(chartWithMargin.props.margin.bottom).toBe(chart.props.margin.bottom + 5);
		expect(hiddenLabelsChart.props.margin.top).toBe(chart.props.margin.top);
		expect(hiddenLabelsChart.props.margin.bottom).toBe(chart.props.margin.bottom);
	});

	it('keeps category labels beyond the rotated-axis limit and sizes the axis to fit', () => {
		const chart = buildHorizontalBarChart({
			data: [{ category: 'Eleanor Roberts', value: 20 }],
			labelFormatter: (value) => value,
			xAxisMaxLabelChars: 14,
		});
		const yAxis = findChartElement(chart, 'YAxis');

		expect(yAxis?.props.tickFormatter?.('Eleanor Roberts')).toBe('Eleanor Roberts');
		expect(yAxis?.props.width).toBe(117);
		expect(yAxis?.props.width).toBeLessThanOrEqual(138);
	});

	it('renders category labels on a single line', () => {
		const chart = buildHorizontalBarChart({
			data: [{ category: 'Omer.Regev Omer.Regev', value: 20 }],
			labelFormatter: (value) => value,
		});
		const yAxis = findChartElement(chart, 'YAxis');
		const tick = yAxis?.props.tick?.({ x: 100, y: 20, payload: { value: 'Omer.Regev Omer.Regev' } });
		const html = renderToString(<svg>{tick}</svg>);

		expect(html).not.toContain('<tspan');
		expect(html).toContain('>Omer.Regev Omer.R…</text>');
	});

	it('truncates category labels longer than 18 characters', () => {
		const chart = buildHorizontalBarChart({
			data: [{ category: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', value: 20 }],
			labelFormatter: (value) => value,
		});
		const yAxis = findChartElement(chart, 'YAxis');
		const formattedLabel = yAxis?.props.tickFormatter?.('ABCDEFGHIJKLMNOPQRSTUVWXYZ');

		expect(formattedLabel).toBe('ABCDEFGHIJKLMNOPQ…');
		expect(formattedLabel).toHaveLength(18);
	});

	it('applies the series value format to the always-visible labels', () => {
		const chart = buildHorizontalBarChart({
			data: [{ category: 'First', value: 1200 }],
			series: [{ data_key: 'value', value_format: { d3_format: ',.0f', prefix: '$', suffix: ' USD' } }],
		});
		const html = renderChart(chart, 600, 300);

		expect(readHorizontalBarValueLabels(html).map((label) => label.text)).toEqual(['$1,200 USD']);
		expect(html).not.toContain('fill="var(--muted, #e5e7eb)"');
	});

	it('renders formatted values in a fixed right-aligned column', () => {
		const chart = buildHorizontalBarChart({
			data: [
				{ category: 'Short', value: 200 },
				{ category: 'Long', value: 1200 },
			],
			series: [{ data_key: 'value', value_format: { d3_format: ',.0f', prefix: '$', suffix: ' USD' } }],
		});
		const html = renderChart(chart, 600, 300);
		const labels = readHorizontalBarValueLabels(html);

		expect(labels.map((label) => label.text)).toEqual(['$200 USD', '$1,200 USD']);
		expect(labels[0].x).toBe(labels[1].x);
		expect(labels.every((label) => label.textAnchor === 'end')).toBe(true);
	});

	it('stacks multiple series and labels row totals', () => {
		const chart = buildHorizontalBarChart({
			data: [
				{ category: 'First', direct: 20, partner: 30, total: 50 },
				{ category: 'Second', direct: 40, partner: 70, total: 110 },
			],
			series: [{ data_key: 'direct' }, { data_key: 'partner' }, { data_key: 'total', is_total: true }],
		});
		const bars = findChartElements(chart, 'Bar');
		const xAxis = findChartElement(chart, 'XAxis');
		const html = renderChart(chart, 600, 300);

		expect(bars).toHaveLength(2);
		expect(bars.map((bar) => bar.props.stackId)).toEqual(['stack', 'stack']);
		expect(bars.every((bar) => !('barSize' in bar.props))).toBe(true);
		expect(bars.map((bar) => bar.props.maxBarSize)).toEqual([28, 28]);
		expect(chart.props.barCategoryGap).toBe('20%');
		expect(bars.every((bar) => bar.props.background === undefined)).toBe(true);
		expect(xAxis?.props).toMatchObject({ type: 'number' });
		expect(xAxis?.props.domain).toBeUndefined();
		expect(xAxis?.props.hide).not.toBe(true);
		expect(readHorizontalBarValueLabels(html).map((label) => label.text)).toEqual(['50', '110']);

		const leftSegment = bars[0].props.shape?.({ payload: { direct: 20, partner: 30 } });
		const rightSegment = bars[1].props.shape?.({ payload: { direct: 20, partner: 30 } });
		const onlyVisibleSegment = bars[1].props.shape?.({ payload: { direct: 0, partner: 30 } });
		expect(leftSegment).toBeDefined();
		expect(rightSegment).toBeDefined();
		expect(onlyVisibleSegment).toBeDefined();
		expect(leftSegment!.props).toMatchObject({
			radius: [999, 0, 0, 999],
			stroke: 'var(--background, #ffffff)',
			strokeWidth: 1,
		});
		expect(rightSegment!.props).toMatchObject({
			radius: [0, 999, 999, 0],
			stroke: 'var(--background, #ffffff)',
			strokeWidth: 1,
		});
		expect(onlyVisibleSegment!.props.radius).toEqual([999, 999, 999, 999]);
	});

	it('renders distinct value-axis ticks for all-zero multi-series data', () => {
		const chart = buildHorizontalBarChart({
			data: [
				{ category: 'First', direct: 0, partner: 0 },
				{ category: 'Second', direct: 0, partner: 0 },
			],
			series: [
				{ data_key: 'direct', value_format: { d3_format: ',.0f' } },
				{ data_key: 'partner', value_format: { d3_format: ',.0f' } },
			],
		});
		const html = renderChart(chart, 600, 300);
		const axisTickTexts = readHorizontalBarValueAxisTicks(html);

		expect(axisTickTexts.length).toBeGreaterThan(0);
		expect(axisTickTexts).not.toEqual(['0', '0', '1', '1', '1']);
		expect(axisTickTexts).toEqual([...new Set(axisTickTexts)]);
		expect(axisTickTexts.every((tickText) => !['First', 'Second'].includes(tickText))).toBe(true);
		expect(axisTickTexts.every((tickText) => Number.isFinite(Number(tickText)))).toBe(true);
	});

	it('stacks mixed-sign series by sign around a zero baseline and labels the signed total', () => {
		const chart = buildHorizontalBarChart({
			data: [{ category: 'First', direct: 100, partner: -100 }],
			series: [{ data_key: 'direct' }, { data_key: 'partner' }],
		});
		const bars = findChartElements(chart, 'Bar');
		const xAxis = findChartElement(chart, 'XAxis');
		const referenceLine = findChartElement(chart, 'ReferenceLine');
		const html = renderChart(chart, 600, 300);

		expect(chart.props.stackOffset).toBe('sign');
		expect(xAxis?.props.domain).toEqual([-100, 100]);
		expect(xAxis?.props.hide).not.toBe(true);
		expect(referenceLine?.props).toMatchObject({ x: 0 });
		expect(chart.props.data[0]).toMatchObject({ direct: 100, partner: -100 });
		expect(bars.every((bar) => bar.props.background === undefined)).toBe(true);
		expect(readHorizontalBarValueLabels(html).map((label) => label.text)).toEqual(['0']);

		const positiveSegment = bars[0].props.shape?.({ payload: { direct: 100, partner: -100 } });
		const negativeSegment = bars[1].props.shape?.({ payload: { direct: 100, partner: -100 } });
		expect(positiveSegment!.props.radius).toEqual([0, 999, 999, 0]);
		expect(negativeSegment!.props.radius).toEqual([999, 0, 0, 999]);
	});

	it('renders a negative single-series value as a bar extending left of zero', () => {
		const chart = buildHorizontalBarChart({
			data: [
				{ category: 'Loss', value: -30 },
				{ category: 'Gain', value: 50 },
			],
		});
		const bar = findChartElement(chart, 'Bar');
		const xAxis = findChartElement(chart, 'XAxis');
		const referenceLine = findChartElement(chart, 'ReferenceLine');
		const html = renderChart(chart, 600, 300);

		expect(chart.props.stackOffset).toBeUndefined();
		expect(xAxis?.props.hide).not.toBe(true);
		expect(xAxis?.props.domain).toEqual([-40, 60]);
		expect(referenceLine?.props).toMatchObject({ x: 0 });
		expect(bar?.props.background).toBeUndefined();
		expect(chart.props.data.map((row: { value: number }) => row.value)).toEqual([-30, 50]);
		expect(readHorizontalBarValueLabels(html).map((label) => label.text)).toEqual(['-30', '50']);
		expect(html).not.toContain('fill="var(--muted, #e5e7eb)"');
	});

	it('omits the zero baseline when no value is negative', () => {
		const chart = buildHorizontalBarChart({
			data: [{ category: 'First', value: 30 }],
		});

		expect(findChartElements(chart, 'ReferenceLine')).toHaveLength(0);
	});

	it('normalizes stacked horizontal bars to a percentage axis', () => {
		const props = {
			data: [{ category: 'First', direct: 20, partner: 30 }],
			chartType: 'horizontal_bar_100' as const,
			series: [{ data_key: 'direct' }, { data_key: 'partner' }],
		};
		const chart = buildHorizontalBarChart(props);
		const labelledChart = buildHorizontalBarChart({ ...props, showDataLabels: true });
		const bars = findChartElements(chart, 'Bar');
		const xAxis = findChartElement(chart, 'XAxis');
		const html = renderChart(chart, 600, 300);
		const labelledHtml = renderChart(labelledChart, 600, 300);

		expect(chart.props.stackOffset).toBe('expand');
		expect(bars).toHaveLength(2);
		expect(xAxis?.props.domain).toEqual([0, 1]);
		expect(xAxis?.props.tickFormatter?.(0.5)).toBe('50%');
		expect(readHorizontalBarValueLabels(html)).toHaveLength(0);
		expect(readHorizontalBarValueLabels(labelledHtml).map((label) => label.text)).toEqual(['100%']);
	});

	it('labels empty normalized rows as zero percent', () => {
		const chart = buildHorizontalBarChart({
			data: [
				{ category: 'Empty', direct: 0, partner: 0 },
				{ category: 'Full', direct: 20, partner: 30 },
			],
			chartType: 'horizontal_bar_100',
			series: [{ data_key: 'direct' }, { data_key: 'partner' }],
			showDataLabels: true,
		});
		const html = renderChart(chart, 600, 300);

		expect(readHorizontalBarValueLabels(html).map((label) => label.text)).toEqual(['0%', '100%']);
	});

	it('renders zero and null values at the bar origin', () => {
		const chart = buildHorizontalBarChart({
			data: [
				{ category: 'Zero', value: 0 },
				{ category: 'Missing', value: null },
				{ category: 'Full', value: 100 },
			],
		});
		const html = renderChart(chart, 600, 300);
		const labels = readHorizontalBarValueLabels(html);

		expect(labels.slice(0, 2).map((label) => label.text)).toEqual(['0', '0']);
		expect(labels[0].x).toBe(labels[1].x);
	});

	it('skips value labels and category ticks that do not fit', () => {
		const rowCount = 96;
		const chart = buildHorizontalBarChart({
			data: Array.from({ length: rowCount }, (_, index) => ({
				category: `Month ${index + 1}`,
				value: index + 1,
			})),
		});
		const yAxis = findChartElement(chart, 'YAxis');
		const html = renderChart(chart, 600, 300);
		const valueLabels = readHorizontalBarValueLabels(html);
		const categoryLabels = readHorizontalBarCategoryTicks(html);
		const categoryLabelGaps = categoryLabels.slice(1).map((label, index) => label.y - categoryLabels[index].y);

		expect(yAxis?.props.interval).toBe(0);
		expect(categoryLabels.length).toBeGreaterThan(0);
		expect(categoryLabels.length).toBeLessThan(rowCount);
		expect(categoryLabels[0].text).toBe('Month 1');
		expect(Math.min(...categoryLabelGaps)).toBeGreaterThanOrEqual(9);
		expect(valueLabels[0].text).toBe('1');
		expect(valueLabels.map((label) => label.text)).toEqual(
			categoryLabels.map((label) => label.text.replace('Month ', '')),
		);
	});

	it.each([
		{ rowCount: 19, height: 390 },
		{ rowCount: 30, height: 420 },
		{ rowCount: 35, height: 420 },
		{ rowCount: 40, height: 420 },
	])('labels every category and value for $rowCount rows at $height px', ({ rowCount, height }) => {
		const chart = buildHorizontalBarChart({
			data: Array.from({ length: rowCount }, (_, index) => ({
				category: `User ${index + 1}`,
				value: rowCount - index,
			})),
		});
		const html = renderChart(chart, 760, height);

		expect(readHorizontalBarCategoryTicks(html).map((label) => label.text)).toEqual(
			Array.from({ length: rowCount }, (_, index) => `User ${index + 1}`),
		);
		expect(readHorizontalBarValueLabels(html)).toHaveLength(rowCount);
	});

	it('allocates enough automatic height to label every row and supports top x-axis orientation', () => {
		const layout = resolveHorizontalBarHeightLayout({
			chartType: 'horizontal_bar',
			rowCount: DENSE_CUSTOMERS.length,
			defaultHeight: 400,
		});
		const chart = buildHorizontalBarChart({ data: DENSE_CUSTOMERS, xAxisOrientation: 'top' });
		const html = renderChart(chart, 760, layout?.contentHeight ?? 0);

		expect(layout).toEqual({ contentHeight: 1160, viewportHeight: 800, scrolls: true });
		expect(findChartElement(chart, 'XAxis')?.props.orientation).toBe('top');
		expect(readHorizontalBarCategoryTicks(html)).toHaveLength(DENSE_CUSTOMERS.length);
		expect(readHorizontalBarValueLabels(html)).toHaveLength(DENSE_CUSTOMERS.length);
	});

	it.each([
		['few rows inside default height', { chartType: 'horizontal_bar', rowCount: 6, defaultHeight: 288 }, undefined],
		[
			'explicit short height becomes a scroll viewport',
			{ chartType: 'horizontal_bar', rowCount: 60, requestedHeight: 250, defaultHeight: 400 },
			{ contentHeight: 1160, viewportHeight: 250, scrolls: true },
		],
		[
			'huge row count caps content height at MAX_CHART_HEIGHT',
			{ chartType: 'horizontal_bar', rowCount: 1000, defaultHeight: 400 },
			{ contentHeight: MAX_CHART_HEIGHT, viewportHeight: 800, scrolls: true },
		],
		[
			'disabled viewport cap avoids auto-scroll when height is unset',
			{ chartType: 'horizontal_bar', rowCount: 60, defaultHeight: 400, maxViewportHeight: null },
			{ contentHeight: 1160, viewportHeight: 1160, scrolls: false },
		],
		[
			'disabled auto viewport cap still respects explicit height',
			{
				chartType: 'horizontal_bar',
				rowCount: 60,
				requestedHeight: 300,
				defaultHeight: 400,
				maxViewportHeight: null,
			},
			{ contentHeight: 1160, viewportHeight: 300, scrolls: true },
		],
	])('computes horizontal bar layout for %s', (_label, options, expected) => {
		expect(resolveHorizontalBarHeightLayout(options)).toEqual(expected);
	});

	it('keeps value labels inside a dense horizontal bar chart', () => {
		const chartHeight = 300;
		const fontSize = 12;
		const chart = buildHorizontalBarChart({
			data: DENSE_CUSTOMERS,
		});
		const html = renderChart(chart, 600, chartHeight);
		const labels = readHorizontalBarValueLabels(html);
		const labelTops = labels.map((label) => label.y - fontSize / 2);
		const labelBottoms = labels.map((label) => label.y + fontSize / 2);

		expect(labels.length).toBeGreaterThan(0);
		expect(Math.min(...labelTops)).toBeGreaterThanOrEqual(0);
		expect(Math.max(...labelBottoms)).toBeLessThanOrEqual(chartHeight);
	});

	it('keeps the first value label centered on its bar', () => {
		const chart = buildHorizontalBarChart({
			data: DENSE_CUSTOMERS,
		});
		const html = renderChart(chart, 600, 300);
		const labels = readHorizontalBarValueLabels(html);
		const barCenters = readHorizontalBarCenters(html);

		expect(labels.length).toBeGreaterThan(0);
		expect(barCenters.length).toBeGreaterThan(0);
		expect(labels[0].y).toBe(barCenters[0]);
	});

	it('shows value labels by default and removes their margin when hidden', () => {
		const props = { data: [{ category: 'First', value: 50 }] };
		const visibleChart = buildHorizontalBarChart(props);
		const hiddenChart = buildHorizontalBarChart({ ...props, showDataLabels: false });
		const visibleHtml = renderChart(visibleChart, 600, 300);
		const hiddenHtml = renderChart(hiddenChart, 600, 300);

		expect(readHorizontalBarValueLabels(visibleHtml)).toHaveLength(1);
		expect(readHorizontalBarValueLabels(hiddenHtml)).toHaveLength(0);
		expect(visibleChart.props.margin.right).toBeGreaterThan(hiddenChart.props.margin?.right ?? 0);
	});
});

function buildHorizontalBarChart(props: Pick<BuildChartProps, 'data'> & Partial<BuildChartProps>) {
	return buildChart({
		chartType: 'horizontal_bar',
		xAxisKey: 'category',
		xAxisType: 'category',
		series: [{ data_key: 'value' }],
		...props,
	});
}

function readHorizontalBarValueLabels(
	html: string,
): Array<{ text: string; textAnchor: string | undefined; x: number; y: number }> {
	const labels: Array<{ text: string; textAnchor: string | undefined; x: number; y: number }> = [];
	const textPattern = /<text([^>]*)>([^<]*)<\/text>/g;
	for (let match = textPattern.exec(html); match !== null; match = textPattern.exec(html)) {
		const attributes = match[1];
		if (!attributes.includes('recharts-horizontal-bar-value-label')) {
			continue;
		}
		const x = attributes.match(/\sx="([^"]+)"/)?.[1];
		const y = attributes.match(/\sy="([^"]+)"/)?.[1];
		const textAnchor = attributes.match(/\stext-anchor="([^"]+)"/)?.[1];
		labels.push({ text: match[2], textAnchor, x: Number(x), y: Number(y) });
	}
	return labels;
}

function readHorizontalBarCategoryTicks(html: string): Array<{ text: string; y: number }> {
	const yAxisStart = html.indexOf('recharts-yAxis');
	const ticks: Array<{ text: string; y: number }> = [];
	const textPattern = /<text([^>]*)>([^<]*)<\/text>/g;
	textPattern.lastIndex = yAxisStart;
	for (let match = textPattern.exec(html); match !== null; match = textPattern.exec(html)) {
		if (!match[1].includes('recharts-cartesian-axis-tick-value')) {
			continue;
		}
		ticks.push({ text: match[2], y: Number(match[1].match(/\sy="([^"]+)"/)?.[1]) });
	}
	return ticks;
}

function readHorizontalBarValueAxisTicks(html: string): string[] {
	const axisPattern = /<g\b([^>]*)>/g;
	let axisStart: number | undefined;
	for (let match = axisPattern.exec(html); match !== null; match = axisPattern.exec(html)) {
		const className = match[1].match(/\sclass="([^"]+)"/)?.[1];
		const classes = className?.split(/\s+/) ?? [];
		if (classes.includes('recharts-cartesian-axis') && classes.includes('recharts-xAxis')) {
			axisStart = match.index;
			break;
		}
	}
	if (axisStart === undefined) {
		throw new Error(
			'readHorizontalBarValueAxisTicks could not find a value-axis <g> with classes recharts-cartesian-axis and recharts-xAxis',
		);
	}

	const groupPattern = /<g\b[^>]*>|<\/g>/g;
	groupPattern.lastIndex = axisStart;
	let depth = 0;
	let axisEnd: number | undefined;
	for (let match = groupPattern.exec(html); match !== null; match = groupPattern.exec(html)) {
		depth += match[0] === '</g>' ? -1 : 1;
		if (depth === 0) {
			axisEnd = groupPattern.lastIndex;
			break;
		}
	}
	if (axisEnd === undefined) {
		throw new Error(
			'readHorizontalBarValueAxisTicks could not find the closing </g> for the recharts-xAxis value-axis group',
		);
	}

	const axisGroup = html.slice(axisStart, axisEnd);
	const tickTexts: string[] = [];
	const textPattern = /<text([^>]*)>([\s\S]*?)<\/text>/g;
	for (let match = textPattern.exec(axisGroup); match !== null; match = textPattern.exec(axisGroup)) {
		if (match[1].includes('recharts-cartesian-axis-tick-value')) {
			tickTexts.push(match[2].replace(/<[^>]+>/g, ''));
		}
	}
	return tickTexts;
}

function readHorizontalBarCenters(html: string): number[] {
	const centers: number[] = [];
	const barPattern = /<g([^>]*)><path([^>]*)>/g;
	for (let match = barPattern.exec(html); match !== null; match = barPattern.exec(html)) {
		const className = match[1].match(/\sclass="([^"]+)"/)?.[1];
		if (!className?.split(' ').includes('recharts-bar-rectangle')) {
			continue;
		}
		const y = match[2].match(/\sy="([^"]+)"/)?.[1];
		const height = match[2].match(/\sheight="([^"]+)"/)?.[1];
		if (y !== undefined && height !== undefined) {
			centers.push(Number(y) + Number(height) / 2);
		}
	}
	return centers;
}
