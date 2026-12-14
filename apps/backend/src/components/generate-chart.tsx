import { bucketPieData, buildChart, labelize, resolveDataKey, sortByDateKey } from '@nao/shared';
import { applyBreakdown } from '@nao/shared/chart-series';
import {
	HORIZONTAL_BAR_ROW_HEIGHT,
	isBuiltinChartType,
	resolveHorizontalBarHeightLayout,
} from '@nao/shared/chart-types';
import type { DateFormatSettings } from '@nao/shared/date';
import { displayChart } from '@nao/shared/tools';
import React from 'react';
import { renderToString } from 'react-dom/server';

import {
	createSvg,
	type LegendEntry,
	type LegendLayout,
	svgToPng,
	VERTICAL_LEGEND_WIDTH,
} from '../utils/generate-chart';
import { DEFAULT_EXPORT_PALETTE, exportSeriesColor, type StoryExportPalette } from '../utils/story-export-palette';

export interface RenderChartInput {
	config: Pick<
		displayChart.KpiCardInput,
		| 'chart_type'
		| 'x_axis_key'
		| 'x_axis_type'
		| 'x_axis_label'
		| 'series'
		| 'y_axis_min'
		| 'y_axis_max'
		| 'y_axis_label'
		| 'y_axis_right_min'
		| 'y_axis_right_max'
		| 'y_axis_right_label'
		| 'title'
		| 'show_data_labels'
		| 'show_legend'
		| 'comparison_mode'
		| 'breakdown_key'
		| 'breakdown_limit'
		| 'height'
	>;
	data: Record<string, unknown>[];
	width?: number;
	height?: number;
	margin?: { top?: number; right?: number; bottom?: number; left?: number };
	includeLegend?: boolean;
	dateFormat?: DateFormatSettings | null;
	palette?: StoryExportPalette;
}

export function generateChartImage(input: RenderChartInput): Buffer {
	const svg = renderChartToSvg(input);
	return svgToPng(svg, 2, (input.palette ?? DEFAULT_EXPORT_PALETTE).cssVariables);
}

export function renderChartToSvg(input: RenderChartInput): string {
	const { config, dateFormat } = input;
	const brokenDown = applyBreakdown({
		rows: input.data,
		chartType: config.chart_type,
		xAxisKey: config.x_axis_key ?? '',
		series: config.series,
		breakdownKey: config.breakdown_key,
		breakdownLimit: config.breakdown_limit,
	});
	const data = brokenDown.rows;
	const palette = input.palette ?? DEFAULT_EXPORT_PALETTE;
	if (!isBuiltinChartType(config.chart_type)) {
		throw new Error(`Custom chart "${config.chart_type}" cannot be rendered on the server.`);
	}
	const chartType = config.chart_type;
	const width = input.width ?? 800;
	const explicitHeight = input.height ?? config.height;
	const autoHorizontalHeight =
		explicitHeight === undefined
			? resolveHorizontalBarHeightLayout({
					chartType,
					rowCount: data.length,
					defaultHeight: DEFAULT_EXPORT_CHART_HEIGHT,
					maxViewportHeight: null,
				})?.contentHeight
			: undefined;
	const height = displayChart.clampChartHeight(explicitHeight ?? autoHorizontalHeight ?? DEFAULT_EXPORT_CHART_HEIGHT);
	const margin = input.margin ?? { top: 10, right: 20, bottom: 5, left: 0 };
	const includeLegend = input.includeLegend !== false && config.show_legend !== false;
	// Query data may come from a re-execution whose column-name casing differs
	// from the config (e.g. Snowflake uppercases unquoted identifiers, DuckDB
	// preserves them as written), so resolve keys against the actual rows —
	// mirroring what the frontend chart components do.
	const xAxisKey = resolveDataKey(data, config.x_axis_key ?? undefined);
	const series = brokenDown.series.map((s) => ({ ...s, data_key: resolveDataKey(data, s.data_key) }));

	const colorFor = (key: string, index: number) => {
		const matched = series.find((s) => s.data_key === key);
		return matched?.color || exportSeriesColor(palette, index);
	};

	const labelFormatter = (value: string) => labelize(value, dateFormat);
	const maxLabelWidth = estimateMaxLabelWidth(data, xAxisKey, dateFormat);

	const isPie = chartType === 'pie' || chartType === 'donut';
	const isHorizontalBar = chartType === 'horizontal_bar' || chartType === 'horizontal_bar_100';
	const plotHeight = height - (margin.top ?? 0) - (margin.bottom ?? 0);

	const orderedData = config.x_axis_type === 'date' ? sortByDateKey(data, xAxisKey) : data;
	const chartData = isPie ? bucketPieData(orderedData, xAxisKey, series[0]?.data_key ?? '') : orderedData;

	let legend: LegendEntry[] = [];
	if (includeLegend) {
		legend = isPie
			? buildPieLegendEntries(chartData, xAxisKey, palette, dateFormat)
			: series.map((s, i) => ({
					label: s.label || labelize(s.data_key, dateFormat),
					color: colorFor(s.data_key, i),
				}));
	}

	// Only reserve the right-hand legend column when a vertical legend is drawn.
	const hasRightLegend = isPie && legend.length > 0;
	const legendLayout: LegendLayout = hasRightLegend ? 'vertical' : 'horizontal';
	const chartWidth = hasRightLegend ? Math.max(width - VERTICAL_LEGEND_WIDTH, 0) : width;

	const chart = buildChart({
		data: chartData,
		chartType,
		xAxisKey,
		xAxisType: config.x_axis_type === 'number' ? 'number' : 'category',
		xAxisLabel: config.x_axis_label,
		series,
		colorFor,
		labelFormatter,
		showGrid: true,
		showDataLabels: config.show_data_labels,
		margin,
		title: config.title,
		maxXAxisTicks: isHorizontalBar
			? Math.floor(plotHeight / HORIZONTAL_BAR_ROW_HEIGHT)
			: Math.floor(chartWidth / maxLabelWidth),
		backgroundColor: palette.page,
		chartStyle: { barRadius: palette.barRadius },
		yAxisMin: config.y_axis_min,
		yAxisMax: config.y_axis_max,
		comparisonMode: config.comparison_mode,
		yAxisLabel: config.y_axis_label,
		yAxisRightMin: config.y_axis_right_min,
		yAxisRightMax: config.y_axis_right_max,
		yAxisRightLabel: config.y_axis_right_label,
	});

	const html = renderToString(React.cloneElement(chart, { width: chartWidth, height }));

	return createSvg(html, chartWidth, height, legend, legendLayout);
}

function buildPieLegendEntries(
	bucketedRows: Record<string, unknown>[],
	categoryKey: string,
	palette: StoryExportPalette,
	dateFormat?: DateFormatSettings | null,
): LegendEntry[] {
	return bucketedRows.map((row, i) => {
		const category = String(row[categoryKey]);
		return { label: labelize(category, dateFormat), color: exportSeriesColor(palette, i) };
	});
}

const DEFAULT_EXPORT_CHART_HEIGHT = 500;
const CHAR_WIDTH_PX = 7;
const TICK_PADDING_PX = 16;
const MIN_TICK_WIDTH_PX = 40;

function estimateMaxLabelWidth(
	data: Record<string, unknown>[],
	xAxisKey: string,
	dateFormat?: DateFormatSettings | null,
): number {
	const maxCharCount = data.reduce((max, row) => {
		const formatted = labelize(String(row[xAxisKey] ?? ''), dateFormat);
		return Math.max(max, formatted.length);
	}, 0);
	return Math.max(maxCharCount * CHAR_WIDTH_PX + TICK_PADDING_PX, MIN_TICK_WIDTH_PX);
}
