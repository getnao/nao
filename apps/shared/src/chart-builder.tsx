import React from 'react';
import {
	Area,
	AreaChart,
	Bar,
	BarChart,
	CartesianGrid,
	Cell,
	ComposedChart,
	Customized,
	Line,
	Pie,
	PieChart,
	PolarAngleAxis,
	PolarGrid,
	PolarRadiusAxis,
	Radar,
	RadarChart,
	Rectangle,
	ReferenceLine,
	Scatter,
	ScatterChart,
	XAxis,
	YAxis,
} from 'recharts';

import {
	DATA_LABEL_ANCHOR_GAP,
	DATA_LABEL_MARGIN_TOP,
	DATA_LABEL_X_AXIS_FOOTROOM,
	getDataLabelSetup,
	getRenderedSeries,
	PIE_LABELLED_OUTER_RADIUS,
	renderDataLabelsLayer,
	renderPieDataLabelsLayer,
	shouldReserveDataLabelHeadroom,
	shouldReserveStackTotalFootroom,
	sumStackValue,
} from './chart-data-labels';
import {
	collectAxisValues,
	collectStackedAxisValues,
	computeNiceDomain,
	resolveBarYAxisDomain,
	resolveYAxisDomain,
} from './chart-domain';
import { CHART_FONT_STACK } from './chart-fonts';
import { type ChartStyle, DEFAULT_CHART_STYLE } from './chart-style';
import {
	type ChartType,
	isComboChart,
	isPercentStackedChartType,
	isPieChart,
	isStackedChartType,
	resolveShowDataLabels,
} from './chart-types';
import {
	attachValueAffixes,
	DEFAULT_CHART_NUMBER_LOCALE,
	formatChartValue,
	formatCompactNumber,
	formatCompactUnit,
	getChartLevelValueFormat,
	localizeDecimal,
	niceAxisMax,
	toFiniteNumber,
} from './chart-values';
import { type DateFormatSettings, formatDateValue, isIsoDateLike } from './date';
import { partAttributes, type StoryBlockPart } from './story-parts';
import type * as displayChart from './tools/display-chart';
import { capitalizeWords } from './utils';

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

const CHART_LABEL_FONT_SIZE = 12;
const AXIS_TICK = { fontSize: CHART_LABEL_FONT_SIZE, fontFamily: CHART_FONT_STACK };
const AXIS_TICK_PART = partAttributes({ kind: 'axis-tick' });
const SELECTABLE_AXIS_TICK = { ...AXIS_TICK, ...AXIS_TICK_PART };
const POINT_HIT_RADIUS = 4;
const MAX_SELECTABLE_POINTS = 1000;
const CATEGORY_XAXIS_HEIGHT = 56;
const X_AXIS_LABEL_HEIGHT = 22;

/** Beyond this many slices, pie/donut charts bucket the smallest into a single "Other" slice. */
const MAX_PIE_SLICES = DEFAULT_COLORS.length - 1;

const DONUT_INNER_RADIUS = '45%';

const STACK_SEPARATOR_WIDTH = 1;
/**
 * Thin separator drawn between stacked segments. Using the chart background color makes the
 * outer edges blend into the background while the boundary between two segments reads as a gap,
 * so it stays theme-correct (white in light, dark surface in dark mode). The `var()` resolves
 * in the browser; the concrete fallback covers the backend PNG/HTML export where the backend
 * passes an explicit `backgroundColor` and CSS vars do not resolve.
 */
const DEFAULT_BACKGROUND = 'var(--background, #ffffff)';
/** Resolves from the browser theme, with a concrete fallback for backend exports. */
const MUTED_FOREGROUND = 'var(--muted-foreground, #6b7280)';

/**
 * Reserved width for the Y axis band. Smaller than the Recharts default (60)
 * so the tick labels sit close to the chart's left edge, aligned under the
 * title. Y values are abbreviated by `formatYAxisTick` (e.g. `1.2K`).
 */
const Y_AXIS_WIDTH = 36;
const VALUE_AXIS_DEFAULT_WIDTH = 40;
const VALUE_AXIS_MAX_WIDTH = 120;
const VALUE_AXIS_CHARACTER_WIDTH = 7;
const VALUE_AXIS_PADDING = 12;
const HORIZONTAL_BAR_CATEGORY_AXIS_MIN_WIDTH = 60;
const HORIZONTAL_BAR_CATEGORY_MAX_LABEL_CHARS = 18;
const HORIZONTAL_BAR_CATEGORY_AXIS_MAX_WIDTH =
	HORIZONTAL_BAR_CATEGORY_MAX_LABEL_CHARS * VALUE_AXIS_CHARACTER_WIDTH + VALUE_AXIS_PADDING;
const HORIZONTAL_BAR_LABEL_MIN_FONT_SIZE = 9;
const HORIZONTAL_BAR_SIZE = 10;
const HORIZONTAL_BAR_MAX_SIZE = 28;
const HORIZONTAL_BAR_CATEGORY_GAP = '20%';
const HORIZONTAL_BAR_RADIUS = 999;
const HORIZONTAL_BAR_TRACK_COLOR = 'var(--muted, #e5e7eb)';
const HORIZONTAL_BAR_BASELINE_COLOR = 'var(--muted-foreground, #6b7280)';
const HORIZONTAL_BAR_ORIGINAL_VALUE_KEY = '__naoHorizontalBarValue';
const HORIZONTAL_BAR_VALUE_LABEL_RIGHT_PADDING = 4;
const HORIZONTAL_BAR_LABEL_VERTICAL_ROOM = Math.ceil(CHART_LABEL_FONT_SIZE / 2) + 2;
/** Reserves horizontal room for a rotated axis title so it does not overlap tick values. */
const AXIS_LABEL_WIDTH = 20;

export function labelize(key: unknown, dateFormat?: DateFormatSettings | null): string {
	const str = String(key);
	if (isIsoDateLike(str)) {
		return formatDateValue(str, dateFormat);
	}
	return capitalizeWords(str.replace(/_/g, ' '));
}

/**
 * Formats a Y axis tick so it stays short enough for the narrow axis band
 * ({@link Y_AXIS_WIDTH}px) without losing meaningful precision. Abbreviates by
 * absolute value while preserving the sign (`1020` → `1.02K`, `-1_500_000` →
 * `-1.5M`) with a 2-decimal mantissa so near-boundary ticks stay distinct.
 * Sub-integer magnitudes keep two significant digits (`0.004` → `0.004`) rather
 * than rounding to `0`.
 */
export function formatYAxisTick(value: number, locale = DEFAULT_CHART_NUMBER_LOCALE): string {
	const abs = Math.abs(value);
	if (abs >= 1_000) {
		return formatCompactUnit(value, 2, locale);
	}
	if (Number.isInteger(value)) {
		return String(value);
	}
	return localizeDecimal(String(Number(abs < 1 ? value.toPrecision(2) : value.toFixed(2))), locale);
}

/** Keeps the digits as they are, so a year stays 2024, and only localizes the decimal separator. */
function formatNumericXAxisTick(value: number | string, locale: string): string {
	return typeof value === 'number' ? localizeDecimal(String(value), locale) : String(value);
}

export function computeValueAxisWidth(
	axisValues: number[],
	valueFormat?: displayChart.ValueFormat,
	hasLabel = false,
	locale = DEFAULT_CHART_NUMBER_LOCALE,
): number {
	const labelAllowance = hasLabel ? AXIS_LABEL_WIDTH : 0;
	if (axisValues.length === 0) {
		return VALUE_AXIS_DEFAULT_WIDTH + labelAllowance;
	}

	let minimumValue = axisValues[0];
	let maximumValue = axisValues[0];
	for (const value of axisValues) {
		minimumValue = Math.min(minimumValue, value);
		maximumValue = Math.max(maximumValue, value);
	}

	const candidates = [minimumValue, maximumValue, 0];
	if (maximumValue > 0) {
		candidates.push(niceAxisMax(maximumValue));
	}
	if (minimumValue < 0) {
		candidates.push(-niceAxisMax(Math.abs(minimumValue)));
	}

	const maximumLabelLength = Math.max(
		...candidates.map((value) => formatValueYAxisTick(value, valueFormat, locale).length),
	);
	const estimatedWidth =
		maximumLabelLength * VALUE_AXIS_CHARACTER_WIDTH + VALUE_AXIS_PADDING + labelAllowance + labelAllowance;
	return Math.min(
		VALUE_AXIS_MAX_WIDTH + labelAllowance + labelAllowance,
		Math.max(Y_AXIS_WIDTH + labelAllowance + labelAllowance, estimatedWidth),
	);
}

/** Formats a 0–1 stack ratio (from Recharts `stackOffset="expand"`) as a whole-number percentage. */
export function formatPercentAxisTick(value: number): string {
	return `${Math.round(value * 100)}%`;
}

/**
 * Denominator for 100% stacked shares: the sum of the stacked (non-total) series values.
 * Already-aggregated total series are excluded so the parts sum to exactly 100%.
 */
export function sumPercentStackBase(entries: { value: number; isTotal?: boolean }[]): number {
	return entries.reduce((sum, entry) => (entry.isTotal ? sum : sum + entry.value), 0);
}

/** Formats a single value as its share of `total`, e.g. `42.5%`. Used for 100% stacked tooltips. */
export function formatPercentShare(value: number, total: number, locale = DEFAULT_CHART_NUMBER_LOCALE): string {
	if (!total) {
		return '0%';
	}
	const share = (value / total) * 100;
	const rounded = Math.round(share * 10) / 10;
	return `${Number.isInteger(rounded) ? rounded : localizeDecimal(rounded.toFixed(1), locale)}%`;
}

export type KpiComparisonDirection = 'up' | 'down' | 'flat';

export interface KpiComparison {
	valueText: string;
	direction: KpiComparisonDirection;
	colored: boolean;
	periodLabel: string;
}

export function computeKpiComparison(
	data: Record<string, unknown>[],
	xAxisKey: string,
	dataKey: string,
	mode: displayChart.ComparisonMode | undefined,
	locale = DEFAULT_CHART_NUMBER_LOCALE,
): KpiComparison | null {
	if (!mode || mode === 'none' || data.length < 2) {
		return null;
	}
	const currentRow = data[data.length - 1];
	const previousRow = data[data.length - 2];
	const current = toFiniteNumber(currentRow?.[dataKey]);
	const previous = toFiniteNumber(previousRow?.[dataKey]);
	if (current == null || previous == null) {
		return null;
	}
	const delta = current - previous;
	const direction: KpiComparisonDirection = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';
	const dateKey = resolveDateKey(currentRow, xAxisKey, dataKey);
	const periodLabel =
		dateKey == null ? 'previous period' : describePreviousPeriod(previousRow?.[dateKey], currentRow?.[dateKey]);

	if (mode === 'percentage') {
		if (previous === 0) {
			return null;
		}
		const pct = (delta / Math.abs(previous)) * 100;
		return { valueText: formatPercentMagnitude(Math.abs(pct), locale), direction, colored: true, periodLabel };
	}
	if (mode === 'variation') {
		return { valueText: formatCompactNumber(Math.abs(delta), locale), direction, colored: true, periodLabel };
	}
	return { valueText: formatCompactNumber(Math.abs(delta), locale), direction, colored: false, periodLabel };
}

function formatPercentMagnitude(value: number, locale: string): string {
	const rounded = Math.round(value * 10) / 10;
	return `${Number.isInteger(rounded) ? rounded : localizeDecimal(rounded.toFixed(1), locale)}%`;
}

export function describePreviousPeriod(previousX: unknown, currentX: unknown): string {
	const prev = parseDateMs(previousX);
	const curr = parseDateMs(currentX);
	if (prev == null || curr == null) {
		return 'previous period';
	}
	const gapDays = Math.round((curr - prev) / 86_400_000);
	if (gapDays === 1) {
		return 'yesterday';
	}
	if (gapDays >= 6 && gapDays <= 8) {
		return 'last week';
	}
	if (gapDays >= 26 && gapDays <= 33) {
		return 'last month';
	}
	if (gapDays >= 80 && gapDays <= 100) {
		return 'last quarter';
	}
	if (gapDays >= 330 && gapDays <= 400) {
		return 'last year';
	}
	return 'previous period';
}

function resolveDateKey(row: Record<string, unknown> | undefined, xAxisKey: string, dataKey: string): string | null {
	if (xAxisKey && parseDateMs(row?.[xAxisKey]) != null) {
		return xAxisKey;
	}
	if (!row) {
		return null;
	}
	for (const key of Object.keys(row)) {
		if (key !== dataKey && parseDateMs(row[key]) != null) {
			return key;
		}
	}
	return null;
}

function parseDateMs(value: unknown): number | null {
	if (typeof value !== 'string') {
		return null;
	}
	const trimmed = value.trim();
	if (!/^\d{4}-\d{2}(?:-\d{2})?(?:[ T].*)?$/.test(trimmed)) {
		return null;
	}
	const normalized = trimmed.length === 7 ? `${trimmed}-01` : trimmed.replace(' ', 'T');
	const ms = new Date(normalized).getTime();
	return Number.isNaN(ms) ? null : ms;
}

export function defaultColorFor(_key: string, index: number): string {
	return DEFAULT_COLORS[index % DEFAULT_COLORS.length];
}

export interface BuildChartProps {
	data: Record<string, unknown>[];
	chartType: ChartType;
	xAxisKey: string;
	xAxisType?: 'number' | 'category';
	series: displayChart.SeriesConfig[];
	colorFor?: (key: string, index: number) => string;
	labelFormatter?: (value: string) => string;
	valueFormatter?: (value: number) => string;
	/** BCP 47 locale used to format numbers in axes, labels, tooltips and KPI cards. Defaults to `en-US`. */
	numberLocale?: string;
	showGrid?: boolean;
	children?: React.ReactNode[];
	margin?: { top?: number; right?: number; bottom?: number; left?: number };
	title?: string;
	renderTitle?: boolean;
	maxXAxisTicks?: number;
	compactXAxis?: boolean;
	compactXAxisInterval?: number;
	xAxisTickFontSize?: number;
	xAxisMaxLabelChars?: number;
	xAxisLabel?: string;
	yAxisMin?: number;
	yAxisMax?: number;
	yAxisLabel?: string;
	yAxisRightMin?: number;
	yAxisRightMax?: number;
	yAxisRightLabel?: string;
	/** Chart background color, used as the separator between stacked segments. Pass a concrete color on surfaces where CSS vars do not resolve (backend PNG/HTML export). */
	backgroundColor?: string;
	/** Prefix for SVG gradient ids so multiple charts on one page (and drag clones) don't collide. */
	gradientIdPrefix?: string;
	showDataLabels?: boolean;
	/** When true, Recharts animates series as data changes (e.g. story filters). */
	animate?: boolean;
	comparisonMode?: displayChart.ComparisonMode;
	idPrefix?: string;
	/** Optional node rendered inline to the left of the first KPI card's title (used for a per-column drag handle in the story editor). */
	kpiLeadingSlot?: React.ReactNode;
	/** Recharts-prop styling (bar radius); defaults to nao's look. Themed custom stories pass their own. */
	chartStyle?: ChartStyle;
	hideAxes?: boolean;
}

const CHART_ANIMATION_DURATION_MS = 400;

/**
 * Builds a Recharts element tree from a display_chart tool config.
 *
 * Used by both the frontend (wrapped in ChartContainer + tooltips) and the
 * backend (rendered to SVG via renderToStaticMarkup for image generation).
 */
export function buildChart(props: BuildChartProps) {
	const resolved = buildResolved(props);

	if (resolved.chartType === 'kpi_card') {
		return buildKpiCard(resolved, props.kpiLeadingSlot);
	}
	if (isPieChart(resolved.chartType)) {
		return buildPieChart(resolved);
	}
	if (isComboChart(resolved.chartType)) {
		return buildComboChart(resolved);
	}
	if (
		resolved.chartType === 'line' ||
		resolved.chartType === 'area' ||
		resolved.chartType === 'stacked_area' ||
		resolved.chartType === 'stacked_area_100'
	) {
		return buildAreaChart(resolved);
	}
	if (resolved.chartType === 'scatter') {
		return buildScatterChart(resolved);
	}
	if (resolved.chartType === 'radar') {
		return buildRadarChart(resolved);
	}
	if (resolved.chartType === 'horizontal_bar' || resolved.chartType === 'horizontal_bar_100') {
		return buildHorizontalBarChart(resolved);
	}
	return buildBarChart(resolved);
}

function buildResolved(props: BuildChartProps) {
	const colorFor = props.colorFor ?? defaultColorFor;
	const labelFormatter = props.labelFormatter ?? ((v: string) => labelize(v));

	const title = props.renderTitle !== false ? props.title : undefined;
	const titleChild = title ? renderChartTitle(title) : null;
	const showTitle = titleChild != null;

	const xAxisInterval =
		props.maxXAxisTicks && props.data.length > props.maxXAxisTicks
			? Math.ceil(props.data.length / props.maxXAxisTicks) - 1
			: undefined;

	const isPercent = isPercentStackedChartType(props.chartType);
	// A total series is meaningless in a 100% stack (it would be its own 100%), so drop it
	// from both rendering and normalization to keep the drawn bars and tooltip shares in sync.
	const series = isPercent ? percentStackSeries(props.series) : props.series;
	const data = isPercent ? clampNegativeSeriesValues(props.data, series) : props.data;

	const resolved: ResolvedProps = {
		...props,
		series,
		data,
		colorFor,
		labelFormatter,
		backgroundColor: props.backgroundColor ?? DEFAULT_BACKGROUND,
		chartStyle: props.chartStyle ?? DEFAULT_CHART_STYLE,
		numberLocale: props.numberLocale ?? DEFAULT_CHART_NUMBER_LOCALE,
		xAxisInterval,
		margin: buildChartMargin(props, showTitle),
		children: titleChild ? [titleChild, ...(props.children ?? [])] : props.children,
	};
	return resolved;
}

/** Series that participate in a 100% stack — already-aggregated total series are excluded. */
export function percentStackSeries(series: displayChart.SeriesConfig[]): displayChart.SeriesConfig[] {
	return series.filter((s) => !s.is_total);
}

/**
 * Recharts `stackOffset="expand"` can produce ratios outside 0–1 when a stack mixes
 * positive and negative values, which breaks the fixed 0–100% axis. 100% stacked charts
 * describe part-of-whole compositions, so we treat negative shares as 0 rather than
 * attempting a signed normalization. Only the series `data_key`s are clamped, so a
 * numeric x-axis or other non-series column is never modified.
 */
export function clampNegativeSeriesValues(
	data: Record<string, unknown>[],
	series: displayChart.SeriesConfig[],
): Record<string, unknown>[] {
	const keys = series.map((s) => s.data_key);
	const hasNegative = data.some((row) =>
		keys.some((key) => typeof row[key] === 'number' && (row[key] as number) < 0),
	);
	if (!hasNegative) {
		return data;
	}
	return data.map((row) => {
		const next = { ...row };
		for (const key of keys) {
			if (typeof next[key] === 'number' && (next[key] as number) < 0) {
				next[key] = 0;
			}
		}
		return next;
	});
}

type ResolvedProps = BuildChartProps &
	Required<
		Pick<BuildChartProps, 'colorFor' | 'labelFormatter' | 'backgroundColor' | 'chartStyle' | 'numberLocale'>
	> & {
		xAxisInterval?: number;
	};

function buildChartMargin(props: BuildChartProps, showTitle: boolean) {
	const titleTop = showTitle ? 30 : 0;
	const labelsTop = shouldReserveDataLabelHeadroom(props) ? DATA_LABEL_MARGIN_TOP : 0;
	if (titleTop === 0 && labelsTop === 0) {
		return props.margin;
	}
	return { ...props.margin, top: (props.margin?.top ?? 0) + titleTop + labelsTop };
}

function buildKpiCard(props: ResolvedProps, leadingSlot?: React.ReactNode) {
	const { data, series } = props;

	return (
		<KpiCardContainer>
			{series.map((s, index) => (
				<KpiCard
					key={s.data_key}
					value={data[data.length - 1]?.[s.data_key]}
					displayName={s.label ?? s.data_key}
					comparison={computeKpiComparison(
						data,
						props.xAxisKey,
						s.data_key,
						props.comparisonMode,
						props.numberLocale,
					)}
					numberLocale={props.numberLocale}
					valueFormat={s.value_format}
					leadingSlot={index === 0 ? leadingSlot : undefined}
				/>
			))}
		</KpiCardContainer>
	);
}

function KpiCardContainer({ children }: { children: React.ReactNode }) {
	return <div className='flex w-full flex-wrap justify-start gap-4'>{children}</div>;
}

export interface KpiCardProps {
	value: unknown;
	/** Omitted when the surrounding block already shows the title. */
	displayName?: string;
	comparison: KpiComparison | null;
	valueFormat?: displayChart.ValueFormat;
	numberLocale?: string;
	leadingSlot?: React.ReactNode;
}

/** `nao-kpi-card__*` classes let surfaces without Tailwind (sandboxed custom stories) style the same markup. */
export function KpiCard({ value, displayName, comparison, valueFormat, numberLocale, leadingSlot }: KpiCardProps) {
	let formattedValue = '';

	if (typeof value === 'number') {
		formattedValue = formatChartValue(value, valueFormat, { locale: numberLocale });
	} else if (typeof value === 'string') {
		formattedValue = value;
	}

	const showArrowAndColor = comparison != null && comparison.colored && comparison.direction !== 'flat';
	const trend = showArrowAndColor ? comparison.direction : 'neutral';
	const pillColorClass = showArrowAndColor
		? comparison.direction === 'up'
			? 'text-green-600'
			: 'text-red-600'
		: 'text-muted-foreground';

	return (
		<div className='nao-kpi-card min-w-[160px]'>
			{(displayName || leadingSlot) && (
				<div className='nao-kpi-card__header flex items-center gap-1'>
					{leadingSlot}
					{displayName && (
						<div
							className='nao-kpi-card__name text-lg tracking-wide'
							{...partAttributes({ kind: 'kpi-name', label: displayName })}
						>
							{displayName}
						</div>
					)}
				</div>
			)}
			<div
				className='nao-kpi-card__value text-3xl font-medium tabular-nums'
				{...partAttributes({ kind: 'kpi-value', label: displayName, value: formattedValue })}
			>
				{formattedValue}
			</div>
			{comparison && (
				<div
					className={`nao-kpi-card__comparison nao-kpi-card__comparison--${trend} mt-1.5 flex items-center gap-1.5 whitespace-nowrap text-sm ${pillColorClass}`}
					{...partAttributes({
						kind: 'kpi-comparison',
						label: displayName,
						value: `${comparison.valueText} vs. ${comparison.periodLabel}`,
					})}
				>
					{showArrowAndColor && <KpiTrendArrow direction={comparison.direction} />}
					<span className='nao-kpi-card__comparison-value font-medium tabular-nums'>
						{comparison.valueText}
					</span>
					<span className='font-normal'>vs. {comparison.periodLabel}</span>
				</div>
			)}
		</div>
	);
}

function KpiTrendArrow({ direction }: { direction: KpiComparisonDirection }) {
	return (
		<svg
			width='10'
			height='10'
			viewBox='0 0 14 12'
			fill='currentColor'
			stroke='currentColor'
			strokeWidth='1.6'
			strokeLinejoin='round'
			aria-hidden='true'
			className='shrink-0'
		>
			<path d={direction === 'up' ? 'M7 2.5 12 10 2 10Z' : 'M2 2.5 12 2.5 7 10Z'} />
		</svg>
	);
}

function renderValueYAxis(
	isPercent = false,
	valueFormatter = (value: number) => formatYAxisTick(value),
	yAxisLabel?: string,
) {
	return (
		<YAxis
			width={Y_AXIS_WIDTH + (yAxisLabel ? AXIS_LABEL_WIDTH : 0)}
			tick={SELECTABLE_AXIS_TICK}
			tickLine={false}
			axisLine={false}
			minTickGap={12}
			domain={isPercent ? [0, 1] : undefined}
			tickFormatter={isPercent ? formatPercentAxisTick : valueFormatter}
			label={axisLabel(yAxisLabel, 'left')}
		/>
	);
}

function formatValueYAxisTick(
	value: number,
	valueFormat: displayChart.ValueFormat | undefined,
	locale: string,
): string {
	if (!valueFormat) {
		return formatYAxisTick(value, locale);
	}
	if (valueFormat.d3_format) {
		return formatChartValue(value, valueFormat, { compact: true, locale });
	}
	return attachValueAffixes(formatYAxisTick(value, locale), valueFormat);
}

function renderCategoryXAxis({
	xAxisKey,
	xAxisType,
	numberLocale,
	xAxisInterval,
	labelFormatter,
	compact,
	compactInterval,
	tickFontSize,
	maxLabelChars,
	labelFootroom = 0,
	xAxisLabel,
}: {
	xAxisKey: string;
	xAxisType?: 'number' | 'category';
	numberLocale: string;
	xAxisInterval?: number;
	labelFormatter: (value: string) => string;
	compact?: boolean;
	compactInterval?: number;
	tickFontSize?: number;
	maxLabelChars?: number;
	labelFootroom?: number;
	xAxisLabel?: string;
}) {
	const categoryTickFormatter = compact
		? (value: string) => formatCategoryTick(value, labelFormatter, maxLabelChars)
		: labelFormatter;
	const tickFormatter =
		xAxisType === 'number'
			? (value: number | string) => formatNumericXAxisTick(value, numberLocale)
			: categoryTickFormatter;

	return (
		<XAxis
			dataKey={xAxisKey}
			type={xAxisType}
			domain={['dataMin', 'dataMax']}
			tick={
				compact
					? { ...SELECTABLE_AXIS_TICK, fontSize: tickFontSize ?? AXIS_TICK.fontSize }
					: SELECTABLE_AXIS_TICK
			}
			tickLine
			tickMargin={10 + labelFootroom}
			axisLine={false}
			minTickGap={12}
			interval={compact ? (compactInterval ?? 0) : xAxisInterval}
			tickFormatter={tickFormatter}
			height={CATEGORY_XAXIS_HEIGHT + labelFootroom + (xAxisLabel ? X_AXIS_LABEL_HEIGHT : 0)}
			label={xAxisLabelProps(xAxisLabel)}
			{...(compact ? { angle: -35, textAnchor: 'end' as const } : {})}
		/>
	);
}

function formatCategoryTick(value: string, labelFormatter: (value: string) => string, maxLabelChars?: number): string {
	const label = labelFormatter(value);
	if (maxLabelChars == null) {
		return label;
	}
	const cap = Math.max(3, maxLabelChars);
	return label.length > cap ? `${label.slice(0, cap - 1)}…` : label;
}

function buildHorizontalBarChart(props: ResolvedProps) {
	const { data, chartType, xAxisKey, series, colorFor, labelFormatter, children, xAxisInterval } = props;
	const isPercent = isPercentStackedChartType(chartType);
	const renderedSeries = getRenderedSeries(series, series.length > 1);
	const hasMultipleSeries = renderedSeries.length > 1;
	const seriesKeys = renderedSeries.map((item) => item.data_key);
	const isDiverging = !isPercent && hasNegativeSeriesValue(data, seriesKeys);
	const normalizeValue = isDiverging ? toSignedHorizontalBarValue : clampHorizontalBarValue;
	const clampedRowTotals = data.map((row) =>
		seriesKeys.reduce((total, key) => total + clampHorizontalBarValue(row[key]), 0),
	);
	const signedRowTotals = data.map((row) => sumStackValue(row, renderedSeries) ?? 0);
	const maximum = clampedRowTotals.reduce((current, value) => Math.max(current, value), 0) || 1;
	const hiddenValueAxisDomain: [number, number] = isPercent ? [0, 1] : [0, maximum];
	const showValueAxis = hasMultipleSeries || isDiverging;
	const visibleValueAxisDomainProps = resolveHorizontalBarValueAxisDomainProps(
		data,
		seriesKeys,
		isPercent,
		isDiverging,
	);
	const valueFormat = getChartLevelValueFormat(series);
	const valueFormatter = (value: number) =>
		isPercent ? formatPercentAxisTick(value) : formatChartValue(value, valueFormat, { locale: props.numberLocale });
	const labelValues = isPercent ? clampedRowTotals.map((value) => (value > 0 ? 1 : 0)) : signedRowTotals;
	const showValueLabels = resolveShowDataLabels(props.chartType, props.showDataLabels);
	const tickFormatter = (value: string) =>
		formatCategoryTick(value, labelFormatter, HORIZONTAL_BAR_CATEGORY_MAX_LABEL_CHARS);
	const categoryAxisWidth = computeHorizontalBarCategoryAxisWidth(data, xAxisKey, tickFormatter);
	const valueLabelWidth = showValueLabels ? computeHorizontalBarValueLabelWidth(labelValues, valueFormatter) : 0;
	const horizontalBarValueLabelsLayer = showValueLabels
		? createHorizontalBarValueLabelsLayer(valueFormatter, valueLabelWidth, xAxisInterval)
		: undefined;
	const separatorColor = props.backgroundColor ?? DEFAULT_BACKGROUND;
	const margin = {
		...props.margin,
		top: (props.margin?.top ?? 0) + HORIZONTAL_BAR_LABEL_VERTICAL_ROOM,
		right: (props.margin?.right ?? 0) + valueLabelWidth,
		bottom: (props.margin?.bottom ?? 0) + HORIZONTAL_BAR_LABEL_VERTICAL_ROOM,
	};
	const horizontalBarData = data.map((row, rowIndex) => {
		const normalizedRow: Record<string, unknown> = {
			...row,
			[HORIZONTAL_BAR_ORIGINAL_VALUE_KEY]: labelValues[rowIndex],
		};
		for (const key of seriesKeys) {
			normalizedRow[key] = normalizeValue(row[key]);
		}
		return normalizedRow;
	});

	return (
		<BarChart
			data={horizontalBarData}
			layout='vertical'
			accessibilityLayer
			margin={margin}
			{...(isPercent ? { stackOffset: 'expand' as const } : {})}
			{...(isDiverging && hasMultipleSeries ? { stackOffset: 'sign' as const } : {})}
			{...(hasMultipleSeries ? { barCategoryGap: HORIZONTAL_BAR_CATEGORY_GAP } : {})}
		>
			{props.hideAxes ? (
				<XAxis type='number' hide domain={hiddenValueAxisDomain} />
			) : showValueAxis ? (
				<XAxis
					type='number'
					{...visibleValueAxisDomainProps}
					tick={SELECTABLE_AXIS_TICK}
					tickLine={false}
					axisLine={false}
					minTickGap={12}
					tickFormatter={
						isPercent
							? formatPercentAxisTick
							: (value: number) => formatValueYAxisTick(value, valueFormat, props.numberLocale)
					}
				/>
			) : (
				<XAxis type='number' hide domain={hiddenValueAxisDomain} />
			)}
			{props.hideAxes ? (
				<YAxis type='category' dataKey={xAxisKey} hide />
			) : (
				<YAxis
					type='category'
					dataKey={xAxisKey}
					tick={createHorizontalBarCategoryTick(tickFormatter)}
					tickLine={false}
					axisLine={false}
					interval={xAxisInterval ?? 0}
					width={categoryAxisWidth}
					tickFormatter={tickFormatter}
				/>
			)}
			{isDiverging && !props.hideAxes && (
				<ReferenceLine
					x={0}
					stroke={HORIZONTAL_BAR_BASELINE_COLOR}
					strokeWidth={1}
					{...partAttributes({ kind: 'reference-line', label: 'Baseline' })}
				/>
			)}
			{children}
			{hasMultipleSeries ? (
				renderedSeries.map((item, index) => (
					<Bar
						key={item.data_key}
						dataKey={item.data_key}
						fill={colorFor(item.data_key, index)}
						stackId='stack'
						background={index === 0 && !isDiverging ? renderHorizontalBarBackground : undefined}
						shape={renderHorizontalStackedBarShape(seriesKeys, item.data_key, separatorColor)}
						maxBarSize={HORIZONTAL_BAR_MAX_SIZE}
						isAnimationActive={Boolean(props.animate)}
						animationDuration={CHART_ANIMATION_DURATION_MS}
					>
						{renderDataPointCells(data, item, xAxisKey, props.numberLocale)}
					</Bar>
				))
			) : (
				<Bar
					dataKey={renderedSeries[0]?.data_key}
					fill={colorFor(renderedSeries[0]?.data_key ?? '', 0)}
					radius={[
						HORIZONTAL_BAR_RADIUS,
						HORIZONTAL_BAR_RADIUS,
						HORIZONTAL_BAR_RADIUS,
						HORIZONTAL_BAR_RADIUS,
					]}
					background={isDiverging ? undefined : renderHorizontalBarBackground}
					barSize={HORIZONTAL_BAR_SIZE}
					isAnimationActive={Boolean(props.animate)}
					animationDuration={CHART_ANIMATION_DURATION_MS}
				>
					{renderDataPointCells(data, renderedSeries[0], xAxisKey, props.numberLocale)}
				</Bar>
			)}
			{horizontalBarValueLabelsLayer && <Customized component={horizontalBarValueLabelsLayer} />}
		</BarChart>
	);
}

function clampHorizontalBarValue(value: unknown): number {
	return Math.max(0, toFiniteNumber(value) ?? 0);
}

function toSignedHorizontalBarValue(value: unknown): number {
	return toFiniteNumber(value) ?? 0;
}

function hasNegativeSeriesValue(data: Record<string, unknown>[], seriesKeys: string[]): boolean {
	return data.some((row) => seriesKeys.some((key) => toSignedHorizontalBarValue(row[key]) < 0));
}

function resolveHorizontalBarValueAxisDomainProps(
	data: Record<string, unknown>[],
	seriesKeys: string[],
	isPercent: boolean,
	isDiverging: boolean,
): { domain?: [number, number] } {
	if (isPercent) {
		return { domain: [0, 1] };
	}
	if (!isDiverging) {
		return {};
	}
	const stackValues = collectStackedAxisValues(data, seriesKeys);
	const lowest = Math.min(0, ...stackValues);
	const highest = Math.max(0, ...stackValues);
	return { domain: computeNiceDomain(lowest, highest) };
}

function computeHorizontalBarCategoryAxisWidth(
	data: Record<string, unknown>[],
	xAxisKey: string,
	tickFormatter: (value: string) => string,
): number {
	const longestLabelLength = data.reduce(
		(current, row) => Math.max(current, tickFormatter(String(row[xAxisKey] ?? '')).length),
		0,
	);
	return Math.min(
		HORIZONTAL_BAR_CATEGORY_AXIS_MAX_WIDTH,
		Math.max(
			HORIZONTAL_BAR_CATEGORY_AXIS_MIN_WIDTH,
			longestLabelLength * VALUE_AXIS_CHARACTER_WIDTH + VALUE_AXIS_PADDING,
		),
	);
}

function computeHorizontalBarValueLabelWidth(values: number[], valueFormatter: (value: number) => string): number {
	const longestLabelLength = values.reduce((current, value) => Math.max(current, valueFormatter(value).length), 0);
	return Math.max(
		VALUE_AXIS_DEFAULT_WIDTH,
		longestLabelLength * VALUE_AXIS_CHARACTER_WIDTH +
			DATA_LABEL_ANCHOR_GAP +
			HORIZONTAL_BAR_VALUE_LABEL_RIGHT_PADDING,
	);
}

interface HorizontalBarGraphicalPoint {
	y?: number;
	height?: number;
	payload?: Record<string, unknown>;
}

interface HorizontalBarLabelsLayerProps {
	formattedGraphicalItems?: Array<{
		item?: { type?: { displayName?: string } };
		props?: { data?: HorizontalBarGraphicalPoint[] };
	}>;
	offset?: {
		left?: number;
		width?: number;
		height?: number;
	};
}

interface HorizontalBarValueLabel {
	key: string;
	text: string;
	x: number;
	y: number;
}

interface HorizontalBarCategoryTickProps {
	x?: number | string;
	y?: number | string;
	fill?: string;
	textAnchor?: React.SVGProps<SVGTextElement>['textAnchor'];
	payload?: { value?: unknown };
	index?: number;
	visibleTicksCount?: number;
	height?: number | string;
}

interface HorizontalBarLabelLayout {
	fontSize: number;
	stride: number;
}

/** Recharts' default tick wraps labels containing spaces onto several lines; categories stay on one line. */
function createHorizontalBarCategoryTick(tickFormatter: (value: string) => string) {
	function HorizontalBarCategoryTick({
		x,
		y,
		fill,
		textAnchor,
		payload,
		index,
		visibleTicksCount,
		height,
	}: HorizontalBarCategoryTickProps) {
		const { fontSize, stride } = resolveHorizontalBarLabelLayout(visibleTicksCount ?? 0, toFiniteNumber(height));
		if ((index ?? 0) % stride !== 0) {
			return <g />;
		}
		return (
			<text
				x={x}
				y={y}
				dy='0.355em'
				fill={fill}
				textAnchor={textAnchor}
				fontSize={fontSize}
				fontFamily={AXIS_TICK.fontFamily}
				className='recharts-text recharts-cartesian-axis-tick-value'
				{...AXIS_TICK_PART}
			>
				{tickFormatter(String(payload?.value ?? ''))}
			</text>
		);
	}
	return HorizontalBarCategoryTick;
}

/**
 * Recharts' own tick skipping measures labels with the page line-height (18px for a 12px font),
 * which drops every other label on rows that still fit. Category and value labels instead shrink
 * to the row pitch, and only below the minimum font are rows skipped, with the same stride for
 * both columns so they stay on the same rows.
 */
function resolveHorizontalBarLabelLayout(rowCount: number, plotHeight: number | null): HorizontalBarLabelLayout {
	if (!plotHeight || rowCount <= 1) {
		return { fontSize: CHART_LABEL_FONT_SIZE, stride: 1 };
	}
	const rowPitch = plotHeight / rowCount;
	const fontSize = Math.min(
		CHART_LABEL_FONT_SIZE,
		Math.max(HORIZONTAL_BAR_LABEL_MIN_FONT_SIZE, Math.floor(rowPitch)),
	);
	return { fontSize, stride: Math.ceil(fontSize / rowPitch) };
}

function createHorizontalBarValueLabelsLayer(
	valueFormatter: (value: number) => string,
	valueLabelWidth: number,
	categoryInterval: number | undefined,
) {
	function HorizontalBarValueLabelsLayer({ formattedGraphicalItems, offset }: HorizontalBarLabelsLayerProps) {
		const bar = formattedGraphicalItems?.find((item) => item.item?.type?.displayName === 'Bar');
		const trackEnd = (toFiniteNumber(offset?.left) ?? 0) + (toFiniteNumber(offset?.width) ?? 0);
		const labelX = trackEnd + valueLabelWidth - HORIZONTAL_BAR_VALUE_LABEL_RIGHT_PADDING;
		const points = bar?.props?.data ?? [];
		const { fontSize, stride } =
			categoryInterval != null
				? { fontSize: CHART_LABEL_FONT_SIZE, stride: categoryInterval + 1 }
				: resolveHorizontalBarLabelLayout(points.length, toFiniteNumber(offset?.height));
		const labels = selectHorizontalBarValueLabels(points, labelX, valueFormatter, stride);
		if (labels.length === 0) {
			return null;
		}
		return (
			<g className='recharts-horizontal-bar-value-labels'>
				{labels.map((label) => (
					<text
						key={label.key}
						x={label.x}
						y={label.y}
						fill={MUTED_FOREGROUND}
						fontSize={fontSize}
						textAnchor='end'
						dominantBaseline='central'
						className='recharts-horizontal-bar-value-label'
					>
						{label.text}
					</text>
				))}
			</g>
		);
	}
	HorizontalBarValueLabelsLayer.displayName = 'HorizontalBarValueLabelsLayer';
	return HorizontalBarValueLabelsLayer;
}

function selectHorizontalBarValueLabels(
	points: HorizontalBarGraphicalPoint[],
	labelX: number,
	valueFormatter: (value: number) => string,
	stride: number,
): HorizontalBarValueLabel[] {
	const labels: HorizontalBarValueLabel[] = [];
	points.forEach((point, index) => {
		const y = toFiniteNumber(point.y);
		const height = toFiniteNumber(point.height);
		if (index % stride !== 0 || y == null || height == null) {
			return;
		}
		const value = toFiniteNumber(point.payload?.[HORIZONTAL_BAR_ORIGINAL_VALUE_KEY]) ?? 0;
		labels.push({ key: `${y}-${value}`, text: valueFormatter(value), x: labelX, y: y + height / 2 });
	});
	return labels;
}

function renderHorizontalBarBackground(backgroundProps: unknown) {
	const rectProps = withoutPartAttributes(backgroundProps as RectangleProps);
	return (
		<Rectangle
			{...rectProps}
			fill={HORIZONTAL_BAR_TRACK_COLOR}
			radius={[HORIZONTAL_BAR_RADIUS, HORIZONTAL_BAR_RADIUS, HORIZONTAL_BAR_RADIUS, HORIZONTAL_BAR_RADIUS]}
		/>
	);
}

function withoutPartAttributes<Props extends object>(props: Props): Props {
	return Object.fromEntries(Object.entries(props).filter(([key]) => !key.startsWith('data-nao-part'))) as Props;
}

function buildBarChart(props: ResolvedProps) {
	const {
		data,
		chartType,
		xAxisKey,
		xAxisType,
		colorFor,
		labelFormatter,
		showGrid,
		children,
		margin,
		xAxisInterval,
		compactXAxis,
		compactXAxisInterval,
		xAxisTickFontSize,
		xAxisMaxLabelChars,
		series,
		xAxisLabel,
		yAxisMin,
		yAxisMax,
		yAxisLabel,
		showDataLabels,
	} = props;
	const isStacked = isStackedChartType(chartType);
	const isPercent = isPercentStackedChartType(chartType);
	const { renderedSeries, stackTotalLayer } = getDataLabelSetup(props, isStacked);
	const dataKeys = renderedSeries.map((s) => s.data_key);
	const axisValues = isStacked ? collectStackedAxisValues(data, dataKeys) : collectAxisValues(data, dataKeys);
	const seriesKeys = renderedSeries.map((s) => s.data_key);
	const separatorColor = props.backgroundColor ?? DEFAULT_BACKGROUND;
	const labelFootroom = shouldReserveStackTotalFootroom(props) ? DATA_LABEL_X_AXIS_FOOTROOM : 0;
	const chartLevelFormat = getChartLevelValueFormat(series);
	const yAxisDomain = isPercent
		? undefined
		: resolveBarYAxisDomain(yAxisMin, yAxisMax, axisValues, showDataLabels === true);
	const valueAxisValues = typeof yAxisDomain?.[1] === 'number' ? [...axisValues, yAxisDomain[1]] : axisValues;
	const valueAxisWidth = computeValueAxisWidth(
		valueAxisValues,
		chartLevelFormat,
		Boolean(yAxisLabel),
		props.numberLocale,
	);
	const dataLabelsLayer =
		showDataLabels && !isStacked
			? renderDataLabelsLayer(series, props.backgroundColor, props.numberLocale)
			: undefined;

	return (
		<BarChart data={data} accessibilityLayer margin={margin} stackOffset={isPercent ? 'expand' : undefined}>
			{showGrid && <CartesianGrid horizontal vertical={false} strokeDasharray='3 3' />}
			{props.hideAxes ? (
				<YAxis
					hide
					domain={isPercent ? undefined : yAxisDomain}
					allowDataOverflow={yAxisMin !== undefined || yAxisMax !== undefined}
				/>
			) : isPercent ? (
				renderValueYAxis(true, formatYAxisTick, yAxisLabel)
			) : (
				<YAxis
					width={valueAxisWidth}
					tick={SELECTABLE_AXIS_TICK}
					tickLine={false}
					axisLine={false}
					minTickGap={12}
					tickFormatter={(value: number) => formatValueYAxisTick(value, chartLevelFormat, props.numberLocale)}
					domain={yAxisDomain}
					allowDataOverflow={yAxisMin !== undefined || yAxisMax !== undefined}
					label={axisLabel(yAxisLabel, 'left')}
				/>
			)}
			{props.hideAxes ? (
				<XAxis dataKey={xAxisKey} type={xAxisType ?? 'category'} hide />
			) : (
				renderCategoryXAxis({
					xAxisKey,
					numberLocale: props.numberLocale,
					xAxisType: xAxisType ?? 'category',
					xAxisInterval,
					labelFormatter,
					compact: compactXAxis,
					compactInterval: compactXAxisInterval,
					tickFontSize: xAxisTickFontSize,
					maxLabelChars: xAxisMaxLabelChars,
					labelFootroom,
					xAxisLabel,
				})
			)}
			{children}
			{renderedSeries.map((s, i) => (
				<Bar
					key={s.data_key}
					dataKey={s.data_key}
					fill={colorFor(s.data_key, i)}
					stackId={isStacked ? 'stack' : undefined}
					radius={isStacked ? undefined : uniformRadius(props.chartStyle.barRadius)}
					shape={
						isStacked
							? renderStackedBarShape(seriesKeys, s.data_key, separatorColor, props.chartStyle.barRadius)
							: undefined
					}
					isAnimationActive={Boolean(props.animate)}
					animationDuration={CHART_ANIMATION_DURATION_MS}
				>
					{renderDataPointCells(data, s, xAxisKey, props.numberLocale)}
				</Bar>
			))}
			{stackTotalLayer && <Customized component={stackTotalLayer} />}
			{dataLabelsLayer && <Customized component={dataLabelsLayer} />}
		</BarChart>
	);
}

/**
 * Whether `currentKey` is the topmost drawn segment of a stacked bar for a given row —
 * i.e. the last series (in stack order) with a non-zero value. Used to round only the
 * visible top of each bar, independent of series order or zero-valued segments.
 */
export function isTopmostStackSegment(row: Record<string, unknown>, seriesKeys: string[], currentKey: string): boolean {
	let topKey: string | null = null;
	for (const key of seriesKeys) {
		const value = row[key];
		if (typeof value === 'number' && value !== 0) {
			topKey = key;
		}
	}
	return topKey === currentKey;
}

/**
 * Keys of the segments drawn at the far left and far right of a horizontal stacked bar.
 * Positive segments stack rightwards from zero and negative ones leftwards, so each side's
 * outer edge is the last segment of that sign; a side with no segments of its sign ends at
 * zero with the first segment of the opposite sign.
 */
export function horizontalStackEdgeKeys(
	row: Record<string, unknown>,
	seriesKeys: string[],
): { leftKey: string | null; rightKey: string | null } {
	const positiveKeys = seriesKeys.filter((key) => typeof row[key] === 'number' && (row[key] as number) > 0);
	const negativeKeys = seriesKeys.filter((key) => typeof row[key] === 'number' && (row[key] as number) < 0);
	const leftKey = negativeKeys.at(-1) ?? positiveKeys[0] ?? null;
	const rightKey = positiveKeys.at(-1) ?? negativeKeys[0] ?? null;
	return { leftKey, rightKey };
}

type RectangleProps = React.ComponentProps<typeof Rectangle>;

function renderHorizontalStackedBarShape(seriesKeys: string[], currentKey: string, separatorColor: string) {
	return function HorizontalStackedBarSegment(shapeProps: unknown) {
		const rectProps = shapeProps as RectangleProps & { payload?: Record<string, unknown> };
		const { leftKey, rightKey } = horizontalStackEdgeKeys(rectProps.payload ?? {}, seriesKeys);
		const roundLeft = leftKey === currentKey;
		const roundRight = rightKey === currentKey;
		return (
			<Rectangle
				{...rectProps}
				radius={[
					roundLeft ? HORIZONTAL_BAR_RADIUS : 0,
					roundRight ? HORIZONTAL_BAR_RADIUS : 0,
					roundRight ? HORIZONTAL_BAR_RADIUS : 0,
					roundLeft ? HORIZONTAL_BAR_RADIUS : 0,
				]}
				stroke={separatorColor}
				strokeWidth={STACK_SEPARATOR_WIDTH}
			/>
		);
	};
}

/**
 * Custom `<Bar>` shape that rounds the top corners of only the topmost non-zero segment of
 * each stacked bar, matching the rounded-top convention of non-stacked bars, and strokes each
 * segment in the background color so adjacent segments read as separated by a thin gap.
 * Recharts applies a single radius per `<Bar>` across all rows, so per-datum rounding needs a shape.
 */
function renderStackedBarShape(seriesKeys: string[], currentKey: string, separatorColor: string, barRadius: number) {
	return function StackedBarSegment(shapeProps: unknown) {
		const rectProps = shapeProps as RectangleProps & { payload?: Record<string, unknown> };
		const rounded = isTopmostStackSegment(rectProps.payload ?? {}, seriesKeys, currentKey);
		return (
			<Rectangle
				{...rectProps}
				radius={rounded ? [barRadius, barRadius, 0, 0] : [0, 0, 0, 0]}
				stroke={separatorColor}
				strokeWidth={STACK_SEPARATOR_WIDTH}
			/>
		);
	};
}

function buildAreaChart(props: ResolvedProps) {
	const {
		data,
		chartType,
		xAxisKey,
		xAxisType,
		series,
		colorFor,
		labelFormatter,
		showGrid,
		children,
		margin,
		xAxisInterval,
		compactXAxis,
		compactXAxisInterval,
		xAxisTickFontSize,
		xAxisMaxLabelChars,
		xAxisLabel,
		yAxisMin,
		yAxisMax,
		yAxisLabel,
		showDataLabels,
	} = props;
	const gradientIdPrefix = props.gradientIdPrefix ?? '';
	const gradientIdFor = (index: number) => `${gradientIdPrefix}grad-${index}`;
	const isStacked = isStackedChartType(chartType);
	const isPercent = isPercentStackedChartType(chartType);
	const isLine = chartType === 'line';
	const hasGradientFill = !isLine && !isStacked;
	const separatorColor = props.backgroundColor ?? DEFAULT_BACKGROUND;
	const zeroBaseline = !isLine;
	const { renderedSeries, stackTotalLayer } = getDataLabelSetup(props, isStacked);
	const dataKeys = renderedSeries.map((s) => s.data_key);
	const axisValues = isStacked ? collectStackedAxisValues(data, dataKeys) : collectAxisValues(data, dataKeys);
	const labelFootroom = shouldReserveStackTotalFootroom(props) ? DATA_LABEL_X_AXIS_FOOTROOM : 0;
	const chartLevelFormat = getChartLevelValueFormat(series);
	const valueAxisWidth = computeValueAxisWidth(axisValues, chartLevelFormat, Boolean(yAxisLabel), props.numberLocale);
	const dataLabelsLayer =
		showDataLabels && !isStacked
			? renderDataLabelsLayer(series, props.backgroundColor, props.numberLocale)
			: undefined;

	return (
		<AreaChart data={data} accessibilityLayer margin={margin} stackOffset={isPercent ? 'expand' : undefined}>
			{hasGradientFill && (
				<defs>
					{renderedSeries.map((s, i) => {
						const color = colorFor(s.data_key, i);
						const gradientId = gradientIdFor(i);
						return (
							<linearGradient key={s.data_key} id={gradientId} x1='0' y1='0' x2='0' y2='1'>
								<stop offset='0%' stopColor={color} stopOpacity={0.25} />
								<stop offset='100%' stopColor={color} stopOpacity={0} />
							</linearGradient>
						);
					})}
				</defs>
			)}
			{showGrid && <CartesianGrid horizontal vertical={false} strokeDasharray='3 3' />}
			{props.hideAxes ? (
				<YAxis
					hide
					domain={isPercent ? undefined : resolveYAxisDomain(yAxisMin, yAxisMax, axisValues, zeroBaseline)}
					allowDataOverflow={yAxisMin !== undefined || yAxisMax !== undefined}
				/>
			) : isPercent ? (
				renderValueYAxis(true, formatYAxisTick, yAxisLabel)
			) : (
				<YAxis
					width={valueAxisWidth}
					tick={SELECTABLE_AXIS_TICK}
					tickLine={false}
					axisLine={false}
					minTickGap={12}
					tickFormatter={(value: number) => formatValueYAxisTick(value, chartLevelFormat, props.numberLocale)}
					domain={resolveYAxisDomain(yAxisMin, yAxisMax, axisValues, zeroBaseline)}
					allowDataOverflow={yAxisMin !== undefined || yAxisMax !== undefined}
					label={axisLabel(yAxisLabel, 'left')}
				/>
			)}
			{props.hideAxes ? (
				<XAxis dataKey={xAxisKey} type={xAxisType} hide />
			) : (
				renderCategoryXAxis({
					xAxisKey,
					numberLocale: props.numberLocale,
					xAxisType,
					xAxisInterval,
					labelFormatter,
					compact: compactXAxis,
					compactInterval: compactXAxisInterval,
					tickFontSize: xAxisTickFontSize,
					maxLabelChars: xAxisMaxLabelChars,
					labelFootroom,
					xAxisLabel,
				})
			)}
			{children}
			{renderedSeries.map((s, i) => (
				<Area
					key={s.data_key}
					dataKey={s.data_key}
					type={isStacked ? 'linear' : 'monotone'}
					stroke={isStacked ? separatorColor : colorFor(s.data_key, i)}
					strokeWidth={isStacked ? STACK_SEPARATOR_WIDTH : undefined}
					fill={isLine ? 'none' : isStacked ? colorFor(s.data_key, i) : `url(#${gradientIdFor(i)})`}
					fillOpacity={isStacked ? 1 : undefined}
					stackId={isStacked ? 'stack' : undefined}
					dot={renderPartDot(data, s, xAxisKey, props.numberLocale)}
					activeDot={renderPartActiveDot(
						s,
						xAxisKey,
						props.numberLocale,
						isStacked ? { fill: colorFor(s.data_key, i), stroke: separatorColor } : undefined,
					)}
					isAnimationActive={Boolean(props.animate)}
					animationDuration={CHART_ANIMATION_DURATION_MS}
				/>
			))}
			{stackTotalLayer && <Customized component={stackTotalLayer} />}
			{dataLabelsLayer && <Customized component={dataLabelsLayer} />}
		</AreaChart>
	);
}

function comboSeriesType(series: displayChart.SeriesConfig, baseType: ChartType): displayChart.SeriesType {
	if (series.series_type) {
		return series.series_type;
	}
	return baseType === 'line' || baseType === 'area' ? baseType : 'bar';
}

function comboAxisSide(series: displayChart.SeriesConfig): displayChart.YAxisSide {
	return series.y_axis === 'right' ? 'right' : 'left';
}

function buildComboChart(props: ResolvedProps) {
	const {
		data,
		chartType,
		xAxisKey,
		xAxisType,
		series,
		colorFor,
		labelFormatter,
		showGrid,
		children,
		margin,
		xAxisInterval,
		compactXAxis,
		compactXAxisInterval,
		xAxisTickFontSize,
		xAxisMaxLabelChars,
		yAxisMin,
		yAxisMax,
		yAxisLabel,
		yAxisRightMin,
		yAxisRightMax,
		yAxisRightLabel,
		showDataLabels,
		idPrefix = '',
	} = props;

	const leftSeries = series.filter((s) => comboAxisSide(s) === 'left');
	const rightSeries = series.filter((s) => comboAxisSide(s) === 'right');
	const leftFormat = getChartLevelValueFormat(leftSeries);
	const rightFormat = getChartLevelValueFormat(rightSeries);
	const leftDomain = resolveComboAxisDomain(data, leftSeries, yAxisMin, yAxisMax);
	const rightDomain = resolveComboAxisDomain(data, rightSeries, yAxisRightMin, yAxisRightMax);
	const leftAxisWidth = computeComboAxisWidth(data, leftSeries, leftFormat, Boolean(yAxisLabel), props.numberLocale);
	const rightAxisWidth = computeComboAxisWidth(
		data,
		rightSeries,
		rightFormat,
		Boolean(yAxisRightLabel),
		props.numberLocale,
	);
	const areaSeries = series.filter((s) => comboSeriesType(s, chartType) === 'area');
	const dataLabelsLayer = showDataLabels
		? renderDataLabelsLayer(series, props.backgroundColor, props.numberLocale)
		: undefined;

	return (
		<ComposedChart data={data} accessibilityLayer margin={margin}>
			{areaSeries.length > 0 && (
				<defs>
					{series.map((s, i) =>
						comboSeriesType(s, chartType) === 'area' ? (
							<linearGradient
								key={s.data_key}
								id={`${idPrefix}grad-combo-${i}`}
								x1='0'
								y1='0'
								x2='0'
								y2='1'
							>
								<stop offset='0%' stopColor={colorFor(s.data_key, i)} stopOpacity={0.25} />
								<stop offset='100%' stopColor={colorFor(s.data_key, i)} stopOpacity={0} />
							</linearGradient>
						) : null,
					)}
				</defs>
			)}
			{showGrid && <CartesianGrid horizontal vertical={false} strokeDasharray='3 3' />}
			{leftSeries.length > 0 &&
				(props.hideAxes ? (
					<YAxis
						yAxisId='left'
						hide
						domain={leftDomain}
						allowDataOverflow={yAxisMin !== undefined || yAxisMax !== undefined}
					/>
				) : (
					<YAxis
						yAxisId='left'
						width={leftAxisWidth}
						tick={SELECTABLE_AXIS_TICK}
						tickLine={false}
						axisLine={false}
						minTickGap={12}
						tickFormatter={(value: number) => formatValueYAxisTick(value, leftFormat, props.numberLocale)}
						domain={leftDomain}
						allowDataOverflow={yAxisMin !== undefined || yAxisMax !== undefined}
						label={axisLabel(yAxisLabel, 'left')}
					/>
				))}
			{rightSeries.length > 0 &&
				(props.hideAxes ? (
					<YAxis
						yAxisId='right'
						orientation='right'
						hide
						domain={rightDomain}
						allowDataOverflow={yAxisRightMin !== undefined || yAxisRightMax !== undefined}
					/>
				) : (
					<YAxis
						yAxisId='right'
						width={rightAxisWidth}
						orientation='right'
						tick={SELECTABLE_AXIS_TICK}
						tickLine={false}
						axisLine={false}
						minTickGap={12}
						tickFormatter={(value: number) => formatValueYAxisTick(value, rightFormat, props.numberLocale)}
						domain={rightDomain}
						allowDataOverflow={yAxisRightMin !== undefined || yAxisRightMax !== undefined}
						label={axisLabel(yAxisRightLabel, 'right')}
					/>
				))}
			{props.hideAxes ? (
				<XAxis dataKey={xAxisKey} type={xAxisType ?? 'category'} hide />
			) : (
				renderCategoryXAxis({
					xAxisKey,
					numberLocale: props.numberLocale,
					xAxisType: xAxisType ?? 'category',
					xAxisInterval,
					labelFormatter,
					compact: compactXAxis,
					compactInterval: compactXAxisInterval,
					tickFontSize: xAxisTickFontSize,
					maxLabelChars: xAxisMaxLabelChars,
				})
			)}
			{children}
			{series.map((s, i) =>
				renderComboSeries(
					data,
					xAxisKey,
					s,
					i,
					chartType,
					colorFor,
					idPrefix,
					props.chartStyle,
					props.numberLocale,
				),
			)}
			{dataLabelsLayer && <Customized component={dataLabelsLayer} />}
		</ComposedChart>
	);
}

function resolveComboAxisDomain(
	data: Record<string, unknown>[],
	axisSeries: displayChart.SeriesConfig[],
	explicitMin: number | undefined,
	explicitMax: number | undefined,
) {
	const values = collectAxisValues(
		data,
		axisSeries.map((s) => s.data_key),
	);
	return resolveYAxisDomain(explicitMin, explicitMax, values, true);
}

function computeComboAxisWidth(
	data: Record<string, unknown>[],
	axisSeries: displayChart.SeriesConfig[],
	valueFormat: displayChart.ValueFormat | undefined,
	hasLabel: boolean,
	locale: string,
) {
	const values = collectAxisValues(
		data,
		axisSeries.map((s) => s.data_key),
	);
	return computeValueAxisWidth(values, valueFormat, hasLabel, locale);
}

function renderComboSeries(
	data: Record<string, unknown>[],
	xAxisKey: string,
	series: displayChart.SeriesConfig,
	index: number,
	baseType: ChartType,
	colorFor: (key: string, index: number) => string,
	idPrefix: string,
	chartStyle: ChartStyle,
	numberLocale: string,
) {
	const color = colorFor(series.data_key, index);
	const yAxisId = comboAxisSide(series);
	const type = comboSeriesType(series, baseType);

	if (type === 'line') {
		return (
			<Line
				key={series.data_key}
				yAxisId={yAxisId}
				dataKey={series.data_key}
				type='monotone'
				stroke={color}
				strokeWidth={2}
				dot={renderPartDot(data, series, xAxisKey, numberLocale)}
				activeDot={renderPartActiveDot(series, xAxisKey, numberLocale)}
				isAnimationActive={false}
			/>
		);
	}
	if (type === 'area') {
		return (
			<Area
				key={series.data_key}
				yAxisId={yAxisId}
				dataKey={series.data_key}
				type='monotone'
				stroke={color}
				fill={`url(#${idPrefix}grad-combo-${index})`}
				dot={renderPartDot(data, series, xAxisKey, numberLocale)}
				activeDot={renderPartActiveDot(series, xAxisKey, numberLocale)}
				isAnimationActive={false}
			/>
		);
	}
	return (
		<Bar
			key={series.data_key}
			yAxisId={yAxisId}
			dataKey={series.data_key}
			fill={color}
			radius={uniformRadius(chartStyle.barRadius)}
			isAnimationActive={false}
		>
			{renderDataPointCells(data, series, xAxisKey, numberLocale)}
		</Bar>
	);
}

function dataPointPart(
	row: Record<string, unknown>,
	series: displayChart.SeriesConfig,
	xAxisKey: string,
	numberLocale: string,
): StoryBlockPart {
	const value = toFiniteNumber(row[series.data_key]);
	return {
		kind: 'data-point',
		category: String(row[xAxisKey] ?? ''),
		series: series.data_key,
		...(value !== null ? { value: formatChartValue(value, series.value_format, { locale: numberLocale }) } : {}),
	};
}

function hasSelectablePoints(data: Record<string, unknown>[]): boolean {
	return data.length <= MAX_SELECTABLE_POINTS;
}

function renderDataPointCells(
	data: Record<string, unknown>[],
	series: displayChart.SeriesConfig,
	xAxisKey: string,
	numberLocale: string,
) {
	if (!hasSelectablePoints(data)) {
		return null;
	}
	return data.map((row, index) => (
		<Cell key={index} {...partAttributes(dataPointPart(row, series, xAxisKey, numberLocale))} />
	));
}

function renderPartDot(
	data: Record<string, unknown>[],
	series: displayChart.SeriesConfig,
	xAxisKey: string,
	numberLocale: string,
) {
	if (!hasSelectablePoints(data)) {
		return false;
	}
	return function PartDot({
		key,
		cx,
		cy,
		payload,
	}: {
		key?: React.Key;
		cx?: number | null;
		cy?: number | null;
		payload: Record<string, unknown>;
	}) {
		const centerX = toFiniteNumber(cx);
		const centerY = toFiniteNumber(cy);
		if (centerX === null || centerY === null) {
			return <g key={key} />;
		}
		return (
			<circle
				key={key}
				cx={centerX}
				cy={centerY}
				r={POINT_HIT_RADIUS}
				fill='transparent'
				stroke='none'
				{...partAttributes(dataPointPart(payload, series, xAxisKey, numberLocale))}
			/>
		);
	};
}

interface ActiveDotProps {
	cx?: number | null;
	cy?: number | null;
	r?: number;
	fill?: string;
	stroke?: string;
	strokeWidth?: number;
	payload: Record<string, unknown>;
}

/** Stacked areas stroke with the background color, which Recharts would otherwise reuse as the dot color. */
function renderPartActiveDot(
	series: displayChart.SeriesConfig,
	xAxisKey: string,
	numberLocale: string,
	colors?: { fill: string; stroke: string },
) {
	return function PartActiveDot(props: unknown) {
		const { cx, cy, r, fill, stroke, strokeWidth, payload } = props as ActiveDotProps;
		const centerX = toFiniteNumber(cx);
		const centerY = toFiniteNumber(cy);
		if (centerX === null || centerY === null) {
			return <g />;
		}
		return (
			<circle
				className='recharts-dot'
				cx={centerX}
				cy={centerY}
				r={r}
				fill={colors?.fill ?? fill}
				stroke={colors?.stroke ?? stroke}
				strokeWidth={strokeWidth}
				{...partAttributes(dataPointPart(payload, series, xAxisKey, numberLocale))}
			/>
		);
	};
}

function uniformRadius(radius: number): [number, number, number, number] {
	return [radius, radius, radius, radius];
}

const AXIS_LABEL_STYLE = {
	textAnchor: 'middle' as const,
	fontSize: CHART_LABEL_FONT_SIZE,
	fontFamily: CHART_FONT_STACK,
	fill: MUTED_FOREGROUND,
};

function axisLabel(label: string | undefined, side: displayChart.YAxisSide) {
	if (!label) {
		return undefined;
	}
	return {
		value: label,
		angle: -90,
		position: side === 'left' ? ('insideLeft' as const) : ('insideRight' as const),
		style: AXIS_LABEL_STYLE,
		...partAttributes({ kind: 'y-axis', label }),
	};
}

function xAxisLabelProps(label: string | undefined) {
	if (!label) {
		return undefined;
	}
	return {
		value: label,
		position: 'insideBottom' as const,
		offset: 0,
		style: AXIS_LABEL_STYLE,
		...partAttributes({ kind: 'x-axis', label }),
	};
}

function buildScatterChart(props: ResolvedProps) {
	const {
		data,
		xAxisKey,
		xAxisType,
		series,
		colorFor,
		showGrid,
		children,
		margin,
		xAxisLabel,
		yAxisMin,
		yAxisMax,
		yAxisLabel,
	} = props;
	const chartLevelFormat = getChartLevelValueFormat(series);
	const axisValues = collectAxisValues(
		data,
		series.map((s) => s.data_key),
	);
	const valueAxisWidth = computeValueAxisWidth(axisValues, chartLevelFormat, Boolean(yAxisLabel), props.numberLocale);

	return (
		<ScatterChart data={data} accessibilityLayer margin={margin}>
			{showGrid && <CartesianGrid strokeDasharray='3 3' />}
			{props.hideAxes ? (
				<>
					<XAxis dataKey={xAxisKey} type={xAxisType ?? 'number'} hide />
					<YAxis
						hide
						domain={resolveYAxisDomain(yAxisMin, yAxisMax, axisValues, false)}
						allowDataOverflow={yAxisMin !== undefined || yAxisMax !== undefined}
					/>
				</>
			) : (
				<>
					<XAxis
						dataKey={xAxisKey}
						type={xAxisType ?? 'number'}
						tick={SELECTABLE_AXIS_TICK}
						tickLine={false}
						axisLine={false}
						minTickGap={12}
						tickFormatter={(value: number | string) => formatNumericXAxisTick(value, props.numberLocale)}
						height={CATEGORY_XAXIS_HEIGHT + (xAxisLabel ? X_AXIS_LABEL_HEIGHT : 0)}
						label={xAxisLabelProps(xAxisLabel)}
					/>
					<YAxis
						width={valueAxisWidth}
						tick={SELECTABLE_AXIS_TICK}
						tickLine={false}
						axisLine={false}
						minTickGap={12}
						tickFormatter={(value: number) =>
							formatValueYAxisTick(value, chartLevelFormat, props.numberLocale)
						}
						domain={resolveYAxisDomain(yAxisMin, yAxisMax, axisValues, false)}
						allowDataOverflow={yAxisMin !== undefined || yAxisMax !== undefined}
						label={axisLabel(yAxisLabel, 'left')}
					/>
				</>
			)}
			{children}
			{series.map((s, i) => (
				<Scatter
					key={s.data_key}
					dataKey={s.data_key}
					fill={colorFor(s.data_key, i)}
					isAnimationActive={Boolean(props.animate)}
					animationDuration={CHART_ANIMATION_DURATION_MS}
				>
					{renderDataPointCells(data, s, xAxisKey, props.numberLocale)}
				</Scatter>
			))}
		</ScatterChart>
	);
}

function buildRadarChart(props: ResolvedProps) {
	const { data, xAxisKey, series, colorFor, children, margin } = props;
	const chartLevelFormat = getChartLevelValueFormat(series);

	return (
		<RadarChart data={data} accessibilityLayer margin={margin}>
			{props.hideAxes ? (
				<>
					<PolarAngleAxis dataKey={xAxisKey} tick={false} axisLine={false} />
					<PolarRadiusAxis tick={false} axisLine={false} />
				</>
			) : (
				<>
					<PolarGrid />
					<PolarAngleAxis dataKey={xAxisKey} tick={SELECTABLE_AXIS_TICK} />
					<PolarRadiusAxis
						tick={SELECTABLE_AXIS_TICK}
						tickFormatter={(value: number) =>
							formatValueYAxisTick(value, chartLevelFormat, props.numberLocale)
						}
					/>
				</>
			)}
			{children}
			{series.map((s, i) => (
				<Radar
					key={s.data_key}
					dataKey={s.data_key}
					stroke={colorFor(s.data_key, i)}
					fill={colorFor(s.data_key, i)}
					fillOpacity={0.3}
					isAnimationActive={Boolean(props.animate)}
					animationDuration={CHART_ANIMATION_DURATION_MS}
				/>
			))}
		</RadarChart>
	);
}

function buildPieChart(props: ResolvedProps) {
	const { data, chartType, xAxisKey, series, colorFor, children, margin, backgroundColor, showDataLabels } = props;
	const dataKey = series[0].data_key;
	const dataLabelsLayer = showDataLabels
		? renderPieDataLabelsLayer(series[0].value_format, backgroundColor, props.numberLocale)
		: undefined;

	// Callers are expected to bucket the data (see `bucketPieData`) so the legend
	// and slices share one set; the builder does not re-bucket here.
	const uniqueValues = [...new Set(data.map((d) => String(d[xAxisKey])))];
	const colorMap = new Map(uniqueValues.map((v, i) => [v, colorFor(v, i)]));

	const dataWithColors = data.map((item) => ({
		...item,
		fill: colorMap.get(String(item[xAxisKey])) ?? DEFAULT_COLORS[0],
	}));

	return (
		<PieChart accessibilityLayer margin={margin}>
			<Pie
				data={dataWithColors}
				dataKey={dataKey}
				nameKey={xAxisKey}
				innerRadius={chartType === 'donut' ? DONUT_INNER_RADIUS : 0}
				outerRadius={showDataLabels ? PIE_LABELLED_OUTER_RADIUS : undefined}
				label={false}
				labelLine={false}
				stroke={backgroundColor}
				strokeWidth={1}
				isAnimationActive={Boolean(props.animate)}
				animationDuration={CHART_ANIMATION_DURATION_MS}
			>
				{renderDataPointCells(data, series[0], xAxisKey, props.numberLocale)}
			</Pie>
			{dataLabelsLayer && <Customized component={dataLabelsLayer} />}
			{children}
		</PieChart>
	);
}

const OTHER_CATEGORY = 'Other';

/**
 * Buckets pie/donut rows so at most `maxSlices` categories are shown: keeps the
 * largest slices by value and sums the remainder into a single "Other" slice.
 * Returns the rows unchanged when they already fit. If a real "Other" category
 * is kept, the aggregate is merged into it so there is never a duplicate slice.
 */
export function bucketPieData(
	rows: Record<string, unknown>[],
	categoryKey: string,
	valueKey: string,
	maxSlices = MAX_PIE_SLICES,
): Record<string, unknown>[] {
	if (rows.length <= maxSlices) {
		return rows;
	}

	const sorted = [...rows].sort((a, b) => toNumericValue(b[valueKey]) - toNumericValue(a[valueKey]));
	const top = sorted.slice(0, maxSlices);
	const rest = sorted.slice(maxSlices);
	const otherValue = rest.reduce((sum, row) => sum + toNumericValue(row[valueKey]), 0);

	const existingOtherIndex = top.findIndex((row) => String(row[categoryKey]) === OTHER_CATEGORY);
	if (existingOtherIndex !== -1) {
		const merged = [...top];
		const existing = merged[existingOtherIndex];
		merged[existingOtherIndex] = { ...existing, [valueKey]: toNumericValue(existing[valueKey]) + otherValue };
		return merged;
	}

	return [...top, { [categoryKey]: OTHER_CATEGORY, [valueKey]: otherValue }];
}

function toNumericValue(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Sorts rows chronologically (ascending) by a date key so charts render left-to-right. */
export function sortByDateKey<T extends Record<string, unknown>>(rows: T[], xAxisKey: string): T[] {
	return [...rows].sort((a, b) => {
		const timeA = toDateTime(a[xAxisKey]);
		const timeB = toDateTime(b[xAxisKey]);
		if (timeA == null || timeB == null) {
			if (timeA == null && timeB == null) {
				return 0;
			}
			return timeA != null ? -1 : 1;
		}
		return timeA - timeB;
	});
}

function toDateTime(value: unknown): number | null {
	if (value == null) {
		return null;
	}
	const time = new Date(value as string | number | Date).getTime();
	return Number.isNaN(time) ? null : time;
}

function renderChartTitle(title: string) {
	return (
		<Customized
			key='chart-title'
			component={({ width = 0 }: { width?: number }) => (
				<text
					className='nao-chart-title'
					x={width / 2}
					y={16}
					textAnchor='middle'
					dominantBaseline='middle'
					fontSize={14}
					fontWeight='600'
					fontFamily={CHART_FONT_STACK}
					fill='var(--foreground, #111827)'
					{...partAttributes({ kind: 'title', label: title })}
				>
					{title}
				</text>
			)}
		/>
	);
}
