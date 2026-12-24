import { isPieChart } from '@nao/shared/chart-types';
import { withoutUndefined } from '@nao/shared/utils';
import { isNumericColumn } from './columns';
import { toChartValueFormat } from './format';
import type { ChartType } from '@nao/shared/chart-types';
import type { StoryBlockChartConfig, StoryKitBlockRef, StoryKitEditableBlock } from '@nao/shared/story-app';
import type { SeriesInput, SeriesSpec } from '@nao/shared/story-kit-block';
import type { displayChart } from '@nao/shared/tools';

import type { Row } from './columns';
import type { FormatOptions } from './format';

export interface ChartAxisProps {
	xAxisType?: displayChart.XAxisType;
	xAxisLabel?: string;
	yAxisMin?: number;
	yAxisMax?: number;
	yAxisLabel?: string;
	yAxisRightMin?: number;
	yAxisRightMax?: number;
	yAxisRightLabel?: string;
}

export interface ChartOptions extends ChartAxisProps, FormatOptions {
	xKey?: string;
	series?: SeriesInput[];
	showDataLabels?: boolean;
	showLegend?: boolean;
	hideTotal?: boolean;
	breakdownKey?: string;
	breakdownLimit?: number;
	height?: number;
}

export interface ResolvedChart {
	xAxisKey: string;
	series: SeriesSpec[];
}

export function blockRef<Component extends StoryKitEditableBlock>(
	component: Component,
	props: object,
): StoryKitBlockRef & { component: Component } {
	return { component, props: { ...props } };
}

export function resolveChart(
	rows: Row[],
	columns: string[],
	{ xKey, series, breakdownKey }: ChartOptions,
	chartType?: ChartType,
): ResolvedChart {
	const xAxisKey = chartType === 'scatter' ? (xKey ?? columns[0]) : resolveXKey(rows, columns, xKey);
	const inputs =
		series ??
		columns.filter((column) => column !== xAxisKey && column !== breakdownKey && isNumericColumn(rows, column));
	return { xAxisKey, series: inputs.map(toSeriesSpec) };
}

export function resolveXKey(rows: Row[], columns: string[], xKey?: string): string {
	return xKey ?? columns.find((column) => !isNumericColumn(rows, column)) ?? columns[0];
}

export function resolveShowLegend(chartType: ChartType, resolved: ResolvedChart, options: ChartOptions = {}): boolean {
	return options.showLegend ?? (isPieChart(chartType) || resolved.series.length > 1 || Boolean(options.breakdownKey));
}

export function toSeriesConfigs(series: SeriesSpec[], options: FormatOptions): displayChart.SeriesConfig[] {
	const chartFormat = toChartValueFormat(options);
	return series.map((spec) =>
		withoutUndefined({
			data_key: spec.key,
			label: spec.label,
			color: spec.color,
			value_format: spec.valueFormat ?? chartFormat,
			is_total: spec.isTotal,
			series_type: spec.type,
			y_axis: spec.axis,
		}),
	);
}

export function barChartType(stacked: boolean, horizontal: boolean, percent: boolean): ChartType {
	if (horizontal) {
		return percent ? 'horizontal_bar_100' : 'horizontal_bar';
	}
	if (stacked) {
		return percent ? 'stacked_bar_100' : 'stacked_bar';
	}
	return 'bar';
}

export function lineChartType(area: boolean, stacked: boolean, percent: boolean): ChartType {
	if (stacked) {
		return percent ? 'stacked_area_100' : 'stacked_area';
	}
	return area ? 'area' : 'line';
}

export function chartBlockConfig(
	chartType: ChartType,
	queryId: string | undefined,
	title: string | undefined,
	resolved: ResolvedChart,
	options: ChartOptions,
): StoryBlockChartConfig {
	return withoutUndefined({
		query_id: queryId ?? '',
		chart_type: chartType,
		title: title ?? '',
		x_axis_key: resolved.xAxisKey,
		x_axis_type: options.xAxisType ?? null,
		x_axis_label: options.xAxisLabel,
		series: toSeriesConfigs(resolved.series, options),
		y_axis_min: options.yAxisMin,
		y_axis_max: options.yAxisMax,
		y_axis_label: options.yAxisLabel,
		y_axis_right_min: options.yAxisRightMin,
		y_axis_right_max: options.yAxisRightMax,
		y_axis_right_label: options.yAxisRightLabel,
		show_data_labels: options.showDataLabels,
		show_legend: options.showLegend,
		hide_total: options.hideTotal,
		breakdown_key: options.breakdownKey,
		breakdown_limit: options.breakdownLimit,
		height: options.height,
	});
}

export function kpiBlockConfig(
	queryId: string | undefined,
	title: string | undefined,
	value: { key: string; label?: string; valueFormat?: displayChart.ValueFormat },
	xAxisKey: string,
	comparison: displayChart.ComparisonMode | undefined,
): StoryBlockChartConfig {
	return withoutUndefined({
		query_id: queryId ?? '',
		chart_type: 'kpi_card',
		title: title ?? '',
		x_axis_key: xAxisKey,
		x_axis_type: null,
		series: [withoutUndefined({ data_key: value.key, label: value.label, value_format: value.valueFormat })],
		comparison_mode: comparison,
	});
}

function toSeriesSpec(input: SeriesInput): SeriesSpec {
	return typeof input === 'string' ? { key: input } : input;
}
