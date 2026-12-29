import { buildChart, labelize, sortByDateKey } from '@nao/shared/chart-builder';
import {
	applyBreakdown,
	buildSeriesChartConfig,
	buildSeriesLegendPayload,
	seriesColorAt as seriesColor,
	useSeriesVisibility,
} from '@nao/shared/chart-series';
import { ChartConfigProvider, ChartLegendContent, ChartTooltipContent } from '@nao/shared/chart-tooltip';
import {
	isComboChart,
	isPercentStackedChartType,
	isPieChart,
	resolveHorizontalBarHeightLayout,
} from '@nao/shared/chart-types';
import { toFiniteNumber } from '@nao/shared/chart-values';
import { displayChart } from '@nao/shared/tools';
import { useId } from 'react';
import { Legend, ResponsiveContainer, Tooltip } from 'recharts';

import { isPrintMode } from '../story-host';

import { Block, BlockState } from './block';
import { chartBlockConfig, resolveChart, resolveShowLegend, toSeriesConfigs } from './block-config';
import { withNumericValues } from './columns';
import { useStoryTheme } from './hooks';
import { piePresentation, pieTooltipLabel } from './pie';
import { useBlockData } from './use-block-data';
import type { BlockDataSource, Row } from './use-block-data';
import type { ChartOptions } from './block-config';
import type { BlockProps } from './block';
import type { ChartType } from '@nao/shared/chart-types';
import type { StoryBlockEditRequest } from '@nao/shared/story-app';

export { seriesColor };

export interface ChartProps extends BlockProps, BlockDataSource, ChartOptions {
	showGrid?: boolean;
}

interface ChartBlockProps extends ChartProps {
	kind: string;
	chartType: ChartType;
	blockRef: StoryBlockEditRequest['block'];
}

const DEFAULT_CHART_HEIGHT = 260;

const CHART_MARGIN = { top: 8, right: 8, bottom: 0, left: 0 };

export function ChartBlock({
	kind,
	chartType,
	blockRef,
	queryId,
	data,
	sql,
	databaseId,
	filters,
	params,
	height: requestedHeight,
	showGrid = true,
	title,
	description,
	className,
	style,
	...options
}: ChartBlockProps) {
	const source = useBlockData({ queryId, data, sql, databaseId, filters, params });
	const resolved = source.status === 'ready' ? resolveChart(source.rows, source.columns, options, chartType) : null;
	const showLegend = resolved ? resolveShowLegend(chartType, resolved, options) : false;
	const edit =
		resolved && source.status === 'ready'
			? {
					block: blockRef,
					config: chartBlockConfig(chartType, queryId, title, resolved, {
						...options,
						height: requestedHeight,
						showLegend,
					}),
					columns: source.columns,
					rows: source.rows,
				}
			: undefined;

	return (
		<Block
			kind={kind}
			queryId={queryId}
			title={title}
			description={description}
			className={className}
			style={style}
			edit={edit}
			source={source}
		>
			<BlockState data={source}>
				{(rows) =>
					resolved && (
						<ChartBody
							rows={toChartRows(rows, resolved, chartType, options.xAxisType)}
							chartType={chartType}
							xAxisKey={resolved.xAxisKey}
							series={toSeriesConfigs(resolved.series, options)}
							height={requestedHeight}
							showLegend={showLegend}
							showGrid={showGrid}
							options={options}
						/>
					)
				}
			</BlockState>
		</Block>
	);
}

interface ChartBodyProps {
	rows: Row[];
	chartType: ChartType;
	xAxisKey: string;
	series: displayChart.SeriesConfig[];
	height?: number;
	showLegend: boolean;
	showGrid: boolean;
	options: ChartOptions;
}

function ChartBody({ chartType, xAxisKey, height, showLegend, showGrid, options, ...data }: ChartBodyProps) {
	const { rows, series } = applyBreakdown({
		...data,
		chartType,
		xAxisKey,
		breakdownKey: options.breakdownKey,
		breakdownLimit: options.breakdownLimit,
	});
	const theme = useStoryTheme();
	const gradientIdPrefix = useId();
	const { visibleSeries, hiddenSeriesKeys, handleToggleSeriesVisibility, handleIsolateSeries } =
		useSeriesVisibility(series);
	const isDualAxis = isComboChart(chartType) && visibleSeries.some((item) => item.y_axis === 'right');
	const pie = isPieChart(chartType) && series[0] ? piePresentation(rows, xAxisKey, series[0]) : null;
	const horizontalBarHeight = resolveHorizontalBarHeightLayout({
		chartType,
		rowCount: rows.length,
		requestedHeight: height,
		defaultHeight: DEFAULT_CHART_HEIGHT,
	});
	const resolvedHeight =
		horizontalBarHeight?.contentHeight ?? displayChart.clampChartHeight(height ?? DEFAULT_CHART_HEIGHT);
	const scrollsVertically = !isPrintMode() && Boolean(horizontalBarHeight?.scrolls);
	const legendPayload = pie?.legendPayload ?? buildSeriesLegendPayload(series, hiddenSeriesKeys, labelize);

	if (isPieChart(chartType) && !pie) {
		return <div className='nao-block__state'>No numeric column to chart.</div>;
	}

	const chart = buildChart({
		data: pie?.rows ?? rows,
		chartType,
		xAxisKey,
		xAxisType: resolveXAxisType(chartType, options.xAxisType),
		xAxisLabel: options.xAxisLabel,
		xAxisOrientation: scrollsVertically ? 'top' : undefined,
		yAxisMin: options.yAxisMin,
		yAxisMax: options.yAxisMax,
		yAxisLabel: options.yAxisLabel,
		yAxisRightMin: options.yAxisRightMin,
		yAxisRightMax: options.yAxisRightMax,
		yAxisRightLabel: options.yAxisRightLabel,
		showDataLabels: options.showDataLabels,
		series: visibleSeries,
		colorFor: pie?.colorFor ?? seriesColorLookup(series),
		showGrid,
		margin: CHART_MARGIN,
		backgroundColor: 'var(--card)',
		gradientIdPrefix,
		idPrefix: gradientIdPrefix,
		chartStyle: theme ? { barRadius: theme.charts.barRadius } : undefined,
		children: [
			<Tooltip
				key='tooltip'
				animationDuration={150}
				animationEasing='linear'
				allowEscapeViewBox={{ y: false, x: false }}
				content={
					<ChartTooltipContent
						percent={isPercentStackedChartType(chartType)}
						isDualAxis={isDualAxis}
						hideTotal={options.hideTotal}
						nameKey={pie ? series[0]?.data_key : undefined}
						labelFormatter={(value, items) => (pie ? pieTooltipLabel(items) : labelize(value))}
					/>
				}
			/>,
			showLegend && !scrollsVertically && (
				<Legend
					key='legend'
					payload={legendPayload}
					layout='horizontal'
					align='center'
					verticalAlign='bottom'
					content={
						<ChartLegendContent
							onItemClick={pie ? undefined : handleToggleSeriesVisibility}
							onItemDoubleClick={pie ? undefined : handleIsolateSeries}
						/>
					}
				/>
			),
		].filter(Boolean),
	});

	const chartElement = (
		<div className='nao-chart' style={{ height: resolvedHeight }}>
			<ResponsiveContainer width='100%' height='100%'>
				{chart}
			</ResponsiveContainer>
		</div>
	);

	return (
		<ChartConfigProvider config={pie?.config ?? buildSeriesChartConfig(series, labelize)}>
			{scrollsVertically && horizontalBarHeight ? (
				<>
					<div
						className='nao-chart-scroll'
						style={{ height: horizontalBarHeight.viewportHeight, overflowY: 'auto' }}
						role='region'
						aria-label='Scrollable chart'
						tabIndex={0}
					>
						{chartElement}
					</div>
					{showLegend && (
						<ChartLegendContent
							payload={legendPayload}
							onItemClick={pie ? undefined : handleToggleSeriesVisibility}
							onItemDoubleClick={pie ? undefined : handleIsolateSeries}
						/>
					)}
				</>
			) : (
				chartElement
			)}
		</ChartConfigProvider>
	);
}

function resolveXAxisType(chartType: ChartType, xAxisType: ChartOptions['xAxisType']): 'number' | 'category' {
	if (xAxisType === 'number' || xAxisType === 'category') {
		return xAxisType;
	}
	return chartType === 'scatter' ? 'number' : 'category';
}

/** Rows come in query order, so a date axis is sorted to read left to right like the chat's charts. */
function toChartRows(
	rows: Row[],
	{ xAxisKey, series }: { xAxisKey: string; series: { key: string }[] },
	chartType: ChartType,
	xAxisType: ChartOptions['xAxisType'],
): Row[] {
	const chartRows = rows.map((row) => {
		const next: Row = { ...row };
		for (const { key } of series) {
			next[key] = toFiniteNumber(row[key]);
		}
		return next;
	});
	if (xAxisType === 'date') {
		return sortByDateKey(chartRows, xAxisKey);
	}
	return resolveXAxisType(chartType, xAxisType) === 'number' ? withNumericValues(chartRows, [xAxisKey]) : chartRows;
}

function seriesColorLookup(series: displayChart.SeriesConfig[]): (key: string, index: number) => string {
	const colors = new Map(series.map((item, index) => [item.data_key, item.color || seriesColor(index)]));
	return (key, index) => colors.get(key) ?? seriesColor(index);
}
