import { escapeSingleQuotedStoryAttr, type StoryChartBlockInput } from './chart-block';
import { type ColumnConditionalFormats, sanitizeConditionalFormats } from './conditional-formatting';
import {
	STORY_FILTER_ID_REGEX,
	STORY_FILTER_TYPES,
	STORY_FILTER_VALUE_TYPES,
	type StoryFilterType,
	type StoryFilterValueType,
	TYPED_VALUE_FILTER_TYPES,
} from './sql-template';
import {
	type ResolvedStoryParameters,
	substituteStoryParameters,
	substituteStoryParametersInAttributes,
} from './story-parameter-template';
import { clampChartHeight, type SeriesConfig } from './tools/display-chart';
import type * as displayMap from './tools/display-map';
import type { ColorScale, MapType, RegionBoundaries } from './tools/display-map';
import { ColorScaleEnum, MapTypeEnum } from './tools/display-map';

export type ParsedChartSeries = SeriesConfig;

const GRID_SPAN_DIV_PATTERN =
	'<div\\b[^>]*style\\s*=\\s*"[^"]*grid-column\\s*:\\s*span\\s+(\\d+)[^"]*"[^>]*>([\\s\\S]*?)<\\/div>';

export interface ParsedChartBlock {
	queryId: string;
	chartType: string;
	xAxisKey: string;
	xAxisType: string | null;
	xAxisLabel?: string;
	series: ParsedChartSeries[];
	yAxisMin?: number;
	yAxisMax?: number;
	yAxisLabel?: string;
	yAxisRightMin?: number;
	yAxisRightMax?: number;
	yAxisRightLabel?: string;
	title: string;
	showDataLabels?: boolean;
	showLegend?: boolean;
	comparisonMode?: 'percentage' | 'variation' | 'absolute' | 'none';
	hideTotal?: boolean;
	breakdownKey?: string;
	breakdownLimit?: number;
	height?: number;
	/** The original `<chart ... />` tag this block was parsed from, when available. */
	rawTag?: string;
}

export interface ParsedTableBlock {
	queryId: string;
	title: string;
	/** Result columns to show, in order. */
	columns?: string[];
	/** Display labels keyed by result column name. */
	columnLabels?: Record<string, string>;
	/** Number of first rows to show. */
	limit?: number;
	conditionalFormats?: ColumnConditionalFormats;
	/** The original `<table ... />` tag this block was parsed from, when available. */
	rawTag?: string;
}

export interface ParsedMapBlock {
	queryId: string;
	mapType: MapType;
	latitudeKey?: string;
	longitudeKey?: string;
	originLatitudeKey?: string;
	originLongitudeKey?: string;
	destinationLatitudeKey?: string;
	destinationLongitudeKey?: string;
	widthKey?: string;
	curved?: boolean;
	arrows?: boolean;
	labelKey?: string;
	tooltipKeys?: string[];
	color?: string;
	radius?: number;
	sizeKey?: string;
	valueKey?: string;
	colorScale?: ColorScale;
	regionKey?: string;
	regionBoundaries?: RegionBoundaries;
	boundariesUrl?: string;
	boundariesJoinProperty?: string;
	geometryKey?: string;
	title: string;
	/** Coordinate columns a point or lines map cannot render without; the block shows a placeholder naming them. */
	missingAttributes?: string[];
	/** The original `<map ... />` tag this block was parsed from, when available. */
	rawTag?: string;
}

export interface ParsedFilterBlock {
	id: string;
	column?: string;
	label: string;
	filterType: StoryFilterType;
	table?: string;
	/** Database to use when loading options via SELECT DISTINCT on `table.column`. */
	databaseId?: string;
	/** Hardcoded dropdown values; when set, options are not loaded from `table.column`. */
	options?: string[];
	/** How a `text` filter value is rendered: quoted string (default) or validated unquoted number. */
	valueType?: StoryFilterValueType;
	/** Parent filter id whose selection narrows this filter's options (category > sub-category). */
	dependsOn?: string;
	/** Lets select/multi_select users submit a typed value that is not in the option list. */
	allowCustom?: boolean;
	/** Semantic layer dimension (e.g. `customer__region`) the filter applies to on semantic-layer charts. */
	dimension?: string;
	/** Metric used to list the values of `dimension`; defaults to a metric of the story's semantic queries. */
	metric?: string;
	/** The original `<filter ... />` tag this block was parsed from, when available. */
	rawTag?: string;
	optionsQueryId?: string;
}

export const STORY_PARAMETER_TYPES = ['metric', 'value'] as const;

export type StoryParameterType = (typeof STORY_PARAMETER_TYPES)[number];

export interface StoryParameterOption {
	value: string;
	label: string;
}

export interface ParsedParameterBlock {
	id: string;
	label: string;
	parameterType: StoryParameterType;
	options: StoryParameterOption[];
	defaultValue: string;
	rawTag?: string;
}

export type Segment =
	| { type: 'markdown'; content: string }
	| { type: 'chart'; chart: ParsedChartBlock }
	| { type: 'table'; table: ParsedTableBlock }
	| { type: 'map'; map: ParsedMapBlock }
	| { type: 'filter'; filter: ParsedFilterBlock }
	| { type: 'grid'; cols: number; widths: number[] | null; children: Segment[] };

export const TAG_ATTRS = String.raw`(?:[^>"']|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')*?`;

/** A table tag alone on a line, possibly as a list item, as chat answers write it; four spaces of indent make it code. */
export const TABLE_TAG_LINE_PATTERN = new RegExp(
	String.raw`^ {0,3}(?:[-*+]\s+)?<table\s+(${TAG_ATTRS})\/?>(?:\s*<\/table>)?\s*$`,
);

export function chartTagRegex(flags = ''): RegExp {
	return new RegExp(String.raw`<chart\s+(${TAG_ATTRS})\/?>`, flags);
}

export function tableTagRegex(flags = ''): RegExp {
	return new RegExp(String.raw`<table\s+(${TAG_ATTRS})\/?>`, flags);
}

export function mapTagRegex(flags = ''): RegExp {
	return new RegExp(String.raw`<map\s+(${TAG_ATTRS})\/?>`, flags);
}

export function storyBlockRegex(): RegExp {
	return new RegExp(
		String.raw`<grid(?:\s+(${TAG_ATTRS}))?>([\s\S]*?)<\/grid>|<chart\s+(${TAG_ATTRS})\/?>|<table\s+(${TAG_ATTRS})\/?>|<filter\s+(${TAG_ATTRS})\/?>|<map\s+(${TAG_ATTRS})\/?>|<parameter\s+(${TAG_ATTRS})\/?>`,
		'g',
	);
}

export function parameterTagRegex(flags = ''): RegExp {
	return new RegExp(String.raw`<parameter\s+(${TAG_ATTRS})\/?>`, flags);
}

function unescapeAttributeValue(value: string): string {
	return value.replace(/\\(["'\\])/g, '$1');
}

export function parseChartAttributes(attrString: string): Record<string, string> {
	const attrs: Record<string, string> = {};
	const attrRegex = /(\w+)=(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/g;
	let match;
	while ((match = attrRegex.exec(attrString)) !== null) {
		attrs[match[1]] = unescapeAttributeValue(match[2] ?? match[3] ?? '');
	}
	return attrs;
}

export function parseChartBlock(attrString: string): ParsedChartBlock | null {
	const attrs = parseChartAttributes(attrString);
	const requiresXAxisKey = attrs.chart_type !== 'kpi_card';
	if (!attrs.query_id || !attrs.chart_type || (requiresXAxisKey && !attrs.x_axis_key)) {
		return null;
	}

	const series: ParsedChartBlock['series'] = [];
	if (attrs.series) {
		const parsed = tryParseSeriesJson(attrs.series) ?? extractSeriesFromRawAttrs(attrString);
		if (parsed) {
			series.push(...parsed);
		}
	} else if (attrs.data_key) {
		series.push({
			data_key: attrs.data_key,
			color: attrs.color || 'var(--chart-1)',
			label: attrs.label,
		});
	}

	const yAxisMin = parseOptionalNumberAttr(attrs.y_axis_min);
	const yAxisMax = parseOptionalNumberAttr(attrs.y_axis_max);
	const yAxisRightMin = parseOptionalNumberAttr(attrs.y_axis_right_min);
	const yAxisRightMax = parseOptionalNumberAttr(attrs.y_axis_right_max);
	const requestedHeight = parseOptionalNumberAttr(attrs.height);

	return {
		queryId: attrs.query_id,
		chartType: attrs.chart_type,
		xAxisKey: attrs.x_axis_key ?? '',
		xAxisType: attrs.x_axis_type || null,
		xAxisLabel: attrs.x_axis_label || undefined,
		series,
		yAxisMin,
		yAxisMax,
		yAxisLabel: attrs.y_axis_label || undefined,
		yAxisRightMin,
		yAxisRightMax,
		yAxisRightLabel: attrs.y_axis_right_label || undefined,
		title: attrs.title || '',
		showDataLabels: attrs.show_data_labels === 'true',
		showLegend: parseOptionalBooleanAttr(attrs.show_legend),
		comparisonMode: (attrs.comparison_mode as ParsedChartBlock['comparisonMode']) || undefined,
		hideTotal: attrs.hide_total === 'true',
		breakdownKey: attrs.breakdown_key || undefined,
		breakdownLimit: parseOptionalNumberAttr(attrs.breakdown_limit),
		height: requestedHeight === undefined ? undefined : clampChartHeight(requestedHeight),
	};
}

export function parseTableBlock(attrString: string): ParsedTableBlock | null {
	const attrs = parseChartAttributes(attrString);
	if (!attrs.query_id) {
		return null;
	}

	return {
		queryId: attrs.query_id,
		title: attrs.title || '',
		columns: parseStringArrayAttribute(attrs.columns_json) ?? parseStringListAttribute(attrs.columns),
		columnLabels: parseStringRecordAttribute(attrs.column_labels),
		limit: parsePositiveIntegerAttribute(attrs.limit),
		conditionalFormats: parseConditionalFormats(attrs.formatting),
	};
}

function parseStringListAttribute(value: string | undefined): string[] | undefined {
	const items = (value ?? '')
		.split(',')
		.map((item) => item.trim())
		.filter(Boolean);
	return items.length > 0 ? items : undefined;
}

function parseStringRecordAttribute(value: string | undefined): Record<string, string> | undefined {
	if (!value) {
		return undefined;
	}
	try {
		const parsed: unknown = JSON.parse(value);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return undefined;
		}
		const entries = Object.entries(parsed).filter(
			(entry): entry is [string, string] =>
				entry[0].length > 0 && typeof entry[1] === 'string' && entry[1].length > 0,
		);
		return entries.length > 0 ? Object.fromEntries(entries) : undefined;
	} catch {
		return undefined;
	}
}

function parsePositiveIntegerAttribute(value: string | undefined): number | undefined {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Replaces each table tag written on a line of its own, outside code fences, for outputs that cannot draw it
 * (copied text, other chat apps). Returns the text unchanged when it holds none.
 */
export function replaceTableTagLines(text: string, render: (table: ParsedTableBlock) => string): string {
	let openFence: string | null = null;
	return text
		.split('\n')
		.map((line) => {
			const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
			if (fence && !openFence) {
				openFence = fence;
			} else if (fence && openFence && fence[0] === openFence[0] && fence.length >= openFence.length) {
				openFence = null;
				return line;
			}
			const match = openFence ? null : TABLE_TAG_LINE_PATTERN.exec(line);
			const table = match ? parseTableBlock(match[1]) : null;
			return table ? render(table) : line;
		})
		.join('\n');
}

export function parseMapBlock(attrString: string): ParsedMapBlock | null {
	const attrs = parseChartAttributes(attrString);
	if (!attrs.query_id) {
		return null;
	}
	const mapType = MapTypeEnum.catch('points').parse(attrs.map_type);
	const missingAttributes = getMissingCoordinateAttributes(mapType, attrs);

	return {
		queryId: attrs.query_id,
		mapType,
		latitudeKey: attrs.latitude_key || undefined,
		longitudeKey: attrs.longitude_key || undefined,
		originLatitudeKey: attrs.origin_latitude_key || undefined,
		originLongitudeKey: attrs.origin_longitude_key || undefined,
		destinationLatitudeKey: attrs.destination_latitude_key || undefined,
		destinationLongitudeKey: attrs.destination_longitude_key || undefined,
		widthKey: attrs.width_key || undefined,
		curved: parseOptionalBooleanAttr(attrs.curved),
		arrows: parseOptionalBooleanAttr(attrs.arrows),
		labelKey: attrs.label_key || undefined,
		tooltipKeys: parseStringArrayAttribute(attrs.tooltip_keys),
		color: attrs.color || undefined,
		radius: parseOptionalNumberAttr(attrs.radius),
		sizeKey: attrs.size_key || undefined,
		valueKey: attrs.value_key || undefined,
		colorScale: ColorScaleEnum.safeParse(attrs.color_scale).data,
		regionKey: attrs.region_key || undefined,
		regionBoundaries: attrs.region_boundaries || undefined,
		boundariesUrl: attrs.boundaries_url || undefined,
		boundariesJoinProperty: attrs.boundaries_join_property || undefined,
		geometryKey: attrs.geometry_key || undefined,
		title: attrs.title || '',
		...(missingAttributes.length > 0 && { missingAttributes }),
	};
}

function getMissingCoordinateAttributes(mapType: MapType, attrs: Record<string, string>): string[] {
	if (mapType === 'choropleth') {
		return [];
	}
	if (mapType === 'lines') {
		return attrs.geometry_key ? [] : LINE_SEGMENT_ATTRIBUTES.filter((key) => !attrs[key]);
	}
	return ['latitude_key', 'longitude_key'].filter((key) => !attrs[key]);
}

const LINE_SEGMENT_ATTRIBUTES = [
	'origin_latitude_key',
	'origin_longitude_key',
	'destination_latitude_key',
	'destination_longitude_key',
];

/** Maps a parsed story `<map>` block to the `displayMap` tool input consumed by the live and static renderers. */
export function mapBlockToInput(map: ParsedMapBlock): displayMap.Input {
	return {
		query_id: map.queryId,
		map_type: (map.mapType || 'points') as displayMap.Input['map_type'],
		latitude_key: map.latitudeKey,
		longitude_key: map.longitudeKey,
		origin_latitude_key: map.originLatitudeKey,
		origin_longitude_key: map.originLongitudeKey,
		destination_latitude_key: map.destinationLatitudeKey,
		destination_longitude_key: map.destinationLongitudeKey,
		width_key: map.widthKey,
		curved: map.curved,
		arrows: map.arrows,
		label_key: map.labelKey,
		tooltip_keys: map.tooltipKeys,
		color: map.color,
		radius: map.radius,
		size_key: map.sizeKey,
		value_key: map.valueKey,
		color_scale: map.colorScale,
		region_key: map.regionKey,
		region_boundaries: map.regionBoundaries,
		boundaries_url: map.boundariesUrl,
		boundaries_join_property: map.boundariesJoinProperty,
		geometry_key: map.geometryKey,
		title: map.title,
	};
}

/** Maps a parsed story `<chart>` block back to the input `buildStoryChartBlock` writes the tag from. */
export function chartBlockToInput(chart: ParsedChartBlock): StoryChartBlockInput {
	return {
		query_id: chart.queryId,
		chart_type: chart.chartType as StoryChartBlockInput['chart_type'],
		x_axis_key: chart.xAxisKey || undefined,
		x_axis_type: (chart.xAxisType || null) as StoryChartBlockInput['x_axis_type'],
		x_axis_label: chart.xAxisLabel,
		series: chart.series,
		y_axis_min: chart.yAxisMin,
		y_axis_max: chart.yAxisMax,
		y_axis_label: chart.yAxisLabel,
		y_axis_right_min: chart.yAxisRightMin,
		y_axis_right_max: chart.yAxisRightMax,
		y_axis_right_label: chart.yAxisRightLabel,
		title: chart.title,
		show_data_labels: chart.showDataLabels,
		show_legend: chart.showLegend,
		comparison_mode: chart.comparisonMode,
		hide_total: chart.hideTotal,
		breakdown_key: chart.breakdownKey,
		breakdown_limit: chart.breakdownLimit,
		height: chart.height,
	};
}

export function incompleteMapMessage(map: ParsedMapBlock): string {
	return `Map cannot be displayed: the <map> tag is missing ${map.missingAttributes?.join(', ')} (query: ${map.queryId})`;
}

export function parseFilterBlock(attrString: string): ParsedFilterBlock | null {
	const attrs = parseChartAttributes(attrString);
	if (
		!attrs.id ||
		!STORY_FILTER_ID_REGEX.test(attrs.id) ||
		!STORY_FILTER_TYPES.includes(attrs.type as StoryFilterType)
	) {
		return null;
	}

	const filterType = attrs.type as StoryFilterType;
	const options = parseStringArrayAttribute(attrs.options);
	const needsOptionsSource = filterType === 'select' || filterType === 'multi_select';
	const hasHardcodedOptions = Boolean(options?.length);
	const hasTableSource = Boolean(attrs.table && attrs.column);
	const hasOptionsQuerySource = Boolean(attrs.options_query_id);
	if (needsOptionsSource && !hasHardcodedOptions && !hasTableSource && !hasOptionsQuerySource && !attrs.dimension) {
		return null;
	}
	const optionsQueryId = attrs.options_query_id;

	return {
		id: attrs.id,
		...(attrs.column && { column: attrs.column }),
		label: attrs.label || attrs.column || attrs.id,
		filterType,
		...(attrs.table && { table: attrs.table }),
		...(attrs.database_id && { databaseId: attrs.database_id }),
		...(hasHardcodedOptions && { options }),
		...(optionsQueryId && { optionsQueryId }),
		...(TYPED_VALUE_FILTER_TYPES.includes(filterType) &&
			isFilterValueType(attrs.value_type) && { valueType: attrs.value_type }),
		...(needsOptionsSource && attrs.depends_on && { dependsOn: attrs.depends_on }),
		...(needsOptionsSource && attrs.allow_custom === 'true' && { allowCustom: true }),
		...(attrs.dimension && { dimension: attrs.dimension }),
		...(attrs.metric && { metric: attrs.metric }),
	};
}

export function parseParameterBlock(attrString: string): ParsedParameterBlock | null {
	const attrs = parseChartAttributes(attrString);
	const options = parseParameterOptions(attrs.options);
	if (!attrs.id || !STORY_FILTER_ID_REGEX.test(attrs.id) || !options?.length) {
		return null;
	}

	const defaultOption = options.find((option) => option.value === attrs.default) ?? options[0];
	return {
		id: attrs.id,
		label: attrs.label || attrs.id,
		parameterType: attrs.type === 'metric' ? 'metric' : 'value',
		options,
		defaultValue: defaultOption.value,
	};
}

/** Accepts `["a","b"]` or `[{"value":"a","label":"A"}]`. */
export function parseParameterOptions(value: string | undefined): StoryParameterOption[] | undefined {
	if (!value) {
		return undefined;
	}
	try {
		const parsed: unknown = JSON.parse(value);
		if (!Array.isArray(parsed)) {
			return undefined;
		}
		const options = parsed.map(toParameterOption);
		return options.every((option) => option !== null) ? options : undefined;
	} catch {
		return undefined;
	}
}

export function getStoryParametersFromCode(code: string): ParsedParameterBlock[] {
	const parameters: ParsedParameterBlock[] = [];
	for (const match of code.matchAll(parameterTagRegex('g'))) {
		const parameter = parseParameterBlock(match[1]);
		if (parameter) {
			parameters.push({ ...parameter, rawTag: match[0] });
		}
	}
	return parameters;
}

/** Each parameter's selected option, falling back to its default when the selection is not a known option. */
export function resolveStoryParameters(
	parameters: ParsedParameterBlock[],
	selections: Record<string, unknown> = {},
): ResolvedStoryParameters {
	return Object.fromEntries(
		parameters.map((parameter) => {
			const selected = selections[parameter.id];
			const option =
				parameter.options.find((candidate) => candidate.value === selected) ??
				parameter.options.find((candidate) => candidate.value === parameter.defaultValue) ??
				parameter.options[0];
			return [parameter.id, { value: option.value, label: option.label }];
		}),
	);
}

function toParameterOption(item: unknown): StoryParameterOption | null {
	if (typeof item === 'string') {
		return { value: item, label: item };
	}
	if (item && typeof item === 'object') {
		const { value, label } = item as Record<string, unknown>;
		if (typeof value === 'string') {
			return { value, label: typeof label === 'string' ? label : value };
		}
	}
	return null;
}

export function isFilterValueType(value: string | undefined): value is StoryFilterValueType {
	return STORY_FILTER_VALUE_TYPES.includes(value as StoryFilterValueType);
}

export function parseStringArrayAttribute(value: string | undefined): string[] | undefined {
	if (!value) {
		return undefined;
	}
	try {
		const parsed = JSON.parse(value);
		return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string') ? parsed : undefined;
	} catch {
		return undefined;
	}
}

export function getStoryFiltersFromCode(code: string): ParsedFilterBlock[] {
	const filters: ParsedFilterBlock[] = [];
	const filterRegex = new RegExp(String.raw`<filter\s+(${TAG_ATTRS})\/?>`, 'g');
	let match: RegExpExecArray | null;

	while ((match = filterRegex.exec(code)) !== null) {
		const filter = parseFilterBlock(match[1]);
		if (filter) {
			filters.push({ ...filter, rawTag: match[0] });
		}
	}

	return filters;
}

function parseConditionalFormats(value: string | undefined): ColumnConditionalFormats | undefined {
	if (!value) {
		return undefined;
	}
	try {
		return sanitizeConditionalFormats(JSON.parse(value));
	} catch {
		return undefined;
	}
}

/**
 * Injects `formatting='…'` into every `<table query_id="…" />` block that lacks
 * an explicit `formatting` attribute, using `formatsByQueryId`. Tables that
 * already declare formatting are left untouched, so agent-authored formatting
 * always wins over the carried-over defaults.
 */
export function injectTableFormatting(
	code: string,
	formatsByQueryId: Record<string, ColumnConditionalFormats>,
): string {
	if (Object.keys(formatsByQueryId).length === 0) {
		return code;
	}

	const tableRegex = new RegExp(`<table\\s+${TAG_ATTRS}\\/?>`, 'g');
	return code.replace(tableRegex, (fullTag) => {
		const attrString = fullTag.replace(/^<table\s+/, '').replace(/\/?>$/, '');
		const attrs = parseChartAttributes(attrString);
		if (!attrs.query_id || attrs.formatting) {
			return fullTag;
		}

		const conditionalFormats = formatsByQueryId[attrs.query_id];
		if (!conditionalFormats || Object.keys(conditionalFormats).length === 0) {
			return fullTag;
		}

		const formattingAttr = `formatting='${escapeSingleQuotedStoryAttr(JSON.stringify(conditionalFormats))}'`;
		return fullTag.replace(/\s*\/?>$/, ` ${formattingAttr} />`);
	});
}

export const GRID_CLASSES: Record<number, string> = {
	1: 'grid-cols-1',
	2: 'grid-cols-1 @lg:grid-cols-2',
	3: 'grid-cols-1 @lg:grid-cols-2 @xl:grid-cols-3',
	4: 'grid-cols-1 @lg:grid-cols-2 @xl:grid-cols-3 @2xl:grid-cols-4',
};

export function getGridClass(cols: number): string {
	return GRID_CLASSES[Math.min(cols, 4)] ?? GRID_CLASSES[2];
}

export function resolveGridWidths(widthsAttr: string | undefined, childCount: number): number[] | null {
	if (widthsAttr === undefined) {
		return null;
	}

	const widths = widthsAttr.split(',').map((value) => Number(value.trim()));
	const isValid = widths.length === childCount && widths.every((width) => Number.isInteger(width) && width > 0);
	return isValid ? widths : null;
}

export function getGridTemplateColumns(widths: number[]): string {
	return widths.map((width) => `${width}fr`).join(' ');
}

export function previewGridColumns(widths: number[], boundaryIndex: number, targetFraction: number): number[] {
	if (widths.length < 2 || boundaryIndex < 0 || boundaryIndex >= widths.length - 1) {
		return widths;
	}

	const total = widths.reduce((sum, width) => sum + width, 0);
	const fractions = widths.map((width) => width / total);
	const previousBoundary = fractions.slice(0, boundaryIndex).reduce((sum, width) => sum + width, 0);
	const nextBoundary = fractions.slice(0, boundaryIndex + 2).reduce((sum, width) => sum + width, 0);
	const minimumFraction = 0.05;
	const clampedTarget = Math.min(
		Math.max(targetFraction, previousBoundary + minimumFraction),
		nextBoundary - minimumFraction,
	);

	fractions[boundaryIndex] = clampedTarget - previousBoundary;
	fractions[boundaryIndex + 1] = nextBoundary - clampedTarget;
	return fractions;
}

export function resizeGridColumns(widths: number[], boundaryIndex: number, targetFraction: number): number[] {
	if (widths.length < 2 || boundaryIndex < 0 || boundaryIndex >= widths.length - 1) {
		return widths;
	}

	const total = widths.reduce((sum, width) => sum + width, 0);
	const cumulativeWidths: number[] = [];
	let runningTotal = 0;
	for (const width of widths) {
		runningTotal += width;
		cumulativeWidths.push(Math.round((runningTotal / total) * 12));
	}
	for (let index = 0; index < cumulativeWidths.length - 1; index++) {
		const minimum = (cumulativeWidths[index - 1] ?? 0) + 1;
		const maximum = 12 - (cumulativeWidths.length - index - 1);
		cumulativeWidths[index] = Math.min(Math.max(cumulativeWidths[index], minimum), maximum);
	}
	cumulativeWidths[cumulativeWidths.length - 1] = 12;

	const previousBoundary = boundaryIndex === 0 ? 0 : cumulativeWidths[boundaryIndex - 1];
	const nextBoundary = cumulativeWidths[boundaryIndex + 1];
	const target = targetFraction * 12;
	const niceBoundaries = [2, 3, 4, 6, 8, 9, 10].filter(
		(boundary) => boundary > previousBoundary && boundary < nextBoundary,
	);
	const candidate =
		niceBoundaries.reduce<number | null>((closest, boundary) => {
			if (closest === null || Math.abs(boundary - target) < Math.abs(closest - target)) {
				return boundary;
			}
			return closest;
		}, null) ?? Math.min(Math.max(Math.round(target), previousBoundary + 1), nextBoundary - 1);

	cumulativeWidths[boundaryIndex] = candidate;
	const resizedWidths = cumulativeWidths.map((boundary, index) => boundary - (cumulativeWidths[index - 1] ?? 0));
	const divisor = resizedWidths.reduce(greatestCommonDivisor);
	return resizedWidths.map((width) => width / divisor);
}

export function setGridColumnsMarkup(rawGridContent: string, widths: number[]): string {
	const gridMatch = rawGridContent.match(/^<grid\b([^>]*)>([\s\S]*)<\/grid>\s*$/);
	if (!gridMatch) {
		return rawGridContent;
	}

	const cleanedInner = gridMatch[2].replace(new RegExp(GRID_SPAN_DIV_PATTERN, 'gi'), '$2').trim();
	const remainingAttributes = gridMatch[1].replace(/\s+(?:widths|cols)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '').trim();
	const extraAttributes = remainingAttributes ? ` ${remainingAttributes}` : '';

	return `<grid widths="${widths.join(',')}"${extraAttributes}>\n${cleanedInner}\n</grid>`;
}

export function splitGridColumnsRaw(rawGridContent: string): { columns: string[]; widths: number[] } {
	const gridMatch = rawGridContent.match(/^<grid\b([^>]*)>([\s\S]*)<\/grid>\s*$/);
	if (!gridMatch) {
		return { columns: [], widths: [] };
	}

	const columns: string[] = [];
	const spans: number[] = [];
	const spanDivRegex = new RegExp(GRID_SPAN_DIV_PATTERN, 'gi');
	let match;
	let lastIndex = 0;

	const addColumns = (content: string, span: number, combineBlocks = false) => {
		const blocks = splitRawStoryBlocks(content);
		if (blocks.length === 0) {
			return;
		}
		if (combineBlocks && blocks.length > 1) {
			columns.push(content.trim());
			spans.push(span);
			return;
		}
		columns.push(...blocks);
		spans.push(...blocks.map(() => span));
	};

	while ((match = spanDivRegex.exec(gridMatch[2])) !== null) {
		addColumns(gridMatch[2].slice(lastIndex, match.index), 1);
		addColumns(match[2], Number(match[1]), true);
		lastIndex = match.index + match[0].length;
	}
	addColumns(gridMatch[2].slice(lastIndex), 1);

	const attrs = parseChartAttributes(gridMatch[1]);
	const resolvedWidths = resolveGridWidths(attrs.widths, columns.length);
	const widths = resolvedWidths ?? (spans.some((span) => span > 1) ? spans : columns.map(() => 1));
	return { columns, widths };
}

export function buildGridMarkup(columns: string[], widths: number[]): string {
	return `<grid widths="${widths.join(',')}">\n${columns.join('\n\n')}\n</grid>`;
}

export function groupBlocksIntoGrid(leftMarkup: string, rightMarkup: string): string {
	return buildGridMarkup([leftMarkup.trim(), rightMarkup.trim()], [1, 1]);
}

export function insertGridColumn(rawGridContent: string, columnMarkup: string, index: number): string {
	const { columns, widths } = splitGridColumnsRaw(rawGridContent);
	if (columns.length === 0) {
		return rawGridContent;
	}

	const existingCount = columns.length;
	const existingSum = widths.reduce((sum, width) => sum + width, 0);
	const scaledExisting = widths.map((width) => width * existingCount);
	const newColumnWidth = existingSum;
	const insertionIndex = Math.min(Math.max(index, 0), columns.length);
	const nextColumns = [...columns];
	nextColumns.splice(insertionIndex, 0, columnMarkup.trim());
	scaledExisting.splice(insertionIndex, 0, newColumnWidth);
	return buildGridMarkup(nextColumns, reduceWidthsByGcd(scaledExisting));
}

export function reorderGridColumns(rawGridContent: string, fromIndex: number, toIndex: number): string {
	const { columns, widths } = splitGridColumnsRaw(rawGridContent);
	if (
		columns.length < 2 ||
		fromIndex < 0 ||
		fromIndex >= columns.length ||
		toIndex < 0 ||
		toIndex >= columns.length ||
		fromIndex === toIndex
	) {
		return rawGridContent;
	}

	const reorderedColumns = [...columns];
	const reorderedWidths = [...widths];
	const [movedColumn] = reorderedColumns.splice(fromIndex, 1);
	const [movedWidth] = reorderedWidths.splice(fromIndex, 1);
	reorderedColumns.splice(toIndex, 0, movedColumn);
	reorderedWidths.splice(toIndex, 0, movedWidth);

	return buildGridMarkup(reorderedColumns, reorderedWidths);
}

export function popGridColumn(
	rawGridContent: string,
	columnIndex: number,
): { remaining: string; popped: string } | null {
	const { columns, widths } = splitGridColumnsRaw(rawGridContent);
	if (columns.length < 2 || columnIndex < 0 || columnIndex >= columns.length) {
		return null;
	}

	const remainingColumns = [...columns];
	const remainingWidths = [...widths];
	const [popped] = remainingColumns.splice(columnIndex, 1);
	remainingWidths.splice(columnIndex, 1);
	const remaining =
		remainingColumns.length >= 2 ? buildGridMarkup(remainingColumns, remainingWidths) : remainingColumns[0];

	return { remaining, popped };
}

export function popGridColumns(
	rawGridContent: string,
	indices: number[],
): { remaining: string | null; popped: string } | null {
	const { columns, widths } = splitGridColumnsRaw(rawGridContent);
	const sorted = Array.from(new Set(indices)).sort((first, second) => first - second);
	if (columns.length === 0 || sorted.length === 0 || sorted.some((index) => index < 0 || index >= columns.length)) {
		return null;
	}
	const poppedColumns = sorted.map((index) => columns[index]);
	const poppedWidths = sorted.map((index) => widths[index]);
	const keptColumns: string[] = [];
	const keptWidths: number[] = [];
	columns.forEach((column, index) => {
		if (!sorted.includes(index)) {
			keptColumns.push(column);
			keptWidths.push(widths[index]);
		}
	});
	const remaining =
		keptColumns.length === 0
			? null
			: keptColumns.length === 1
				? keptColumns[0]
				: buildGridMarkup(keptColumns, keptWidths);
	const popped = poppedColumns.length === 1 ? poppedColumns[0] : buildGridMarkup(poppedColumns, poppedWidths);
	return { remaining, popped };
}

function splitRawStoryBlocks(code: string): string[] {
	const blocks: string[] = [];
	const blockRegex = storyBlockRegex();
	let match;
	let lastIndex = 0;

	while ((match = blockRegex.exec(code)) !== null) {
		const markdown = code.slice(lastIndex, match.index).trim();
		if (markdown) {
			blocks.push(markdown);
		}
		blocks.push(match[0].trim());
		lastIndex = match.index + match[0].length;
	}

	const markdown = code.slice(lastIndex).trim();
	if (markdown) {
		blocks.push(markdown);
	}
	return blocks;
}

export function parseGridColumns(
	inner: string,
	parameters?: ResolvedStoryParameters,
): { children: Segment[]; spans: number[] } {
	const children: Segment[] = [];
	const spans: number[] = [];
	const spanDivRegex = new RegExp(GRID_SPAN_DIV_PATTERN, 'gi');
	let match;
	let lastIndex = 0;

	const addColumns = (content: string, span: number, combineSegments = false) => {
		const segments = splitCodeIntoSegments(content, parameters);
		if (segments.length === 0) {
			return;
		}
		if (combineSegments && segments.length > 1) {
			children.push({ type: 'grid', cols: 1, widths: null, children: segments });
			spans.push(span);
			return;
		}
		children.push(...segments);
		spans.push(...segments.map(() => span));
	};

	while ((match = spanDivRegex.exec(inner)) !== null) {
		addColumns(inner.slice(lastIndex, match.index), 1);
		addColumns(match[2], Number(match[1]), true);
		lastIndex = match.index + match[0].length;
	}

	addColumns(inner.slice(lastIndex), 1);
	return { children, spans };
}

function greatestCommonDivisor(left: number, right: number): number {
	let a = Math.abs(left);
	let b = Math.abs(right);
	while (b !== 0) {
		[a, b] = [b, a % b];
	}
	return a;
}

function reduceWidthsByGcd(widths: number[]): number[] {
	const divisor = widths.reduce(greatestCommonDivisor, 0) || 1;
	return widths.map((width) => Math.max(1, Math.round(width / divisor)));
}

export function parseSeriesJsonArray(value: string): unknown[] | null {
	const parsed = tryJsonParse(value) ?? tryJsonParse(escapeStrayBackslashes(value));
	return Array.isArray(parsed) ? parsed : null;
}

function tryJsonParse(value: string): unknown {
	try {
		return JSON.parse(value);
	} catch {
		return null;
	}
}

function escapeStrayBackslashes(value: string): string {
	return value.replace(/\\(?!(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))/g, '\\\\');
}

/** Saved stories may hold malformed entries such as `null`; only objects naming a data key are series. */
function tryParseSeriesJson(value: string): ParsedChartBlock['series'] | null {
	return parseSeriesJsonArray(value)?.filter(isParsedChartSeries) ?? null;
}

function isParsedChartSeries(entry: unknown): entry is ParsedChartSeries {
	return (
		typeof entry === 'object' && entry !== null && typeof (entry as { data_key?: unknown }).data_key === 'string'
	);
}

function parseOptionalNumberAttr(value: string | undefined): number | undefined {
	return value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : undefined;
}

function parseOptionalBooleanAttr(value: string | undefined): boolean | undefined {
	if (value === 'true') {
		return true;
	}
	if (value === 'false') {
		return false;
	}
	return undefined;
}

function extractSeriesFromRawAttrs(attrString: string): ParsedChartBlock['series'] | null {
	const seriesIdx = attrString.search(/\bseries\s*=/);
	if (seriesIdx === -1) {
		return null;
	}

	const bracketStart = attrString.indexOf('[', seriesIdx);
	if (bracketStart === -1) {
		return null;
	}

	let depth = 0;
	for (let i = bracketStart; i < attrString.length; i++) {
		if (attrString[i] === '[') {
			depth++;
		} else if (attrString[i] === ']') {
			depth--;
			if (depth === 0) {
				return tryParseSeriesJson(attrString.slice(bracketStart, i + 1));
			}
		}
	}
	return null;
}

export function extractQueryIds(code: string): Set<string> {
	const ids = new Set<string>();
	for (const tagRegex of [chartTagRegex('g'), tableTagRegex('g'), mapTagRegex('g')]) {
		let match: RegExpExecArray | null;
		while ((match = tagRegex.exec(code)) !== null) {
			const { query_id } = parseChartAttributes(match[1]);
			if (query_id) {
				ids.add(query_id);
			}
		}
	}

	for (const filter of getStoryFiltersFromCode(code)) {
		if (filter.optionsQueryId) {
			ids.add(filter.optionsQueryId);
		}
	}

	return ids;
}

/**
 * Splits story code into renderable segments. `{{ params.<id> }}` placeholders in markdown and tag
 * attributes are substituted with `parameters` (defaults from the code's <parameter> tags when omitted);
 * each block keeps its original `rawTag` so editors can still find it in the code.
 */
export function splitCodeIntoSegments(code: string, parameters?: ResolvedStoryParameters): Segment[] {
	const resolvedParameters = parameters ?? resolveStoryParameters(getStoryParametersFromCode(code));
	const substitute = (text: string) => substituteStoryParameters(text, resolvedParameters);
	const substituteAttributes = (attrString: string) =>
		substituteStoryParametersInAttributes(attrString, resolvedParameters);
	const segments: Segment[] = [];
	const blockRegex = storyBlockRegex();
	let match;
	let lastIndex = 0;

	while ((match = blockRegex.exec(code)) !== null) {
		if (match.index > lastIndex) {
			const md = code.slice(lastIndex, match.index).trim();
			if (md) {
				segments.push({ type: 'markdown', content: substitute(md) });
			}
		}

		if (match[2] !== undefined) {
			const gridAttrs = parseChartAttributes(match[1] ?? '');
			const { children, spans } = parseGridColumns(match[2], resolvedParameters);
			const cols = parseInt(gridAttrs.cols || String(children.length || 1), 10);
			const widths =
				gridAttrs.widths !== undefined
					? resolveGridWidths(gridAttrs.widths, children.length)
					: spans.some((span) => span > 1)
						? spans
						: null;
			segments.push({ type: 'grid', cols, widths, children });
		} else if (match[3] !== undefined) {
			const chart = parseChartBlock(substituteAttributes(match[3]));
			if (chart) {
				segments.push({ type: 'chart', chart: { ...chart, rawTag: match[0] } });
			}
		} else if (match[4] !== undefined) {
			const table = parseTableBlock(substituteAttributes(match[4]));
			if (table) {
				segments.push({ type: 'table', table: { ...table, rawTag: match[0] } });
			}
		} else if (match[5] !== undefined) {
			const filter = parseFilterBlock(substituteAttributes(match[5]));
			if (filter) {
				segments.push({ type: 'filter', filter: { ...filter, rawTag: match[0] } });
			}
		} else if (match[6] !== undefined) {
			const map = parseMapBlock(substituteAttributes(match[6]));
			if (map) {
				segments.push({ type: 'map', map: { ...map, rawTag: match[0] } });
			}
		}

		lastIndex = match.index + match[0].length;
	}

	if (lastIndex < code.length) {
		const md = code.slice(lastIndex).trim();
		if (md) {
			segments.push({ type: 'markdown', content: substitute(md) });
		}
	}

	return segments;
}

export function collectMapBlocks(segments: Segment[]): ParsedMapBlock[] {
	return segments.flatMap((segment) => {
		if (segment.type === 'map') {
			return [segment.map];
		}
		return segment.type === 'grid' ? collectMapBlocks(segment.children) : [];
	});
}
