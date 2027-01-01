export const BUILTIN_CHART_TYPES = [
	'bar',
	'stacked_bar',
	'stacked_bar_100',
	'horizontal_bar',
	'horizontal_bar_100',
	'line',
	'area',
	'stacked_area',
	'stacked_area_100',
	'mixed',
	'pie',
	'donut',
	'kpi_card',
	'scatter',
	'radar',
] as const;

export const DEFAULT_COLORS = [
	'#104e64',
	'#f54900',
	'#009689',
	'#ffb900',
	'#fe9a00',
	'#ff6467',
	'#8851eb',
	'#345fcf',
	'#23a136',
	'#d259bc',
	'#00afcb',
];

export const SERIES_COLORS = DEFAULT_COLORS.map((_, index) => `var(--chart-${index + 1})`);

export function seriesColorAt(index: number): string {
	return SERIES_COLORS[index % SERIES_COLORS.length];
}

export type ChartType = (typeof BUILTIN_CHART_TYPES)[number];

const STACKED_CHART_TYPES = new Set<ChartType>([
	'stacked_bar',
	'stacked_bar_100',
	'horizontal_bar',
	'horizontal_bar_100',
	'stacked_area',
	'stacked_area_100',
]);
const PERCENT_STACKED_CHART_TYPES = new Set<ChartType>(['stacked_bar_100', 'horizontal_bar_100', 'stacked_area_100']);
const HORIZONTAL_BAR_CHART_TYPES = new Set<ChartType>(['horizontal_bar', 'horizontal_bar_100']);

export const MIN_CHART_HEIGHT = 200;
export const MAX_CHART_HEIGHT = 2000;
export const DEFAULT_CHAT_CHART_HEIGHT = 400;
export const HORIZONTAL_BAR_ROW_HEIGHT = 18;
export const HORIZONTAL_BAR_CHROME_HEIGHT = 80;
export const MAX_HORIZONTAL_BAR_VIEWPORT_HEIGHT = 800;
const X_AXIS_REQUIRED_CHART_TYPES = new Set<ChartType>([
	'bar',
	'horizontal_bar',
	'horizontal_bar_100',
	'line',
	'area',
	'stacked_area',
	'stacked_area_100',
	'stacked_bar_100',
	'mixed',
	'scatter',
	'radar',
]);

const AXIS_LABEL_UNSUPPORTED_CHART_TYPES = new Set<ChartType>([
	'pie',
	'donut',
	'kpi_card',
	'radar',
	'horizontal_bar',
	'horizontal_bar_100',
]);

export function isBuiltinChartType(type: string): type is ChartType {
	return (BUILTIN_CHART_TYPES as readonly string[]).includes(type);
}

export function isStackedChartType(type: string): boolean {
	return isBuiltinChartType(type) && STACKED_CHART_TYPES.has(type);
}

export function isPercentStackedChartType(type: string): boolean {
	return isBuiltinChartType(type) && PERCENT_STACKED_CHART_TYPES.has(type);
}

export function isHorizontalBarChart(type: string): type is ChartType {
	return isBuiltinChartType(type) && HORIZONTAL_BAR_CHART_TYPES.has(type);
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

export function clampChartHeight(height: number): number {
	if (!Number.isFinite(height)) {
		return MIN_CHART_HEIGHT;
	}
	return Math.round(Math.min(MAX_CHART_HEIGHT, Math.max(MIN_CHART_HEIGHT, height)));
}

export interface HorizontalBarHeightLayout {
	contentHeight: number;
	viewportHeight: number;
	scrolls: boolean;
}

export interface ResolveHorizontalBarHeightOptions {
	chartType: string;
	rowCount: number;
	requestedHeight?: number;
	/** Height the container already gives the chart when no explicit height is set. Only expand past this. */
	defaultHeight?: number;
	maxViewportHeight?: number | null;
}

/**
 * Computes readable content and viewport heights for horizontal bar charts.
 * Returns undefined when no override is needed so small charts keep their container's natural sizing.
 */
export function resolveHorizontalBarHeightLayout({
	chartType,
	rowCount,
	requestedHeight,
	defaultHeight,
	maxViewportHeight = MAX_HORIZONTAL_BAR_VIEWPORT_HEIGHT,
}: ResolveHorizontalBarHeightOptions): HorizontalBarHeightLayout | undefined {
	if (!isHorizontalBarChart(chartType)) {
		return undefined;
	}
	const readableHeight = Math.min(
		MAX_CHART_HEIGHT,
		Math.max(0, rowCount) * HORIZONTAL_BAR_ROW_HEIGHT + HORIZONTAL_BAR_CHROME_HEIGHT,
	);
	if (requestedHeight !== undefined) {
		const viewportHeight = clampChartHeight(requestedHeight);
		const contentHeight = Math.max(viewportHeight, readableHeight);
		return { contentHeight, viewportHeight, scrolls: contentHeight > viewportHeight };
	}
	if (defaultHeight !== undefined && readableHeight <= defaultHeight) {
		return undefined;
	}
	const contentHeight = Math.max(MIN_CHART_HEIGHT, readableHeight);
	const viewportHeight = maxViewportHeight === null ? contentHeight : Math.min(contentHeight, maxViewportHeight);
	return { contentHeight, viewportHeight, scrolls: contentHeight > viewportHeight };
}

export function usesDefaultChartAspect(options: {
	chartType: string;
	rowCount: number;
	requestedHeight?: number;
	defaultHeight: number;
}): boolean {
	if (options.chartType === 'kpi_card' || options.requestedHeight !== undefined) {
		return false;
	}
	return resolveHorizontalBarHeightLayout(options) === undefined;
}

export function chartTypeRequiresXAxisKey(type: string): boolean {
	return !isBuiltinChartType(type) || X_AXIS_REQUIRED_CHART_TYPES.has(type);
}

export function isPieChart(chartType: string): boolean {
	return chartType === 'pie' || chartType === 'donut';
}

export function chartTypeSupportsAxisLabels(type: string): boolean {
	return isBuiltinChartType(type) && !AXIS_LABEL_UNSUPPORTED_CHART_TYPES.has(type);
}

export function resolveShowDataLabels(type: string, showDataLabels?: boolean): boolean {
	return showDataLabels ?? type === 'horizontal_bar';
}

export function chartTypeSupportsComboSeries(type: ChartType): boolean {
	return type === 'mixed';
}

export function isComboChart(type: ChartType): boolean {
	return chartTypeSupportsComboSeries(type);
}

/** Why a built-in chart cannot be drawn from these columns, or null when it can. */
export function builtinChartConfigError(
	chartType: ChartType,
	{ xAxisKey, seriesCount, hasBreakdown = false }: { xAxisKey?: string; seriesCount: number; hasBreakdown?: boolean },
): string | null {
	if (chartTypeRequiresXAxisKey(chartType) && !xAxisKey) {
		return `xAxisKey is required for ${chartType} charts.`;
	}
	if (isPieChart(chartType) && seriesCount !== 1) {
		return `${chartType === 'donut' ? 'Donut' : 'Pie'} charts require exactly one series.`;
	}
	if (seriesCount === 0) {
		return 'At least one series is required.';
	}
	if (isStackedChartType(chartType) && chartType !== 'horizontal_bar' && seriesCount < 2 && !hasBreakdown) {
		return `Stacked ${chartType.includes('bar') ? 'bar' : 'area'} chart requires at least two series. Set breakdown_key to the column whose values should each become a stack.`;
	}
	return null;
}
