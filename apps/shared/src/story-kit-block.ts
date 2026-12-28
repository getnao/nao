import { labelize } from './chart-builder';
import type { StoryBlockChartConfig, StoryKitChartBlock } from './story-app';
import type * as displayChart from './tools/display-chart';
import { withoutUndefined } from './utils';

export type SeriesInput =
	| string
	| {
			key: string;
			label?: string;
			color?: string;
			valueFormat?: displayChart.ValueFormat;
			isTotal?: boolean;
			type?: displayChart.SeriesType;
			axis?: displayChart.YAxisSide;
	  };

export type SeriesSpec = Exclude<SeriesInput, string>;

export interface KitBlockElement {
	component: StoryKitChartBlock;
	props: Record<string, unknown>;
}

export type KitBlockSourceConfig = Omit<StoryBlockChartConfig, 'chart_type'> & { chart_type: string };

export function kitBlockFromConfig(config: KitBlockSourceConfig): KitBlockElement {
	if (config.chart_type === 'kpi_card') {
		const [value] = config.series;
		return {
			component: 'KpiCard',
			props: withoutUndefined({
				title: config.title || undefined,
				valueKey: value?.data_key,
				label: value?.label,
				valueFormat: value?.value_format,
				xKey: config.x_axis_key || undefined,
				comparison: config.comparison_mode,
			}),
		};
	}
	const { component, props } = presetForChartType(config.chart_type);
	return {
		component,
		props: withoutUndefined({
			...props,
			title: config.title || undefined,
			xKey: config.x_axis_key,
			xAxisType: config.x_axis_type ?? undefined,
			xAxisLabel: config.x_axis_label,
			series: config.series.map(toSeriesInput),
			yAxisMin: config.y_axis_min,
			yAxisMax: config.y_axis_max,
			yAxisLabel: config.y_axis_label,
			yAxisRightMin: config.y_axis_right_min,
			yAxisRightMax: config.y_axis_right_max,
			yAxisRightLabel: config.y_axis_right_label,
			showDataLabels: config.show_data_labels,
			showLegend: config.show_legend,
			hideTotal: config.hide_total,
			breakdownKey: config.breakdown_key,
			breakdownLimit: config.breakdown_limit,
			height: config.height,
		}),
	};
}

function presetForChartType(chartType: string): KitBlockElement {
	switch (chartType) {
		case 'bar':
			return { component: 'BarChart', props: {} };
		case 'stacked_bar':
			return { component: 'BarChart', props: { stacked: true } };
		case 'stacked_bar_100':
			return { component: 'BarChart', props: { stacked: true, percent: true } };
		case 'horizontal_bar':
			return { component: 'BarChart', props: { horizontal: true } };
		case 'horizontal_bar_100':
			return { component: 'BarChart', props: { horizontal: true, percent: true } };
		case 'line':
			return { component: 'LineChart', props: {} };
		case 'area':
			return { component: 'LineChart', props: { area: true } };
		case 'stacked_area':
			return { component: 'LineChart', props: { stacked: true } };
		case 'stacked_area_100':
			return { component: 'LineChart', props: { stacked: true, percent: true } };
		default:
			return { component: 'Chart', props: { type: chartType } };
	}
}

function toSeriesInput(series: displayChart.SeriesConfig): SeriesInput {
	const spec: SeriesSpec = withoutUndefined({
		key: series.data_key,
		label: series.label && series.label !== labelize(series.data_key) ? series.label : undefined,
		color: series.color,
		valueFormat: series.value_format,
		isTotal: series.is_total,
		type: series.series_type,
		axis: series.y_axis,
	});
	return Object.keys(spec).length === 1 ? spec.key : spec;
}
