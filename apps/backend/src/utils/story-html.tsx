import {
	BUBBLE_MAX_RADIUS,
	bubbleLegendValues,
	bucketPieData,
	buildChoroplethEntries,
	buildChoroplethLegend,
	buildChoroplethScale,
	buildMapLines,
	buildMapPoints,
	CHOROPLETH_MIN_OPACITY,
	type ChoroplethLegendModel,
	choroplethOpacity,
	choroplethOpacityExpression,
	choroplethTooltipKeys,
	computeKpiComparison,
	type CustomBoundarySet,
	DEFAULT_MARKER_COLOR,
	DEFAULT_MARKER_RADIUS,
	formatChartValue,
	formatCompactNumber,
	indexBoundaries,
	type KpiComparison,
	labelize,
	LINE_ARROW_HALO_WIDTH,
	LINE_ARROW_IMAGE_LENGTH,
	LINE_ARROW_IMAGE_PIXEL_RATIO,
	LINE_ARROW_UNIT_SHAPE,
	LINE_CASING_EXTRA_WIDTH,
	LINE_CASING_OPACITY,
	LINE_DIM_OPACITY,
	LINE_ENDPOINT_STROKE_WIDTH,
	LINE_HOVER_EXTRA_WIDTH,
	LINE_OPACITY,
	type LineArrow,
	lineArrowImage,
	type LineEndpoint,
	lineEndpoints,
	lineTooltipKeys,
	lineWidthLegend,
	type LineWidthLegendItem,
	type LngLat,
	MAP_BOUNDARY_URLS,
	type MapFeatureCollection,
	type MapGeometry,
	type MapLine,
	mapLinesBounds,
	type MapPoint,
	MAX_MAP_POINTS,
	normalizeRegionId,
	type NumericDomain,
	numericDomain,
	parseNumericValue,
	pointTooltipKeys,
	resolveBoundary,
	resolveDataKey,
	resolveMapConfig,
	scaleBubbleRadius,
	visibleMapLines,
	withOpacity,
} from '@nao/shared';
import { applyBreakdown } from '@nao/shared/chart-series';
import { type ChartType, resolveHorizontalBarHeightLayout } from '@nao/shared/chart-types';
import { createCellBackgroundResolver } from '@nao/shared/conditional-formatting';
import {
	type DateFormatSettings,
	DEFAULT_DATE_FORMAT_SETTINGS,
	formatDateValue,
	resolveDateFormatPattern,
} from '@nao/shared/date';
import { isHostReadStoryImage } from '@nao/shared/story-image';
import { STORY_MAP_TILE_LAYERS } from '@nao/shared/story-map-tiles';
import type { ParsedChartBlock, ParsedMapBlock, ParsedTableBlock, Segment } from '@nao/shared/story-segments';
import {
	collectMapBlocks,
	incompleteMapMessage,
	mapBlockToInput,
	splitCodeIntoSegments,
} from '@nao/shared/story-segments';
import {
	formatCellValue,
	formatColumnLabel,
	getColumnLabel,
	isNumericColumn,
	selectTableData,
} from '@nao/shared/story-table-utils';
import { flattenStoryTabs } from '@nao/shared/story-tabs';
import type { StoryThemePair } from '@nao/shared/story-theme';
import type { displayChart, displayMap } from '@nao/shared/tools';
import { marked, Renderer } from 'marked';
import React, { createContext, useContext } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { generateChartImage, renderChartToSvg } from '../components/generate-chart';
import type { EmailAttachment } from '../types/email';
import { svgToPng } from './generate-chart';
import { parseImageDataUrl } from './image';
import { getCachedBoundary, setCachedBoundary } from './map-boundary-cache';
import { loadBoundarySet } from './map-boundary-resolve';
import { parseAndValidateGeoJson, safeFetch } from './safe-fetch';
import { type Basemap, basemapByteBudgetForCount, buildBasemapTiles } from './static-map-basemap';
import {
	buildChoroplethSvg,
	buildLinesSvg,
	buildPointsSvg,
	collectPoints,
	computeFit,
	computeLinesFit,
	type Fit,
	longitudeUnwrapper,
	type MapTip,
	project,
	simplifyGeometry,
	VIEW_WIDTH,
} from './static-map-svg';
import type { QueryDataMap, StoryInput } from './story-download';
import {
	DEFAULT_EXPORT_PALETTE,
	exportSeriesColor,
	type StoryExportPalette,
	storyExportPalette,
} from './story-export-palette';

const WORLD_BACKDROP_KEY = 'world_countries';
const MAX_TABLE_ROWS = 10;

const DOC_MAX_WIDTH = 900;
const DOC_HORIZ_PADDING = 24;
const CHART_WIDTH = DOC_MAX_WIDTH - DOC_HORIZ_PADDING * 2;
const CHART_HEIGHT = Math.round((CHART_WIDTH * 9) / 16);

const MAPLIBRE_VERSION = '6.14.0';
const MAPLIBRE_ESM_URL = `https://unpkg.com/maplibre-gl@${MAPLIBRE_VERSION}/dist/maplibre-gl.mjs`;
// Off http(s) (about:blank PNG/PDF renders, file:// downloads) MapLibre's blob: worker cannot start and
// `setWorkerUrl` cannot fix file://, so the map script replaces `Worker` with a data: module importing this URL.
const MAPLIBRE_WORKER_URL = `https://unpkg.com/maplibre-gl@${MAPLIBRE_VERSION}/dist/maplibre-gl-worker.mjs`;
export const MAPLIBRE_CSS_URL = `https://unpkg.com/maplibre-gl@${MAPLIBRE_VERSION}/dist/maplibre-gl.css`;
export const MAP_STYLE_URL = process.env.NAO_STORY_MAP_STYLE_URL || 'https://tiles.openfreemap.org/styles/positron';
const MAP_HEIGHT = 568;

// Static (sandbox) maps enhance the inline SVG with Leaflet — a DOM/raster tile map that needs no
// WebGL or web-workers, so it renders where MapLibre is blocked. Raster tiles (OpenFreeMap is vector-only).
const LEAFLET_VERSION = '1.9.4';
const LEAFLET_JS_URL = `https://unpkg.com/leaflet@${LEAFLET_VERSION}/dist/leaflet.js`;
const LEAFLET_CSS_URL = `https://unpkg.com/leaflet@${LEAFLET_VERSION}/dist/leaflet.css`;
const RASTER_TILE_URL = process.env.NAO_STORY_MAP_RASTER_URL || STORY_MAP_TILE_LAYERS.light.url;
const RASTER_TILE_ATTRIBUTION = process.env.NAO_STORY_MAP_RASTER_ATTRIBUTION || STORY_MAP_TILE_LAYERS.light.attribution;
const RASTER_TILE_SUBDOMAINS = process.env.NAO_STORY_MAP_RASTER_SUBDOMAINS || 'abcd';
const RASTER_TILE_MAX_ZOOM =
	Number(process.env.NAO_STORY_MAP_RASTER_MAX_ZOOM) ||
	(process.env.NAO_STORY_MAP_RASTER_URL ? 19 : STORY_MAP_TILE_LAYERS.light.maxZoom);

type InlinedBoundaries = Map<string, { geojson: unknown; joinProps: string[] | null }>;
type Basemaps = Map<string, Basemap>;

const DateFormatContext = createContext<DateFormatSettings>({ ...DEFAULT_DATE_FORMAT_SETTINGS });
const PaletteContext = createContext<StoryExportPalette>(DEFAULT_EXPORT_PALETTE);
const InlinedBoundariesContext = createContext<InlinedBoundaries>(new Map());
const BasemapContext = createContext<Basemaps>(new Map());

/** When true, maps render as inline SVG server-side instead of client-side MapLibre — required for sandboxed embeds that block WebGL/web-workers. */
const StaticMapsContext = createContext<boolean>(false);

interface EmailImageSink {
	images: EmailAttachment[];
	cidsBySource: Map<string, string>;
	add(image: Buffer, contentType?: string): string;
}

function createEmailImageSink(): EmailImageSink {
	const images: EmailAttachment[] = [];
	return {
		images,
		cidsBySource: new Map(),
		add(image: Buffer, contentType = 'image/png'): string {
			const cid = `story-img-${images.length}`;
			const extension = contentType.replace(/^image\/|\+xml$/g, '');
			images.push({ filename: `${cid}.${extension}`, content: image, contentType, cid });
			return cid;
		},
	};
}

const EmailImageSinkContext = createContext<EmailImageSink | null>(null);
const StoryImagesContext = createContext<Record<string, string>>({});

export async function generateStoryHtml(
	story: StoryInput,
	queryData: QueryDataMap | null,
	dateFormat?: DateFormatSettings | null,
	customBoundaries?: CustomBoundarySet[],
	options?: { staticMaps?: boolean; theme?: StoryThemePair | null },
): Promise<string> {
	const resolvedDateFormat = dateFormat ?? { ...DEFAULT_DATE_FORMAT_SETTINGS };
	const staticMaps = options?.staticMaps ?? false;
	const palette = storyExportPalette(options?.theme);
	const flattened = flattenStoryTabs(story.code);
	const segments = splitCodeIntoSegments(flattened);
	const maps = collectRenderableMaps(segments);
	const hasMap = maps.length > 0;
	const inlinedBoundaries = await prefetchCustomBoundaries(maps, customBoundaries ?? [], staticMaps);
	const basemaps = staticMaps
		? await prefetchBasemaps(maps, queryData, inlinedBoundaries)
		: new Map<string, Basemap>();
	const markup = renderToStaticMarkup(
		<DateFormatContext.Provider value={resolvedDateFormat}>
			<PaletteContext.Provider value={palette}>
				<StaticMapsContext.Provider value={staticMaps}>
					<InlinedBoundariesContext.Provider value={inlinedBoundaries}>
						<BasemapContext.Provider value={basemaps}>
							<StoryImagesContext.Provider value={story.images ?? {}}>
								<StoryDocument
									title={story.title}
									loadMapLibre={hasMap && !staticMaps}
									loadLeaflet={hasMap && staticMaps}
								>
									{segments.map((seg, i) => (
										<StorySegment key={i} segment={seg} queryData={queryData} />
									))}
									<StoryFooter />
								</StoryDocument>
							</StoryImagesContext.Provider>
						</BasemapContext.Provider>
					</InlinedBoundariesContext.Provider>
				</StaticMapsContext.Provider>
			</PaletteContext.Provider>
		</DateFormatContext.Provider>,
	);
	return `<!DOCTYPE html>\n${markup}`;
}

export interface StoryEmailHtml {
	html: string;
	images: EmailAttachment[];
}

export async function generateStoryEmailHtml(
	story: StoryInput,
	queryData: QueryDataMap | null,
	dateFormat?: DateFormatSettings | null,
	customBoundaries?: CustomBoundarySet[],
	theme?: StoryThemePair | null,
): Promise<StoryEmailHtml> {
	const segments = splitCodeIntoSegments(flattenStoryTabs(story.code));
	return generateEmailSegmentsHtml(segments, queryData, dateFormat, customBoundaries, theme, story.images);
}

/** Draws one parsed chart or map to a PNG, legend included, for exports that cannot carry the HTML around it. */
export async function renderStoryVisualImage(
	segment: Extract<Segment, { type: 'chart' | 'map' }>,
	queryData: QueryDataMap | null,
	dateFormat?: DateFormatSettings | null,
	theme?: StoryThemePair | null,
): Promise<Buffer | null> {
	if (segment.type === 'map') {
		const { images } = await generateEmailSegmentsHtml([segment], queryData, dateFormat, undefined, theme);
		return images[0] ? Buffer.from(images[0].content) : null;
	}
	const queryRows = queryData?.[segment.chart.queryId]?.data as Record<string, unknown>[] | undefined;
	if (!queryRows?.length || segment.chart.chartType === 'kpi_card') {
		return null;
	}
	const { chart, rows } = resolveChartData(segment.chart, queryRows);
	return generateChartImage({
		config: toChartConfig(chart),
		data: rows,
		width: CHART_WIDTH,
		height: resolveStoryChartHeight(chart, rows.length),
		margin: { top: 0, right: 0, bottom: 0, left: 0 },
		includeLegend: true,
		dateFormat: dateFormat ?? { ...DEFAULT_DATE_FORMAT_SETTINGS },
		palette: storyExportPalette(theme),
	});
}

export interface KpiCardValue {
	dataKey: string;
	label: string;
	value: string;
	comparison: KpiComparison | null;
}

/** The latest value of each KPI series, with its change against the previous period when the chart asks for it. */
export function kpiCardValues(chart: ParsedChartBlock, queryData: QueryDataMap | null): KpiCardValue[] {
	const queryRows = queryData?.[chart.queryId]?.data as Record<string, unknown>[] | undefined;
	if (!queryRows?.length) {
		return [];
	}
	const { chart: resolved, rows } = resolveChartData(chart, queryRows);
	const sortedRows = [...rows].sort((a, b) => {
		const av = a[resolved.xAxisKey];
		const bv = b[resolved.xAxisKey];
		if (resolved.xAxisType === 'date') {
			return new Date(String(av)).getTime() - new Date(String(bv)).getTime();
		}
		return 0;
	});
	const lastRow = sortedRows[sortedRows.length - 1] ?? {};
	return resolved.series.map((s) => {
		const raw = lastRow[s.data_key];
		return {
			dataKey: s.data_key,
			label: s.label ?? s.data_key,
			value: typeof raw === 'number' ? formatChartValue(raw, s.value_format) : String(raw ?? ''),
			comparison: computeKpiComparison(sortedRows, resolved.xAxisKey, s.data_key, resolved.comparisonMode),
		};
	});
}

async function generateEmailSegmentsHtml(
	segments: Segment[],
	queryData: QueryDataMap | null,
	dateFormat?: DateFormatSettings | null,
	customBoundaries?: CustomBoundarySet[],
	theme?: StoryThemePair | null,
	images: Record<string, string> = {},
): Promise<StoryEmailHtml> {
	const resolvedDateFormat = dateFormat ?? { ...DEFAULT_DATE_FORMAT_SETTINGS };
	const palette = storyExportPalette(theme);
	const maps = collectRenderableMaps(segments);
	const inlinedBoundaries = await prefetchCustomBoundaries(maps, customBoundaries ?? [], true);
	const basemaps = await prefetchBasemaps(maps, queryData, inlinedBoundaries);
	const sink = createEmailImageSink();
	const markup = renderToStaticMarkup(
		<DateFormatContext.Provider value={resolvedDateFormat}>
			<PaletteContext.Provider value={palette}>
				<StaticMapsContext.Provider value={true}>
					<InlinedBoundariesContext.Provider value={inlinedBoundaries}>
						<BasemapContext.Provider value={basemaps}>
							<EmailImageSinkContext.Provider value={sink}>
								<StoryImagesContext.Provider value={images}>
									<div style={emailContainerStyle(palette)}>
										{segments.map((seg, i) => (
											<StorySegment key={i} segment={seg} queryData={queryData} />
										))}
										<StoryFooter />
									</div>
								</StoryImagesContext.Provider>
							</EmailImageSinkContext.Provider>
						</BasemapContext.Provider>
					</InlinedBoundariesContext.Provider>
				</StaticMapsContext.Provider>
			</PaletteContext.Provider>
		</DateFormatContext.Provider>,
	);
	return { html: markup, images: sink.images };
}

function emailContainerStyle(palette: StoryExportPalette): React.CSSProperties {
	return {
		fontFamily: palette.bodyFont,
		lineHeight: 1.6,
		color: palette.body,
		background: palette.page,
		padding: '8px 24px 24px',
	};
}

/** Maps missing their columns render a placeholder, so they need no boundaries, basemap or map library. */
function collectRenderableMaps(segments: Segment[]): ParsedMapBlock[] {
	return collectMapBlocks(segments).filter((map) => !map.missingAttributes);
}

async function prefetchCustomBoundaries(
	maps: ParsedMapBlock[],
	customBoundaries: CustomBoundarySet[],
	staticMaps: boolean,
): Promise<InlinedBoundaries> {
	const result: InlinedBoundaries = new Map();

	const customKeysNeeded = new Set<string>();
	const boundaryUrlsNeeded = new Set<string>();

	for (const map of maps) {
		// Static rendering resolves region geometry server-side, so it needs the built-in
		// boundary sets inlined too — not just custom ones.
		if (map.regionBoundaries && (staticMaps || customBoundaries.length > 0)) {
			customKeysNeeded.add(map.regionBoundaries);
		}
		if (map.boundariesUrl) {
			boundaryUrlsNeeded.add(map.boundariesUrl);
		}
		if (staticMaps && map.mapType !== 'choropleth') {
			customKeysNeeded.add(WORLD_BACKDROP_KEY);
		}
	}

	await Promise.all([
		...[...customKeysNeeded].map(async (key) => {
			const boundary = await loadBoundarySet(key, customBoundaries);
			if (boundary) {
				result.set(key, boundary);
			}
		}),
		// Boundary GeoJSON depends only on the URL, so it is shared across maps. The join property is
		// map-specific, so it is resolved per map from its own config — never cached against the URL.
		...[...boundaryUrlsNeeded].map(async (url) => {
			const cached = getCachedBoundary(url);
			if (cached) {
				result.set(url, { geojson: cached, joinProps: null });
				return;
			}
			try {
				const text = await safeFetch(url);
				const { geojson } = parseAndValidateGeoJson(text);
				setCachedBoundary(url, geojson);
				result.set(url, { geojson, joinProps: null });
			} catch {
				// silently skip — the map will render without region fills
			}
		}),
	]);

	return result;
}

async function prefetchBasemaps(
	maps: ParsedMapBlock[],
	queryData: QueryDataMap | null,
	inlinedBoundaries: InlinedBoundaries,
): Promise<Basemaps> {
	const result: Basemaps = new Map();
	const byteBudget = basemapByteBudgetForCount(new Set(maps.map(mapBasemapKey)).size);
	await Promise.all(
		maps.map(async (map) => {
			const key = mapBasemapKey(map);
			if (result.has(key)) {
				return;
			}
			const rows = queryData?.[map.queryId]?.data as Record<string, unknown>[] | undefined;
			if (!rows?.length) {
				return;
			}
			const fit = computeMapFit(map, rows, inlinedBoundaries);
			if (!fit) {
				return;
			}
			const basemap = await buildBasemapTiles(fit, byteBudget);
			if (basemap) {
				result.set(key, basemap);
			}
		}),
	);
	return result;
}

function mapBasemapKey(map: ParsedMapBlock): string {
	return JSON.stringify(mapBlockToInput(map));
}

function computeMapFit(
	map: ParsedMapBlock,
	rows: Record<string, unknown>[],
	inlinedBoundaries: InlinedBoundaries,
): Fit | null {
	const config = resolveMapConfig(rows, mapBlockToInput(map));
	if (config.map_type === 'choropleth') {
		const payload = buildChoroplethPayload(config, rows, { ...DEFAULT_DATE_FORMAT_SETTINGS }, inlinedBoundaries);
		const geometries = resolveChoroplethGeometries(payload).map((region) => region.geometry);
		if (geometries.length === 0) {
			return null;
		}
		return computeFit(collectPoints(geometries));
	}
	if (config.map_type === 'lines') {
		return computeLinesFit(visibleMapLines(buildMapLines(rows, config)).flatMap((line) => line.paths));
	}
	const points = buildMapPoints(rows, config).slice(0, MAX_MAP_POINTS);
	if (points.length === 0) {
		return null;
	}
	const unwrapLng = longitudeUnwrapper(points.map((point) => point.longitude));
	return computeFit(points.map((point) => project(unwrapLng(point.longitude), point.latitude)));
}

function StoryDocument({
	title,
	loadMapLibre,
	loadLeaflet,
	children,
}: {
	title: string;
	loadMapLibre: boolean;
	loadLeaflet: boolean;
	children: React.ReactNode;
}) {
	const dateFormat = useContext(DateFormatContext);
	const palette = useContext(PaletteContext);
	const pattern = resolveDateFormatPattern(dateFormat);
	const tooltipScript = renderTooltipScript(pattern, palette.series);
	return (
		<html lang='en'>
			<head>
				<meta charSet='utf-8' />
				<meta name='viewport' content='width=device-width,initial-scale=1' />
				<title>{title}</title>
				{loadMapLibre && <link rel='stylesheet' href={MAPLIBRE_CSS_URL} />}
				{loadLeaflet && <link rel='stylesheet' href={LEAFLET_CSS_URL} />}
				{palette.fontStylesheets.map((href) => (
					<link key={href} rel='stylesheet' href={href} />
				))}
				<style dangerouslySetInnerHTML={{ __html: documentStyles(palette) }} />
			</head>
			<body>
				{children}
				<script dangerouslySetInnerHTML={{ __html: tooltipScript }} />
				{loadMapLibre && <script dangerouslySetInnerHTML={{ __html: renderMapScript() }} />}
				{loadLeaflet && <script dangerouslySetInnerHTML={{ __html: STATIC_SVG_SCRIPT_TEMPLATE }} />}
				{loadLeaflet && <script src={LEAFLET_JS_URL} />}
				{loadLeaflet && <script dangerouslySetInnerHTML={{ __html: renderStaticMapScript() }} />}
			</body>
		</html>
	);
}

function StoryFooter() {
	const dateFormat = useContext(DateFormatContext);
	const palette = useContext(PaletteContext);
	const today = new Date().toISOString().slice(0, 10);
	const date = formatDateValue(today, dateFormat);
	return (
		<footer
			style={{
				marginTop: 48,
				paddingTop: 16,
				borderTop: `1px solid ${palette.border}`,
				fontSize: 12,
				color: palette.faint,
			}}
		>
			Generated on {date}
		</footer>
	);
}

function StorySegment({ segment, queryData }: { segment: Segment; queryData: QueryDataMap | null }) {
	switch (segment.type) {
		case 'markdown':
			return <MarkdownBlock content={segment.content} />;
		case 'chart':
			return <ChartBlock chart={segment.chart} queryData={queryData} />;
		case 'table':
			return <TableBlock table={segment.table} queryData={queryData} />;
		case 'map':
			return <MapBlock map={segment.map} queryData={queryData} />;
		case 'filter':
			return null;
		case 'grid':
			return <GridBlock segment={segment} queryData={queryData} />;
	}
}

function MarkdownBlock({ content }: { content: string }) {
	const emailSink = useContext(EmailImageSinkContext);
	const palette = useContext(PaletteContext);
	const images = useContext(StoryImagesContext);
	const renderer = safeMarkdownRenderer((src) => exportImageSource(src, images, emailSink));
	const html = marked.parse(content, { async: false, renderer }) as string;
	if (emailSink) {
		return <div dangerouslySetInnerHTML={{ __html: inlineMarkdownStyles(html, palette) }} />;
	}
	return <div className='nao-md' dangerouslySetInnerHTML={{ __html: html }} />;
}

function safeMarkdownRenderer(resolveImageSource: (src: string) => string | null): Renderer {
	const renderer = new Renderer();
	renderer.html = () => '';
	renderer.image = (image) => {
		const href = resolveImageSource(image.href);
		return href === null ? '' : Renderer.prototype.image.call(renderer, { ...image, href });
	};
	return renderer;
}

/**
 * The images nao reads for the viewer are embedded as it read them, and left out when it could not, never shown broken.
 * An email attaches each image once, however often the story shows it.
 */
function exportImageSource(
	src: string,
	images: Record<string, string>,
	emailSink: EmailImageSink | null,
): string | null {
	const dataUri = images[src];
	if (!dataUri) {
		return isHostReadStoryImage(src) ? null : src;
	}
	if (!emailSink) {
		return dataUri;
	}
	const attachedCid = emailSink.cidsBySource.get(src);
	if (attachedCid) {
		return `cid:${attachedCid}`;
	}
	const image = parseImageDataUrl(dataUri);
	if (!image) {
		return dataUri;
	}
	const cid = emailSink.add(image.data, image.mediaType);
	emailSink.cidsBySource.set(src, cid);
	return `cid:${cid}`;
}

function markdownEmailStyles(palette: StoryExportPalette): Record<string, string> {
	const monospace = 'font-family:source-code-pro,Menlo,Monaco,Consolas,monospace';
	return {
		h1: `font-size:20px;font-weight:700;margin:0 0 24px;color:${palette.heading};font-family:${palette.headingFont}`,
		h2: `font-size:20px;font-weight:600;margin:32px 0 12px;color:${palette.heading};font-family:${palette.headingFont}`,
		h3: `font-size:18px;font-weight:600;margin:24px 0 8px;color:${palette.subheading};font-family:${palette.headingFont}`,
		h4: `font-size:16px;font-weight:600;margin:16px 0 8px;color:${palette.subheading};font-family:${palette.headingFont}`,
		p: 'margin:8px 0;font-size:14px',
		ul: 'padding-left:24px;margin:8px 0;font-size:14px',
		ol: 'padding-left:24px;margin:8px 0;font-size:14px',
		li: 'margin:4px 0',
		blockquote: `border-left:3px solid ${palette.strongBorder};padding-left:16px;margin:12px 0;color:${palette.muted}`,
		pre: `background:${palette.sunken};padding:16px;border-radius:8px;overflow-x:auto;font-size:12px;${monospace}`,
		code: `background:${palette.sunken};padding:2px 6px;border-radius:4px;font-size:12px;${monospace}`,
		table: `width:100%;border-collapse:collapse;margin:8px 0;font-size:12px;border:${palette.tableFrameWidth}px solid ${palette.tableFrame};background:${palette.tableBackground}`,
		th: `padding:8px 12px;text-align:left;font-weight:500;color:${palette.tableHeaderText};border-bottom:${palette.tableHeaderRuleWidth}px solid ${palette.tableBorder};background:${palette.tableHeaderBackground}`,
		td: `padding:4px 12px;font-size:11px;line-height:20px;border-bottom:1px solid ${palette.tableDivider}`,
		a: `color:${palette.link}`,
		img: 'max-width:100%;height:auto;border-radius:4px;margin:8px 0',
	};
}

/** Inlines styles into marked's HTML so markdown keeps the story look in clients that strip `<style>`. */
function inlineMarkdownStyles(html: string, palette: StoryExportPalette): string {
	let out = html;
	for (const [tag, style] of Object.entries(markdownEmailStyles(palette))) {
		out = out.replace(new RegExp(`<${tag}(?=[\\s>])`, 'g'), `<${tag} style="${style}"`);
	}
	return out;
}

function GridBlock({
	segment,
	queryData,
}: {
	segment: Extract<Segment, { type: 'grid' }>;
	queryData: QueryDataMap | null;
}) {
	const allKpi =
		segment.children.length > 0 &&
		segment.children.every((child) => child.type === 'chart' && child.chart.chartType === 'kpi_card');
	if (allKpi) {
		return (
			<div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, margin: '16px 0' }}>
				{segment.children.map((child, i) => (
					<div key={i} style={{ flex: `${segment.widths?.[i] ?? 1} 1 0%`, minWidth: 160 }}>
						<StorySegment segment={child} queryData={queryData} />
					</div>
				))}
			</div>
		);
	}

	return (
		<>
			{segment.children.map((child, i) => (
				<StorySegment key={i} segment={child} queryData={queryData} />
			))}
		</>
	);
}

function ChartBlock({ chart: rawChart, queryData }: { chart: ParsedChartBlock; queryData: QueryDataMap | null }) {
	const dateFormat = useContext(DateFormatContext);
	const emailSink = useContext(EmailImageSinkContext);
	const palette = useContext(PaletteContext);
	const query = queryData?.[rawChart.queryId];
	const queryRows = query?.data as Record<string, unknown>[] | undefined;
	if (!queryRows?.length) {
		return <Placeholder label={rawChart.title || 'Chart'} message={emptyBlockMessage(query)} />;
	}

	const { chart, rows } = resolveChartData(rawChart, queryRows);

	if (chart.chartType === 'kpi_card') {
		return <KpiCards values={kpiCardValues(rawChart, queryData)} />;
	}

	const isPie = chart.chartType === 'pie' || chart.chartType === 'donut';
	const isHorizontalBar = chart.chartType === 'horizontal_bar' || chart.chartType === 'horizontal_bar_100';
	const showLegend = !isPie && (chart.showLegend ?? (!isHorizontalBar || chart.series.length >= 2));
	const valueKey = chart.series[0]?.data_key ?? '';
	const chartRows = isPie ? bucketPieData(rows, chart.xAxisKey, valueKey) : rows;

	if (emailSink) {
		return (
			<EmailChart
				chart={chart}
				rows={rows}
				isPie={isPie}
				dateFormat={dateFormat}
				palette={palette}
				sink={emailSink}
			/>
		);
	}

	try {
		// Pie/donut render their legend to the right, baked into the SVG; other
		// chart types keep the HTML legend rendered below.
		const svg = renderChartToSvg({
			config: toChartConfig(chart),
			data: rows,
			width: CHART_WIDTH,
			height: resolveStoryChartHeight(chart, rows.length),
			margin: { top: 0, right: 0, bottom: 0, left: 0 },
			includeLegend: isPie,
			dateFormat,
			palette,
		});
		const chartData = JSON.stringify({
			data: chartRows,
			xAxisKey: chart.xAxisKey,
			series: chart.series,
			chartType: chart.chartType,
			yAxisMin: chart.yAxisMin,
			yAxisMax: chart.yAxisMax,
			hideTotal: chart.hideTotal,
		});
		return (
			<div style={{ margin: '16px 0' }}>
				<div
					className='nao-chart'
					style={{ textAlign: 'center', position: 'relative' }}
					data-chart={chartData}
					dangerouslySetInnerHTML={{ __html: svg }}
				/>
				{showLegend && <ChartLegend series={chart.series} />}
			</div>
		);
	} catch {
		return <Placeholder label={chart.title || 'Chart'} message='Could not render chart' />;
	}
}

/**
 * Pivots a breakdown into one series per value, then resolves the configured keys against
 * the actual row keys: a re-executed query may change column casing (e.g. Snowflake
 * uppercases unquoted identifiers, DuckDB preserves them as written).
 */
function resolveChartData(
	chart: ParsedChartBlock,
	queryRows: Record<string, unknown>[],
): { chart: ParsedChartBlock; rows: Record<string, unknown>[] } {
	const { rows, series } = applyBreakdown({ ...chart, rows: queryRows });
	return {
		rows,
		chart: {
			...chart,
			xAxisKey: resolveDataKey(rows, chart.xAxisKey),
			series: series.map((s) => ({ ...s, data_key: resolveDataKey(rows, s.data_key) })),
			breakdownKey: undefined,
		},
	};
}

function EmailChart({
	chart,
	rows,
	isPie,
	dateFormat,
	palette,
	sink,
}: {
	chart: ParsedChartBlock;
	rows: Record<string, unknown>[];
	isPie: boolean;
	dateFormat: DateFormatSettings;
	palette: StoryExportPalette;
	sink: EmailImageSink;
}) {
	try {
		const png = generateChartImage({
			config: toChartConfig(chart),
			data: rows,
			width: CHART_WIDTH,
			height: resolveStoryChartHeight(chart, rows.length),
			margin: { top: 0, right: 0, bottom: 0, left: 0 },
			includeLegend: isPie,
			dateFormat,
			palette,
		});
		const cid = sink.add(png);
		return (
			<div style={{ margin: '16px 0' }}>
				<img
					src={`cid:${cid}`}
					alt={chart.title || 'Chart'}
					style={{ display: 'block', width: '100%', maxWidth: CHART_WIDTH, height: 'auto' }}
				/>
				{!isPie && chart.showLegend !== false && <ChartLegend series={chart.series} />}
			</div>
		);
	} catch {
		return <Placeholder label={chart.title || 'Chart'} message='Could not render chart' />;
	}
}

function ChartLegend({ series }: { series: ParsedChartBlock['series'] }) {
	const dateFormat = useContext(DateFormatContext);
	const palette = useContext(PaletteContext);
	return (
		<div
			style={{
				display: 'flex',
				flexWrap: 'wrap',
				alignItems: 'center',
				justifyContent: 'center',
				gap: '6px 16px',
				padding: '12px 16px 0',
			}}
		>
			{series.map((s, i) => {
				const color = s.color || exportSeriesColor(palette, i);
				return (
					<div
						key={s.data_key}
						style={{ display: 'flex', alignItems: 'center', gap: 6, color: palette.muted, fontSize: 12 }}
					>
						<div style={{ width: 8, height: 8, borderRadius: 2, flexShrink: 0, background: color }} />
						<span style={{ overflowWrap: 'anywhere' }}>{s.label || labelize(s.data_key, dateFormat)}</span>
					</div>
				);
			})}
		</div>
	);
}

function KpiCards({ values }: { values: KpiCardValue[] }) {
	const palette = useContext(PaletteContext);
	return (
		<div
			style={{
				display: 'flex',
				flexWrap: 'wrap',
				gap: 16,
				margin: '16px 0',
				width: '100%',
				justifyContent: 'flex-start',
			}}
		>
			{values.map(({ dataKey, label, value, comparison }) => {
				return (
					<div key={dataKey} style={{ minWidth: 160 }}>
						<div style={{ fontSize: 18, letterSpacing: '0.025em', color: palette.body }}>{label}</div>
						<div
							style={{
								fontSize: 30,
								fontWeight: 500,
								color: palette.heading,
								fontFamily: palette.headingFont,
								fontVariantNumeric: 'tabular-nums',
							}}
						>
							{value}
						</div>
						{comparison &&
							(() => {
								const showArrow = comparison.colored && comparison.direction !== 'flat';
								const color = showArrow
									? comparison.direction === 'up'
										? '#16a34a'
										: '#dc2626'
									: palette.muted;
								return (
									<div
										style={{
											marginTop: 6,
											display: 'flex',
											alignItems: 'center',
											gap: 6,
											fontSize: 14,
											color,
											whiteSpace: 'nowrap',
										}}
									>
										{showArrow && (
											<svg
												width='10'
												height='10'
												viewBox='0 0 14 12'
												fill='currentColor'
												stroke='currentColor'
												strokeWidth='1.6'
												strokeLinejoin='round'
												style={{ flexShrink: 0 }}
											>
												<path
													d={
														comparison.direction === 'up'
															? 'M7 2.5 12 10 2 10Z'
															: 'M2 2.5 12 2.5 7 10Z'
													}
												/>
											</svg>
										)}
										<span style={{ fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>
											{comparison.valueText}
										</span>
										<span style={{ fontWeight: 400 }}>vs. {comparison.periodLabel}</span>
									</div>
								);
							})()}
					</div>
				);
			})}
		</div>
	);
}

function TableBlock({ table, queryData }: { table: ParsedTableBlock; queryData: QueryDataMap | null }) {
	const palette = useContext(PaletteContext);
	const qd = queryData?.[table.queryId];
	if (!qd?.data.length) {
		return <Placeholder label={table.title || 'Table'} message={emptyBlockMessage(qd)} />;
	}

	const { columns, rows: allRows } = selectTableData(table, qd.columns, qd.data as Record<string, unknown>[]);
	const truncated = allRows.length > MAX_TABLE_ROWS;
	const rows = truncated ? allRows.slice(0, MAX_TABLE_ROWS) : allRows;
	const numericCols = new Set(columns.filter((c) => isNumericColumn(allRows, c)));
	const cellBackground = createCellBackgroundResolver(allRows, table.conditionalFormats);

	const thStyle = (col: string): React.CSSProperties => ({
		padding: '8px 12px',
		textAlign: numericCols.has(col) ? 'right' : 'left',
		fontWeight: 500,
		whiteSpace: 'nowrap',
		color: palette.tableHeaderText,
		borderBottom: `${palette.tableHeaderRuleWidth}px solid ${palette.tableBorder}`,
	});

	const tdStyle = (col: string): React.CSSProperties => ({
		padding: '4px 12px',
		textAlign: numericCols.has(col) ? 'right' : 'left',
		fontVariantNumeric: numericCols.has(col) ? 'tabular-nums' : undefined,
		fontFamily: 'source-code-pro,Menlo,Monaco,Consolas,monospace',
		fontSize: 11,
		lineHeight: '20px',
		whiteSpace: 'nowrap',
	});

	const rowCount = truncated
		? `${allRows.length} rows (showing ${MAX_TABLE_ROWS}, +${allRows.length - MAX_TABLE_ROWS} more)`
		: `${allRows.length} rows`;

	return (
		<div style={{ margin: '8px 0' }}>
			{table.title && <div style={{ fontSize: 14, fontWeight: 500, marginBottom: 8 }}>{table.title}</div>}
			<div
				style={{
					overflow: 'auto',
					borderRadius: 8,
					border: `${palette.tableFrameWidth}px solid ${palette.tableFrame}`,
					background: palette.tableBackground,
				}}
			>
				<table style={{ width: '100%', borderCollapse: 'collapse', borderSpacing: 0, fontSize: 12 }}>
					<thead style={{ background: palette.tableHeaderBackground }}>
						<tr>
							{columns.map((col) => (
								<th key={col} style={thStyle(col)}>
									{getColumnLabel(col, table.columnLabels) ?? formatColumnLabel(col)}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{rows.map((row, i) => (
							<tr key={i} style={{ borderBottom: `1px solid ${palette.tableDivider}` }}>
								{columns.map((col) => (
									<td
										key={col}
										style={{ ...tdStyle(col), background: cellBackground?.(col, row[col]) }}
									>
										<CellValue value={row[col]} />
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</div>
			<div style={{ textAlign: 'right', padding: '4px 8px', fontSize: 14, color: palette.muted }}>{rowCount}</div>
		</div>
	);
}

function MapBlock({ map, queryData }: { map: ParsedMapBlock; queryData: QueryDataMap | null }) {
	const dateFormat = useContext(DateFormatContext);
	if (map.missingAttributes) {
		return <Placeholder label={map.title || 'Map'} message={incompleteMapMessage(map)} />;
	}
	const query = queryData?.[map.queryId];
	const rows = query?.data as Record<string, unknown>[] | undefined;
	if (!rows?.length) {
		return <Placeholder label={map.title || 'Map'} message={emptyBlockMessage(query)} />;
	}

	const config = resolveMapConfig(rows, mapBlockToInput(map));
	if (config.map_type === 'choropleth') {
		return <ChoroplethMapBlock map={map} config={config} rows={rows} dateFormat={dateFormat} />;
	}
	if (config.map_type === 'lines') {
		return <LineMapBlock map={map} config={config} rows={rows} dateFormat={dateFormat} />;
	}
	return <PointMapBlock map={map} config={config} rows={rows} dateFormat={dateFormat} />;
}

function LineMapBlock({
	map,
	config,
	rows,
	dateFormat,
}: {
	map: ParsedMapBlock;
	config: displayMap.Input;
	rows: Record<string, unknown>[];
	dateFormat: DateFormatSettings;
}) {
	const inlinedBoundaries = useContext(InlinedBoundariesContext);
	const staticMaps = useContext(StaticMapsContext);
	const lines = visibleMapLines(buildMapLines(rows, config));
	if (lines.length === 0) {
		return <Placeholder label={map.title || 'Map'} message='No valid lines' />;
	}

	const payload = buildLinePayload(lines, config, dateFormat);
	const legend =
		payload.legend.length > 0 ? (
			<LineWidthLegendOverlay color={payload.color} items={payload.legend} title={payload.legendTitle} />
		) : null;
	if (staticMaps) {
		return <StaticLineMap map={map} payload={payload} inlinedBoundaries={inlinedBoundaries} legend={legend} />;
	}
	return <MapShell title={map.title} payload={payload} legend={legend} />;
}

function StaticLineMap({
	map,
	payload,
	inlinedBoundaries,
	legend,
}: {
	map: ParsedMapBlock;
	payload: LinePayload;
	inlinedBoundaries: InlinedBoundaries;
	legend: React.ReactNode;
}) {
	const emailSink = useContext(EmailImageSinkContext);
	const basemap = useContext(BasemapContext).get(mapBasemapKey(map));
	const world = basemap
		? undefined
		: (inlinedBoundaries.get(WORLD_BACKDROP_KEY)?.geojson as MapFeatureCollection | undefined);
	const svg = buildLinesSvg({
		lines: payload.lines.map((line) => ({ ...line, tip: toMapTip(line.label, line.rows) })),
		backdrop: world?.features.map((feature) => feature.geometry),
	});
	if (!svg) {
		return <Placeholder label={map.title || 'Map'} message='Could not render map' />;
	}
	if (emailSink) {
		const stroke = escapeSvgAttr(payload.color);
		const casings = svg.lines
			.map(
				(line) =>
					`<path d="${line.d}" fill="none" stroke="#ffffff" stroke-width="${line.width + LINE_CASING_EXTRA_WIDTH}" stroke-opacity="${LINE_CASING_OPACITY}" stroke-linecap="round" stroke-linejoin="round"/>`,
			)
			.join('');
		const strokes = svg.lines
			.map(
				(line) =>
					`<path d="${line.d}" fill="none" stroke="${stroke}" stroke-width="${line.width}" stroke-opacity="${payload.opacity}" stroke-linecap="round" stroke-linejoin="round"/>`,
			)
			.join('');
		const endpoints = svg.endpoints
			.map(
				(endpoint) =>
					`<circle cx="${endpoint.cx}" cy="${endpoint.cy}" r="${endpoint.r}" fill="#ffffff" stroke="${stroke}" stroke-width="${LINE_ENDPOINT_STROKE_WIDTH}"/>`,
			)
			.join('');
		const arrows = svg.lines
			.map((line) =>
				line.arrows
					? `<path d="${line.arrows}" fill="none" stroke="#ffffff" stroke-width="${LINE_ARROW_HALO_WIDTH * 2}" stroke-opacity="${LINE_CASING_OPACITY}" stroke-linejoin="round"/>` +
						`<path d="${line.arrows}" fill="${stroke}" fill-opacity="${payload.opacity}"/>`
					: '',
			)
			.join('');
		const shapes = `${casings}${strokes}${endpoints}${arrows}`;
		return (
			<EmailMapImage
				title={map.title}
				svg={buildStaticMapSvg(svg.viewBox, svg.backdrop, basemap, shapes)}
				sink={emailSink}
			/>
		);
	}
	const leafletPayload: LeafletPayload = {
		type: 'lines',
		color: payload.color,
		opacity: payload.opacity,
		lines: payload.lines,
		endpoints: payload.endpoints,
	};
	return (
		<StaticMapShell
			title={map.title}
			viewBox={svg.viewBox}
			backdrop={svg.backdrop}
			basemap={basemap}
			legend={legend}
			leafletPayload={leafletPayload}
		>
			{svg.lines.map((line, index) => (
				<path
					key={`casing-${index}`}
					d={line.d}
					fill='none'
					stroke='#ffffff'
					strokeWidth={line.width + LINE_CASING_EXTRA_WIDTH}
					strokeOpacity={LINE_CASING_OPACITY}
					strokeLinecap='round'
					strokeLinejoin='round'
					pointerEvents='none'
				/>
			))}
			{svg.lines.map((line, index) => (
				<g key={`line-${index}`} data-tip={line.tip ? JSON.stringify(line.tip) : undefined}>
					<path
						d={line.d}
						fill='none'
						stroke={payload.color}
						strokeWidth={line.width}
						strokeOpacity={payload.opacity}
						strokeLinecap='round'
						strokeLinejoin='round'
					/>
				</g>
			))}
			{svg.endpoints.map((endpoint, index) => (
				<circle
					key={`endpoint-${index}`}
					cx={endpoint.cx}
					cy={endpoint.cy}
					r={endpoint.r}
					fill='#ffffff'
					stroke={payload.color}
					strokeWidth={LINE_ENDPOINT_STROKE_WIDTH}
					pointerEvents='none'
				/>
			))}
			{svg.lines.map(
				(line, index) =>
					line.arrows && (
						<g key={`arrow-${index}`} pointerEvents='none'>
							<path
								d={line.arrows}
								fill='none'
								stroke='#ffffff'
								strokeWidth={LINE_ARROW_HALO_WIDTH * 2}
								strokeOpacity={LINE_CASING_OPACITY}
								strokeLinejoin='round'
							/>
							<path d={line.arrows} fill={payload.color} fillOpacity={payload.opacity} />
						</g>
					),
			)}
		</StaticMapShell>
	);
}

function PointMapBlock({
	map,
	config,
	rows,
	dateFormat,
}: {
	map: ParsedMapBlock;
	config: displayMap.Input;
	rows: Record<string, unknown>[];
	dateFormat: DateFormatSettings;
}) {
	if (config.latitude_key === config.longitude_key) {
		return <Placeholder label={map.title || 'Map'} message='Could not render map' />;
	}

	const inlinedBoundaries = useContext(InlinedBoundariesContext);
	const staticMaps = useContext(StaticMapsContext);
	const points = buildMapPoints(rows, config).slice(0, MAX_MAP_POINTS);
	if (points.length === 0) {
		return <Placeholder label={map.title || 'Map'} message='No valid coordinates' />;
	}

	const payload = buildPointPayload(points, config, dateFormat);
	const legend =
		config.map_type === 'scatter_bubble' && payload.sizeDomain ? (
			<BubbleLegendOverlay
				color={payload.color}
				domain={payload.sizeDomain}
				maxRadius={config.radius ?? BUBBLE_MAX_RADIUS}
			/>
		) : null;
	if (staticMaps) {
		return <StaticPointMap map={map} payload={payload} inlinedBoundaries={inlinedBoundaries} legend={legend} />;
	}
	return <MapShell title={map.title} payload={payload} legend={legend} />;
}

function StaticPointMap({
	map,
	payload,
	inlinedBoundaries,
	legend,
}: {
	map: ParsedMapBlock;
	payload: PointPayload;
	inlinedBoundaries: InlinedBoundaries;
	legend: React.ReactNode;
}) {
	const emailSink = useContext(EmailImageSinkContext);
	const basemap = useContext(BasemapContext).get(mapBasemapKey(map));
	const world = basemap
		? undefined
		: (inlinedBoundaries.get(WORLD_BACKDROP_KEY)?.geojson as MapFeatureCollection | undefined);
	const backdrop = world?.features.map((feature) => feature.geometry);
	const svg = buildPointsSvg({
		points: payload.points.map((point) => ({
			lng: point.lng,
			lat: point.lat,
			radius: point.radius ?? payload.radius,
			tip: toMapTip(point.label, point.rows),
		})),
		backdrop,
	});
	if (!svg) {
		return <Placeholder label={map.title || 'Map'} message='Could not render map' />;
	}
	if (emailSink) {
		const circleFill = escapeSvgAttr(payload.color);
		const shapes = svg.circles
			.map(
				(circle) =>
					`<circle cx="${circle.cx}" cy="${circle.cy}" r="${circle.r}" fill="${circleFill}" fill-opacity="0.9" stroke="#ffffff" stroke-width="0.75"/>`,
			)
			.join('');
		return (
			<EmailMapImage
				title={map.title}
				svg={buildStaticMapSvg(svg.viewBox, svg.backdrop, basemap, shapes)}
				sink={emailSink}
			/>
		);
	}
	const leafletPayload: LeafletPayload = {
		type: 'points',
		color: payload.color,
		points: payload.points.map((point) => ({
			lng: point.lng,
			lat: point.lat,
			radius: point.radius ?? payload.radius,
			label: point.label,
			rows: point.rows,
		})),
	};
	return (
		<StaticMapShell
			title={map.title}
			viewBox={svg.viewBox}
			backdrop={svg.backdrop}
			basemap={basemap}
			legend={legend}
			leafletPayload={leafletPayload}
		>
			{svg.circles.map((circle, index) => (
				<circle
					key={index}
					cx={circle.cx}
					cy={circle.cy}
					r={circle.r}
					fill={payload.color}
					fillOpacity={0.9}
					stroke='#ffffff'
					strokeWidth={0.75}
					data-tip={circle.tip ? JSON.stringify(circle.tip) : undefined}
				/>
			))}
		</StaticMapShell>
	);
}

interface LeafletChoroplethRegion {
	geometry: MapGeometry;
	fill: string;
	label?: string;
	rows?: [string, string][];
}

interface LeafletPoint {
	lng: number;
	lat: number;
	radius: number;
	label?: string;
	rows?: [string, string][];
}

interface LeafletPayload {
	type: displayMap.MapType;
	color: string;
	opacity?: number;
	regions?: LeafletChoroplethRegion[];
	points?: LeafletPoint[];
	lines?: LinePayloadLine[];
	endpoints?: LineEndpoint[];
}

function toMapTip(label?: string, rows?: [string, string][]): MapTip | undefined {
	if ((label == null || label === '') && (!rows || rows.length === 0)) {
		return undefined;
	}
	return { ...(label != null && label !== '' && { label }), ...(rows && rows.length > 0 && { rows }) };
}

interface ResolvedChoroplethRegion {
	geometry: MapGeometry;
	source: ChoroplethPayload['regions'][number];
}

function resolveChoroplethGeometries(payload: ChoroplethPayload): ResolvedChoroplethRegion[] {
	const geojson = payload.inlineGeoJson as MapFeatureCollection | undefined;
	const index = geojson ? indexBoundaries(geojson, payload.joinProps ?? undefined) : null;
	const resolved: ResolvedChoroplethRegion[] = [];
	for (const region of payload.regions) {
		const geometry =
			region.geometry ?? (index && region.region ? index.get(normalizeRegionId(region.region) ?? '') : undefined);
		if (!geometry) {
			continue;
		}
		resolved.push({ geometry, source: region });
	}
	return resolved;
}

/** Assembles a standalone, self-contained SVG (basemap tiles, land backdrop, shapes) for rasterising. */
function buildStaticMapSvg(viewBox: string, backdrop: string[], basemap: Basemap | undefined, shapes: string): string {
	const [, , width, height] = viewBox.split(/\s+/).map(Number);
	const tiles = (basemap?.tiles ?? [])
		.map(
			(tile) =>
				`<image href="${escapeSvgAttr(tile.href)}" x="${tile.x}" y="${tile.y}" width="${tile.size}" height="${tile.size}" preserveAspectRatio="none"/>`,
		)
		.join('');
	const backdropPaths = backdrop
		.map((path) => `<path d="${path}" fill="#d8dee8" stroke="#eef1f5" stroke-width="0.5" fill-rule="evenodd"/>`)
		.join('');
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}"><rect width="${width}" height="${height}" fill="#eef1f5"/>${tiles}${backdropPaths}${shapes}</svg>`;
}

function escapeSvgAttr(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

function EmailMapImage({ title, svg, sink }: { title: string | undefined; svg: string; sink: EmailImageSink }) {
	const palette = useContext(PaletteContext);
	const cid = sink.add(svgToPng(svg));
	return (
		<div style={{ margin: '16px 0' }}>
			{title && <div style={{ fontSize: 14, fontWeight: 500, marginBottom: 8 }}>{title}</div>}
			<img
				src={`cid:${cid}`}
				alt={title || 'Map'}
				style={{
					display: 'block',
					width: '100%',
					maxWidth: VIEW_WIDTH,
					height: 'auto',
					borderRadius: 8,
					border: `1px solid ${palette.border}`,
				}}
			/>
		</div>
	);
}

function StaticMapShell({
	title,
	viewBox,
	backdrop,
	basemap,
	legend,
	leafletPayload,
	children,
}: {
	title?: string;
	viewBox: string;
	backdrop: string[];
	basemap?: Basemap;
	legend: React.ReactNode;
	leafletPayload: LeafletPayload;
	children: React.ReactNode;
}) {
	const palette = useContext(PaletteContext);
	return (
		<div style={{ margin: '16px 0' }}>
			{title && <div style={{ fontSize: 14, fontWeight: 500, marginBottom: 8 }}>{title}</div>}
			<div
				className='nao-map'
				data-leaflet={JSON.stringify(leafletPayload)}
				style={{
					position: 'relative',
					width: '100%',
					height: MAP_HEIGHT,
					borderRadius: 8,
					overflow: 'hidden',
					border: `1px solid ${palette.border}`,
				}}
			>
				<div className='nao-map-fallback' style={{ width: '100%', height: '100%' }}>
					<svg
						viewBox={viewBox}
						width='100%'
						height='100%'
						preserveAspectRatio='xMidYMid meet'
						style={{ display: 'block', background: '#eef1f5' }}
					>
						{basemap?.tiles.map((tile, index) => (
							<image
								key={`tile-${index}`}
								href={tile.href}
								x={tile.x}
								y={tile.y}
								width={tile.size}
								height={tile.size}
								preserveAspectRatio='none'
							/>
						))}
						{backdrop.map((path, index) => (
							<path
								key={index}
								d={path}
								fill='#d8dee8'
								stroke='#eef1f5'
								strokeWidth={0.5}
								fillRule='evenodd'
							/>
						))}
						{children}
					</svg>
					{basemap && <div className='nao-map-attribution'>{basemap.attribution}</div>}
				</div>
				{legend}
			</div>
		</div>
	);
}

function ChoroplethMapBlock({
	map,
	config,
	rows,
	dateFormat,
}: {
	map: ParsedMapBlock;
	config: displayMap.Input;
	rows: Record<string, unknown>[];
	dateFormat: DateFormatSettings;
}) {
	const hasBoundary =
		!!config.geometry_key ||
		(!!config.boundaries_url && !!config.region_key) ||
		(!!config.region_boundaries && !!config.region_key);
	if (!config.value_key || !hasBoundary) {
		return <Placeholder label={map.title || 'Map'} message='Could not render map' />;
	}

	const inlinedBoundaries = useContext(InlinedBoundariesContext);
	const staticMaps = useContext(StaticMapsContext);
	const payload = buildChoroplethPayload(config, rows, dateFormat, inlinedBoundaries);
	if (payload.regions.length === 0) {
		return <Placeholder label={map.title || 'Map'} message='No regions to shade' />;
	}
	const legend = payload.legend ? <ChoroplethLegendOverlay color={payload.color} legend={payload.legend} /> : null;
	if (staticMaps) {
		return <StaticChoroplethMap map={map} payload={payload} legend={legend} />;
	}
	return <MapShell title={map.title} payload={payload} legend={legend} />;
}

function StaticChoroplethMap({
	map,
	payload,
	legend,
}: {
	map: ParsedMapBlock;
	payload: ChoroplethPayload;
	legend: React.ReactNode;
}) {
	const emailSink = useContext(EmailImageSinkContext);
	const basemap = useContext(BasemapContext).get(mapBasemapKey(map));
	const resolved = resolveChoroplethGeometries(payload);
	const regions = resolved.map(({ geometry, source }) => ({
		geometry,
		fill: source.dot ?? payload.color,
		tip: toMapTip(source.label, source.rows),
	}));
	const leafletRegions: LeafletChoroplethRegion[] = resolved.map(({ geometry, source }) => ({
		geometry: simplifyGeometry(geometry),
		fill: source.dot ?? payload.color,
		label: source.label,
		rows: source.rows,
	}));
	const geojson = payload.inlineGeoJson as MapFeatureCollection | undefined;
	const backdrop = basemap ? undefined : geojson?.features.map((feature) => feature.geometry);
	const svg = buildChoroplethSvg({ regions, backdrop });
	if (!svg) {
		return <Placeholder label={map.title || 'Map'} message='Could not render map' />;
	}
	if (emailSink) {
		const shapes = svg.regions
			.map(
				(region) =>
					`<path d="${region.d}" fill="${escapeSvgAttr(region.fill)}" stroke="#ffffff" stroke-width="0.4" stroke-opacity="0.6" fill-rule="evenodd"/>`,
			)
			.join('');
		return (
			<EmailMapImage
				title={map.title}
				svg={buildStaticMapSvg(svg.viewBox, svg.backdrop, basemap, shapes)}
				sink={emailSink}
			/>
		);
	}
	const leafletPayload: LeafletPayload = { type: 'choropleth', color: payload.color, regions: leafletRegions };
	return (
		<StaticMapShell
			title={map.title}
			viewBox={svg.viewBox}
			backdrop={svg.backdrop}
			basemap={basemap}
			legend={legend}
			leafletPayload={leafletPayload}
		>
			{svg.regions.map((region, index) => (
				<path
					key={index}
					d={region.d}
					fill={region.fill}
					stroke='#ffffff'
					strokeWidth={0.4}
					strokeOpacity={0.6}
					fillRule='evenodd'
					data-tip={region.tip ? JSON.stringify(region.tip) : undefined}
				/>
			))}
		</StaticMapShell>
	);
}

function MapShell({
	title,
	payload,
	legend,
}: {
	title?: string;
	payload: PointPayload | ChoroplethPayload | LinePayload;
	legend: React.ReactNode;
}) {
	const palette = useContext(PaletteContext);
	return (
		<div style={{ margin: '16px 0' }}>
			{title && <div style={{ fontSize: 14, fontWeight: 500, marginBottom: 8 }}>{title}</div>}
			<div style={{ position: 'relative', width: '100%', height: MAP_HEIGHT }}>
				<div
					className='nao-map'
					data-map={JSON.stringify(payload)}
					style={{
						width: '100%',
						height: '100%',
						borderRadius: 8,
						overflow: 'hidden',
						border: `1px solid ${palette.border}`,
						background: '#eef1f5',
					}}
				/>
				{legend}
			</div>
		</div>
	);
}

interface PointPayload {
	type: displayMap.MapType;
	color: string;
	radius: number;
	sizeDomain: NumericDomain | null;
	points: { lng: number; lat: number; radius?: number; label?: string; rows?: [string, string][] }[];
}

interface ChoroplethPayload {
	type: 'choropleth';
	color: string;
	legend: ChoroplethLegendModel | null;
	fillOpacity: number | unknown[];
	boundaryUrl: string | null;
	joinProps: string[] | null;
	inlineGeoJson?: unknown;
	regions: {
		value: number;
		region?: string;
		geometry?: MapGeometry;
		label?: string;
		rows?: [string, string][];
		dot?: string;
	}[];
}

interface LinePayloadLine {
	paths: LngLat[][];
	width: number;
	arrows: LineArrow[];
	label?: string;
	rows?: [string, string][];
}

export interface LinePayload {
	type: 'lines';
	color: string;
	opacity: number;
	legend: LineWidthLegendItem[];
	legendTitle?: string;
	bounds: [[number, number], [number, number]] | null;
	lines: LinePayloadLine[];
	endpoints: LineEndpoint[];
}

/** The `data-map` payload `renderMapScript` draws for a lines map, also used by the headless PNG renderer. */
export function buildLinePayload(
	lines: MapLine[],
	config: displayMap.Input,
	dateFormat: DateFormatSettings,
): LinePayload {
	const tooltipKeys = lineTooltipKeys(config);
	const bounds = mapLinesBounds(lines);
	const legendTitle = config.width_key ? labelize(config.width_key, dateFormat) : undefined;
	return {
		type: 'lines',
		color: config.color?.trim() || DEFAULT_MARKER_COLOR,
		opacity: LINE_OPACITY,
		legend: lineWidthLegend(lines),
		...(legendTitle && { legendTitle }),
		bounds: bounds
			? [
					[bounds.west, bounds.south],
					[bounds.east, bounds.north],
				]
			: null,
		lines: lines.map((line) => ({
			paths: line.paths,
			width: line.width,
			arrows: line.arrows,
			...lineTooltip(line.row, config.label_key, tooltipKeys, dateFormat),
		})),
		endpoints: lineEndpoints(lines),
	};
}

function lineTooltip(
	row: Record<string, unknown>,
	labelKey: string | undefined,
	tooltipKeys: string[],
	dateFormat: DateFormatSettings,
): Pick<LinePayloadLine, 'label' | 'rows'> {
	const label = labelKey && row[labelKey] != null ? formatCellValue(row[labelKey], dateFormat) : undefined;
	const rows = tooltipKeys
		.filter((key) => row[key] != null)
		.map((key): [string, string] => [labelize(key, dateFormat), formatCellValue(row[key], dateFormat)]);
	return { ...(label !== undefined && { label }), ...(rows.length > 0 && { rows }) };
}

function buildPointPayload(points: MapPoint[], config: displayMap.Input, dateFormat: DateFormatSettings): PointPayload {
	const labelKey = config.label_key;
	const isBubble = config.map_type === 'scatter_bubble';
	const tooltipKeys = pointTooltipKeys(config);
	const sizeDomain =
		isBubble && config.size_key
			? numericDomain(points.map((point) => parseNumericValue(point.row[config.size_key ?? ''])))
			: null;
	const maxRadius = config.radius ?? BUBBLE_MAX_RADIUS;
	return {
		type: config.map_type,
		color: config.color?.trim() || DEFAULT_MARKER_COLOR,
		radius: config.radius ?? DEFAULT_MARKER_RADIUS,
		sizeDomain,
		points: points.map((point) => {
			const label =
				labelKey && point.row[labelKey] != null ? formatCellValue(point.row[labelKey], dateFormat) : undefined;
			const rows = tooltipKeys
				.filter((key) => point.row[key] != null)
				.map((key): [string, string] => [
					labelize(key, dateFormat),
					formatCellValue(point.row[key], dateFormat),
				]);
			const radius = isBubble
				? scaleBubbleRadius(parseNumericValue(point.row[config.size_key ?? '']), sizeDomain, maxRadius)
				: undefined;
			return { lng: point.longitude, lat: point.latitude, radius, label, rows: rows.length ? rows : undefined };
		}),
	};
}

function buildChoroplethPayload(
	config: displayMap.Input,
	rows: Record<string, unknown>[],
	dateFormat: DateFormatSettings,
	inlinedBoundaries?: InlinedBoundaries,
): ChoroplethPayload {
	const entries = buildChoroplethEntries(rows, config);
	const labelKey = config.label_key;
	const tooltipKeys = choroplethTooltipKeys(config);
	const regions: ChoroplethPayload['regions'] = [];
	for (const entry of entries) {
		if (entry.value === null || (entry.geometry === null && entry.region === null)) {
			continue;
		}
		const label =
			labelKey && entry.row[labelKey] != null
				? formatCellValue(entry.row[labelKey], dateFormat)
				: (entry.region ?? undefined);
		const tipRows = tooltipKeys
			.filter((key) => entry.row[key] != null)
			.map((key): [string, string] => [labelize(key, dateFormat), formatCellValue(entry.row[key], dateFormat)]);
		regions.push({
			value: entry.value,
			...(entry.geometry && { geometry: entry.geometry }),
			...(entry.region && { region: entry.region }),
			...(label != null && { label: String(label) }),
			...(tipRows.length && { rows: tipRows }),
		});
	}
	const color = config.color?.trim() || DEFAULT_MARKER_COLOR;
	const scale = buildChoroplethScale(entries, config.color_scale);
	for (const region of regions) {
		region.dot = withOpacity(color, choroplethOpacity(region.value, scale));
	}
	const regionBoundaries = config.region_boundaries;
	const inlinedByKey = regionBoundaries ? inlinedBoundaries?.get(regionBoundaries) : undefined;
	const inlinedByUrl = config.boundaries_url ? inlinedBoundaries?.get(config.boundaries_url) : undefined;

	let boundaryUrl: string | null = null;
	let joinProps: string[] | null = null;
	let inlineGeoJson: unknown = undefined;

	if (config.geometry_key) {
		// geometry comes from query rows — no boundary URL needed
	} else if (config.boundaries_url) {
		joinProps = config.boundaries_join_property ? [config.boundaries_join_property] : null;
		if (inlinedByUrl) {
			inlineGeoJson = inlinedByUrl.geojson;
		} else {
			boundaryUrl = config.boundaries_url;
		}
	} else if (regionBoundaries) {
		if (inlinedByKey) {
			inlineGeoJson = inlinedByKey.geojson;
			joinProps = inlinedByKey.joinProps;
		} else {
			boundaryUrl = builtinBoundaryUrl(regionBoundaries);
			joinProps = resolveBoundary(regionBoundaries)?.joinProps ?? null;
		}
	}

	return {
		type: 'choropleth',
		color,
		legend: scale && buildChoroplethLegend(scale),
		fillOpacity: choroplethOpacityExpression(scale),
		boundaryUrl,
		joinProps,
		...(inlineGeoJson !== undefined && { inlineGeoJson }),
		regions,
	};
}

function builtinBoundaryUrl(set: string): string {
	if (set === 'world_countries') {
		return process.env.NAO_STORY_MAP_BOUNDARIES_WORLD_URL || MAP_BOUNDARY_URLS.world_countries;
	}
	if (set === 'france_regions') {
		return process.env.NAO_STORY_MAP_BOUNDARIES_FRANCE_URL || MAP_BOUNDARY_URLS.france_regions;
	}
	return '';
}

function ChoroplethLegendOverlay({ color, legend }: { color: string; legend: ChoroplethLegendModel }) {
	if (legend.kind === 'classes') {
		return (
			<div style={{ ...LEGEND_BOX_STYLE, display: 'grid', gap: 2, color: '#6b7280' }}>
				{legend.classes.map((item) => (
					<div key={item.label} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
						<span
							style={{
								width: 10,
								height: 10,
								borderRadius: 2,
								background: withOpacity(color, item.opacity),
							}}
						/>
						<span>{item.label}</span>
					</div>
				))}
			</div>
		);
	}
	return (
		<div style={LEGEND_BOX_STYLE}>
			<div
				style={{
					height: 8,
					width: 96,
					borderRadius: 999,
					background: `linear-gradient(to right, ${withOpacity(color, CHOROPLETH_MIN_OPACITY)}, ${color})`,
				}}
			/>
			<div
				style={{
					position: 'relative',
					display: 'flex',
					justifyContent: 'space-between',
					marginTop: 4,
					color: '#6b7280',
				}}
			>
				{legend.ticks.map((tick) =>
					tick.align === 'center' ? (
						<span
							key={tick.position}
							style={{
								position: 'absolute',
								left: `${tick.position * 100}%`,
								transform: 'translateX(-50%)',
							}}
						>
							{tick.label}
						</span>
					) : (
						<span key={tick.position}>{tick.label}</span>
					),
				)}
			</div>
		</div>
	);
}

function BubbleLegendOverlay({
	color,
	domain,
	maxRadius,
}: {
	color: string;
	domain: NumericDomain;
	maxRadius: number;
}) {
	const size = maxRadius * 2;
	const values = bubbleLegendValues(domain);
	return (
		<div style={{ ...LEGEND_BOX_STYLE, display: 'flex', alignItems: 'flex-end', gap: 8 }}>
			{values.map((value, index) => {
				const radius = scaleBubbleRadius(value, domain, maxRadius);
				return (
					<div key={index} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
						<div style={{ height: size, display: 'flex', alignItems: 'flex-end' }}>
							<span
								style={{
									width: radius * 2,
									height: radius * 2,
									borderRadius: 999,
									background: withOpacity(color, 0.9),
								}}
							/>
						</div>
						<span style={{ color: '#6b7280' }}>{formatCompactNumber(value)}</span>
					</div>
				);
			})}
		</div>
	);
}

function LineWidthLegendOverlay({
	color,
	items,
	title,
}: {
	color: string;
	items: LineWidthLegendItem[];
	title?: string;
}) {
	return (
		<div style={{ ...LEGEND_BOX_STYLE, display: 'grid', gap: 4, color: '#6b7280' }}>
			{title && (
				<span
					style={{
						fontFamily: 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif',
						fontWeight: 500,
						color: '#111827',
						lineHeight: 1.2,
					}}
				>
					{title}
				</span>
			)}
			{items.map((item) => (
				<div key={item.label} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
					<span
						style={{
							width: 24,
							height: item.width,
							borderRadius: 999,
							background: withOpacity(color, LINE_OPACITY),
						}}
					/>
					<span>{item.label}</span>
				</div>
			))}
		</div>
	);
}

const LEGEND_BOX_STYLE: React.CSSProperties = {
	position: 'absolute',
	bottom: 8,
	left: 8,
	zIndex: 1000,
	background: 'rgba(255,255,255,0.9)',
	border: '1px solid rgba(0,0,0,0.08)',
	borderRadius: 6,
	padding: '6px 8px',
	fontSize: 10,
	fontFamily: 'ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace',
	fontVariantNumeric: 'tabular-nums',
};

function CellValue({ value }: { value: unknown }) {
	const dateFormat = useContext(DateFormatContext);
	const palette = useContext(PaletteContext);
	if (value === null || value === undefined) {
		return <span style={{ fontStyle: 'italic', color: palette.faint }}>NULL</span>;
	}
	return <>{formatCellValue(value, dateFormat)}</>;
}

function Placeholder({ label, message }: { label: string; message: string }) {
	const palette = useContext(PaletteContext);
	return (
		<div
			style={{
				margin: '16px 0',
				padding: 24,
				border: `1px dashed ${palette.strongBorder}`,
				borderRadius: 8,
				textAlign: 'center',
				color: palette.faint,
				fontSize: 13,
			}}
		>
			<div style={{ fontWeight: 500, marginBottom: 4 }}>{label}</div>
			{message}
		</div>
	);
}

function emptyBlockMessage(query: QueryDataMap[string] | undefined): string {
	return query ? 'No data to display' : 'Data unavailable';
}

function resolveStoryChartHeight(chart: ParsedChartBlock, rowCount: number): number {
	if (chart.height !== undefined) {
		return chart.height;
	}
	return (
		resolveHorizontalBarHeightLayout({
			chartType: chart.chartType,
			rowCount,
			defaultHeight: CHART_HEIGHT,
			maxViewportHeight: null,
		})?.contentHeight ?? CHART_HEIGHT
	);
}

function toChartConfig(chart: ParsedChartBlock) {
	return {
		chart_type: chart.chartType as ChartType,
		x_axis_key: chart.xAxisKey,
		x_axis_type: chart.xAxisType as displayChart.XAxisType | null,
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
		height: chart.height,
	};
}

function documentStyles(palette: StoryExportPalette): string {
	return `:root{${cssVariableDeclarations(palette.cssVariables)}}
@page{background:${palette.page}}
html{background:${palette.page}}
body{font-family:${palette.bodyFont};line-height:1.6;color:${palette.body};background:${palette.page};max-width:900px;margin:0 auto;padding:32px 24px}
h1{font-size:20px;font-weight:700;margin:0 0 24px;color:${palette.heading};font-family:${palette.headingFont}}
h2{font-size:20px;font-weight:600;margin:32px 0 12px;color:${palette.heading};font-family:${palette.headingFont}}
h3{font-size:18px;font-weight:600;margin:24px 0 8px;color:${palette.subheading};font-family:${palette.headingFont}}
p{margin:8px 0;font-size:14px}
ul,ol{padding-left:24px;margin:8px 0;font-size:14px}
li{margin:4px 0}
code{background:${palette.sunken};padding:2px 6px;border-radius:4px;font-size:12px;font-family:source-code-pro,Menlo,Monaco,Consolas,monospace}
pre{background:${palette.sunken};padding:16px;border-radius:8px;overflow-x:auto;font-size:12px;font-family:source-code-pro,Menlo,Monaco,Consolas,monospace}
blockquote{border-left:3px solid ${palette.strongBorder};padding-left:16px;margin:12px 0;color:${palette.muted}}
a{color:${palette.link}}
.nao-md table{width:100%;border-collapse:separate;border-spacing:0;margin:8px 0;font-size:12px;border:${palette.tableFrameWidth}px solid ${palette.tableFrame};border-radius:8px;overflow:hidden;background:${palette.tableBackground}}
.nao-md thead{background:${palette.tableHeaderBackground}}
.nao-md th{padding:8px 12px;text-align:left;font-weight:500;white-space:nowrap;color:${palette.tableHeaderText};border-bottom:${palette.tableHeaderRuleWidth}px solid ${palette.tableBorder}}
.nao-md td{padding:4px 12px;font-family:source-code-pro,Menlo,Monaco,Consolas,monospace;font-size:11px;line-height:20px;white-space:nowrap;border-bottom:1px solid ${palette.tableDivider}}
.nao-md tr:last-child td{border-bottom:none}
svg{max-width:100%;height:auto}
img{max-width:100%;height:auto;border-radius:4px;margin:8px 0}
.nao-map{position:relative}
.nao-map-canvas{position:absolute;inset:0;z-index:0}
.nao-map-fallback{position:absolute;inset:0}
.nao-map-fallback svg{cursor:grab}
.nao-map-fallback svg:active{cursor:grabbing}
.nao-map-fallback [data-tip]{cursor:pointer}
.nao-map-attribution{position:absolute;bottom:0;right:0;z-index:1000;background:rgba(255,255,255,0.7);color:#3a4756;font-size:9px;line-height:1.4;padding:1px 5px;border-top-left-radius:4px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}
.nao-map-zoom{position:absolute;top:8px;right:8px;z-index:1100;display:flex;flex-direction:column;border-radius:6px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.2);background:#fff}
.nao-map-zoom button{width:28px;height:28px;border:none;background:#fff;color:#333;font-size:18px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}
.nao-map-zoom button:hover{background:#f3f4f6}
.nao-map-zoom button+button{border-top:1px solid #e5e7eb}
.nao-map-svg-tip{position:absolute;top:0;left:0;pointer-events:none;z-index:1200;opacity:0;transition:opacity .12s}
.nao-map-svg-tip.visible{opacity:1}
.leaflet-tooltip.nao-map-ltip{background:transparent;border:none;box-shadow:none;padding:0;white-space:normal}
.leaflet-tooltip.nao-map-ltip:before{display:none}
.maplibregl-popup.map-tooltip{pointer-events:none}
.maplibregl-popup.map-tooltip .maplibregl-popup-content{padding:0;background:transparent;box-shadow:none;border-radius:0}
.maplibregl-popup.map-tooltip .maplibregl-popup-tip{display:none}
.nao-map-pop{display:grid;align-items:start;gap:6px;min-width:128px;background:${palette.popover};border:1px solid rgba(0,0,0,0.08);border-radius:8px;padding:6px 10px;font-size:12px;box-shadow:0 4px 16px rgba(0,0,0,.15);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}
.nao-map-pop-title{display:flex;align-items:center;gap:8px;font-weight:500;color:${palette.heading}}
.nao-map-pop-dot{width:10px;height:10px;border-radius:2px;flex-shrink:0}
.nao-map-pop-row{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;line-height:1.25}
.nao-map-pop-name{color:${palette.muted}}
.nao-map-pop-val{color:${palette.heading};font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-weight:500;font-variant-numeric:tabular-nums;text-align:right}
.nao-tooltip{position:absolute;pointer-events:none;background:${palette.popover};border:1px solid rgba(0,0,0,0.08);border-radius:8px;padding:6px 10px;font-size:12px;box-shadow:0 4px 16px rgba(0,0,0,.15);z-index:10;opacity:0;transition:opacity .15s;min-width:128px;display:grid;gap:6px}
.nao-tooltip.visible{opacity:1}
.nao-tooltip-label{font-weight:500;color:${palette.heading};text-align:left}
.nao-tooltip-rows{display:grid;gap:6px}
.nao-tooltip-row{display:flex;align-items:center;gap:8px;width:100%}
.nao-tooltip-swatch{width:10px;height:10px;border-radius:2px;flex-shrink:0}
.nao-tooltip-name{color:${palette.muted};flex:1;text-align:left}
.nao-tooltip-value{color:${palette.heading};font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-weight:500;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap;margin-left:auto}
.nao-tooltip-total{display:flex;align-items:center;gap:8px;width:100%;border-top:1px solid rgba(0,0,0,0.08);padding-top:6px;margin-top:2px}
.nao-tooltip-total .nao-tooltip-name{font-weight:500}
.nao-tooltip-total .nao-tooltip-value{font-weight:500}
@media print{body{padding:0;max-width:none}.nao-tooltip{display:none}.nao-chart{break-inside:avoid}.nao-map{break-inside:avoid}.maplibregl-ctrl{display:none!important}table{break-inside:avoid}div[style*="display:flex"]{break-inside:avoid}h1,h2,h3{break-after:avoid}svg{max-width:100%!important;height:auto!important}footer{break-inside:avoid}}
`;
}

function cssVariableDeclarations(cssVariables: Record<string, string>): string {
	return Object.entries(cssVariables)
		.map(([name, value]) => `${name}:${value}`)
		.join(';');
}

function renderTooltipScript(datePattern: string, seriesColors: string[]): string {
	// Inside a `<script>` block, an HTML parser will close the script tag on a
	// raw `</script>` regardless of JS string quoting. Escape `<` (and the
	// equally hazardous `--` / `]]>`) so a user-supplied custom pattern can
	// never inject markup.
	const escapedPattern = JSON.stringify(datePattern)
		.replace(/</g, '\\u003C')
		.replace(/>/g, '\\u003E')
		.replace(/&/g, '\\u0026')
		.replace(/\u2028/g, '\\u2028')
		.replace(/\u2029/g, '\\u2029');
	return TOOLTIP_SCRIPT_TEMPLATE.replace('__DATE_PATTERN__', escapedPattern).replace(
		'__PIE_COLORS__',
		JSON.stringify(seriesColors),
	);
}

export function renderMapScript(): string {
	return MAP_INIT_SCRIPT_TEMPLATE.replace('__MAP_STYLE_URL__', JSON.stringify(MAP_STYLE_URL))
		.replace('__MAPLIBRE_ESM_URL__', JSON.stringify(MAPLIBRE_ESM_URL))
		.replace('__MAPLIBRE_WORKER_URL__', JSON.stringify(MAPLIBRE_WORKER_URL))
		.replace('__LINE_ARROW_IMAGE__', JSON.stringify(lineArrowScriptImage()))
		.replace('__LINE_STYLE__', JSON.stringify(lineStyleScriptConstants()));
}

/** Shared line-rendering constants passed to the embedded MapLibre and Leaflet scripts so they stay in sync with the chat view. */
function lineStyleScriptConstants() {
	return {
		casingExtra: LINE_CASING_EXTRA_WIDTH,
		casingOpacity: LINE_CASING_OPACITY,
		endpointStroke: LINE_ENDPOINT_STROKE_WIDTH,
		arrowHalo: LINE_ARROW_HALO_WIDTH,
		arrowShape: LINE_ARROW_UNIT_SHAPE,
		dimOpacity: LINE_DIM_OPACITY,
		hoverExtra: LINE_HOVER_EXTRA_WIDTH,
	};
}

/** The SDF arrow as its alpha channel in base64: the script rebuilds the white RGBA image from it. */
function lineArrowScriptImage() {
	const image = lineArrowImage();
	const alpha = Buffer.from(image.data.filter((_, index) => index % 4 === 3));
	return {
		size: image.width,
		alpha: alpha.toString('base64'),
		pixelRatio: LINE_ARROW_IMAGE_PIXEL_RATIO,
		length: LINE_ARROW_IMAGE_LENGTH,
	};
}

function renderStaticMapScript(): string {
	return LEAFLET_MAP_SCRIPT_TEMPLATE.replace('__TILE_URL__', JSON.stringify(RASTER_TILE_URL))
		.replace('__TILE_ATTRIBUTION__', JSON.stringify(RASTER_TILE_ATTRIBUTION))
		.replace('__TILE_SUBDOMAINS__', JSON.stringify(RASTER_TILE_SUBDOMAINS))
		.replace('__TILE_MAX_ZOOM__', String(RASTER_TILE_MAX_ZOOM))
		.replace('__LINE_STYLE__', JSON.stringify(lineStyleScriptConstants()));
}

/**
 * Adds zoom (+/- buttons, drag-to-pan via the SVG viewBox) and hover tooltips to the inline SVG map.
 * Pure inline DOM/JS with no external dependencies, so it works even in sandboxes that block network
 * resources — this is the guaranteed-interactive layer that sits under the optional Leaflet upgrade.
 */
const STATIC_SVG_SCRIPT_TEMPLATE = `
(function(){
	function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
	function tipHtml(tip){
		if(!tip)return '';
		var parts=[];
		if(tip.label!=null&&tip.label!=='')parts.push('<div class="nao-map-pop-title">'+esc(tip.label)+'</div>');
		(tip.rows||[]).forEach(function(row){parts.push('<div class="nao-map-pop-row"><span class="nao-map-pop-name">'+esc(row[0])+'</span><span class="nao-map-pop-val">'+esc(row[1])+'</span></div>');});
		return parts.length?'<div class="nao-map-pop">'+parts.join('')+'</div>':'';
	}
	document.querySelectorAll('.nao-map-fallback').forEach(function(fallback){
		var svg=fallback.querySelector('svg');
		if(!svg)return;
		var container=fallback.closest('.nao-map')||fallback;
		var tip=document.createElement('div');
		tip.className='nao-map-svg-tip';
		container.appendChild(tip);
		function moveTip(e){
			var cr=container.getBoundingClientRect();
			var x=e.clientX-cr.left+14,y=e.clientY-cr.top+14;
			if(x+tip.offsetWidth>cr.width)x=e.clientX-cr.left-tip.offsetWidth-14;
			if(y+tip.offsetHeight>cr.height)y=e.clientY-cr.top-tip.offsetHeight-14;
			tip.style.left=Math.max(0,x)+'px';tip.style.top=Math.max(0,y)+'px';
		}
		function hideTip(){tip.classList.remove('visible');}
		svg.querySelectorAll('[data-tip]').forEach(function(el){
			var data;try{data=JSON.parse(el.getAttribute('data-tip'));}catch(err){return;}
			var html=tipHtml(data);
			if(!html)return;
			el.addEventListener('mouseenter',function(e){tip.innerHTML=html;tip.classList.add('visible');moveTip(e);});
			el.addEventListener('mousemove',moveTip);
			el.addEventListener('mouseleave',hideTip);
		});
		var base=(svg.getAttribute('viewBox')||'0 0 852 568').split(/\\s+/).map(Number);
		var baseX=base[0],baseY=base[1],baseW=base[2],baseH=base[3];
		var view={x:baseX,y:baseY,w:baseW,h:baseH};
		function apply(){svg.setAttribute('viewBox',view.x+' '+view.y+' '+view.w+' '+view.h);}
		function clamp(){
			if(view.w>baseW)view.w=baseW;
			if(view.h>baseH)view.h=baseH;
			if(view.x<baseX)view.x=baseX;
			if(view.y<baseY)view.y=baseY;
			if(view.x+view.w>baseX+baseW)view.x=baseX+baseW-view.w;
			if(view.y+view.h>baseY+baseH)view.y=baseY+baseH-view.h;
		}
		function zoom(factor){
			var cx=view.x+view.w/2,cy=view.y+view.h/2;
			var minW=baseW/32;
			var nw=Math.max(minW,Math.min(baseW,view.w/factor));
			var nh=nw*(baseH/baseW);
			view.w=nw;view.h=nh;view.x=cx-nw/2;view.y=cy-nh/2;clamp();apply();
		}
		var ctrl=document.createElement('div');
		ctrl.className='nao-map-zoom';
		var plus=document.createElement('button');plus.type='button';plus.textContent='+';plus.setAttribute('aria-label','Zoom in');
		var minus=document.createElement('button');minus.type='button';minus.textContent='\\u2212';minus.setAttribute('aria-label','Zoom out');
		ctrl.appendChild(plus);ctrl.appendChild(minus);fallback.appendChild(ctrl);
		plus.addEventListener('click',function(e){e.preventDefault();zoom(1.6);});
		minus.addEventListener('click',function(e){e.preventDefault();zoom(1/1.6);});
		var dragging=false,sx=0,sy=0,ox=0,oy=0;
		svg.addEventListener('mousedown',function(e){dragging=true;sx=e.clientX;sy=e.clientY;ox=view.x;oy=view.y;hideTip();});
		window.addEventListener('mousemove',function(e){
			if(!dragging)return;
			var rect=svg.getBoundingClientRect();
			if(!rect.width||!rect.height)return;
			view.x=ox-(e.clientX-sx)/rect.width*view.w;
			view.y=oy-(e.clientY-sy)/rect.height*view.h;
			clamp();apply();
		});
		window.addEventListener('mouseup',function(){dragging=false;});
	});
})();
`;

const LEAFLET_MAP_SCRIPT_TEMPLATE = `
(function(){
	if(typeof L==='undefined')return;
	var TILE_URL=__TILE_URL__,TILE_ATTRIBUTION=__TILE_ATTRIBUTION__,TILE_SUBDOMAINS=__TILE_SUBDOMAINS__,TILE_MAX_ZOOM=__TILE_MAX_ZOOM__,LINE_STYLE=__LINE_STYLE__;
	function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
	function tooltipHtml(label,rows){
		var parts=[];
		if(label!=null&&label!=='')parts.push('<div class="nao-map-pop-title">'+esc(label)+'</div>');
		(rows||[]).forEach(function(row){
			parts.push('<div class="nao-map-pop-row"><span class="nao-map-pop-name">'+esc(row[0])+'</span><span class="nao-map-pop-val">'+esc(row[1])+'</span></div>');
		});
		return parts.length?'<div class="nao-map-pop">'+parts.join('')+'</div>':'';
	}
	function bindTip(layer,label,rows){
		var html=tooltipHtml(label,rows);
		if(html)layer.bindTooltip(html,{sticky:true,direction:'top',className:'nao-map-ltip',opacity:1});
	}
	function arrowIcon(arrow,color,opacity){
		var ns='http://www.w3.org/2000/svg',pad=LINE_STYLE.arrowHalo*2,size=arrow.size,box=size+pad*2,c=box/2;
		var svg=document.createElementNS(ns,'svg');
		svg.setAttribute('width',box);svg.setAttribute('height',box);svg.setAttribute('viewBox','0 0 '+box+' '+box);
		svg.style.transform='rotate('+arrow.angle+'deg)';svg.style.display='block';
		var d='M'+LINE_STYLE.arrowShape.map(function(pt){return (c+pt[0]*size)+','+(c+pt[1]*size);}).join(' L')+' Z';
		var halo=document.createElementNS(ns,'path');
		halo.setAttribute('d',d);halo.setAttribute('fill','none');halo.setAttribute('stroke','#ffffff');halo.setAttribute('stroke-width',String(LINE_STYLE.arrowHalo*2));halo.setAttribute('stroke-opacity',String(LINE_STYLE.casingOpacity));halo.setAttribute('stroke-linejoin','round');
		var path=document.createElementNS(ns,'path');
		path.setAttribute('d',d);path.setAttribute('fill',color);path.setAttribute('fill-opacity',String(opacity));
		svg.appendChild(halo);svg.appendChild(path);
		return L.divIcon({className:'',html:svg,iconSize:[box,box],iconAnchor:[c,c]});
	}
	document.querySelectorAll('.nao-map[data-leaflet]').forEach(function(container){
		var cfg;try{cfg=JSON.parse(container.getAttribute('data-leaflet'));}catch(e){return;}
		var canvas=document.createElement('div');
		canvas.className='nao-map-canvas';
		container.insertBefore(canvas,container.firstChild);
		var map;
		try{map=L.map(canvas,{attributionControl:true,scrollWheelZoom:false,zoomControl:true});}catch(e){canvas.remove();return;}
		L.tileLayer(TILE_URL,{subdomains:TILE_SUBDOMAINS,attribution:TILE_ATTRIBUTION,maxZoom:TILE_MAX_ZOOM}).addTo(map);
		var layers=[];
		if(cfg.type==='choropleth'){
			(cfg.regions||[]).forEach(function(region){
				if(!region.geometry)return;
				var layer=L.geoJSON(region.geometry,{style:{color:'#ffffff',weight:0.8,opacity:0.7,fillColor:region.fill,fillOpacity:1}});
				bindTip(layer,region.label,region.rows);
				layer.addTo(map);layers.push(layer);
			});
		}else if(cfg.type==='lines'){
			(cfg.lines||[]).forEach(function(line){
				var latLngs=line.paths.map(function(path){return path.map(function(p){return [p[1],p[0]];});});
				L.polyline(latLngs,{color:'#ffffff',weight:line.width+LINE_STYLE.casingExtra,opacity:LINE_STYLE.casingOpacity,lineCap:'round',lineJoin:'round',interactive:false}).addTo(map);
			});
			(cfg.lines||[]).forEach(function(line){
				var latLngs=line.paths.map(function(path){return path.map(function(p){return [p[1],p[0]];});});
				var layer=L.polyline(latLngs,{color:cfg.color,weight:line.width,opacity:cfg.opacity,lineCap:'round',lineJoin:'round'});
				bindTip(layer,line.label,line.rows);
				layer.addTo(map);layers.push(layer);
			});
			(cfg.endpoints||[]).forEach(function(ep){
				L.circleMarker([ep.position[1],ep.position[0]],{radius:ep.radius,fillColor:'#ffffff',fillOpacity:1,color:cfg.color,weight:LINE_STYLE.endpointStroke,interactive:false}).addTo(map);
			});
			(cfg.lines||[]).forEach(function(line){
				(line.arrows||[]).forEach(function(arrow){
					L.marker([arrow.position[1],arrow.position[0]],{icon:arrowIcon(arrow,cfg.color,cfg.opacity),interactive:false,keyboard:false}).addTo(map);
				});
			});
		}else{
			(cfg.points||[]).forEach(function(point){
				var marker=L.circleMarker([point.lat,point.lng],{radius:point.radius||6,color:'#ffffff',weight:1,fillColor:cfg.color,fillOpacity:0.9});
				bindTip(marker,point.label,point.rows);
				marker.addTo(map);layers.push(marker);
			});
		}
		try{
			var bounds=L.featureGroup(layers).getBounds();
			if(bounds.isValid())map.fitBounds(bounds,{padding:[24,24],maxZoom:12});
			else map.setView([20,0],1);
		}catch(e){map.setView([20,0],1);}
		var fallback=container.querySelector('.nao-map-fallback');
		if(fallback)fallback.style.display='none';
		setTimeout(function(){try{map.invalidateSize();}catch(e){}},60);
	});
})();
`;

const TOOLTIP_SCRIPT_TEMPLATE = `
(function(){
	var PIE_COLORS=__PIE_COLORS__;
	var DATE_PATTERN=__DATE_PATTERN__;
	var MONTHS_LONG=['January','February','March','April','May','June','July','August','September','October','November','December'];
	var MONTHS_SHORT=MONTHS_LONG.map(function(m){return m.slice(0,3)});
	var WEEKDAYS_LONG=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
	var WEEKDAYS_SHORT=WEEKDAYS_LONG.map(function(w){return w.slice(0,3)});
	var TOKEN_REGEX=/YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|\\[([^\\]]*)\\]/g;
	function pad2(n){n=String(n);return n.length<2?'0'+n:n}
	function formatDate(d){
		var y=d.getUTCFullYear(),mi=d.getUTCMonth(),day=d.getUTCDate(),wi=d.getUTCDay();
		return DATE_PATTERN.replace(TOKEN_REGEX,function(token,literal){
			if(literal!==undefined)return literal;
			switch(token){
				case 'YYYY':return String(y).padStart(4,'0');
				case 'YY':return pad2(y%100);
				case 'MMMM':return MONTHS_LONG[mi];
				case 'MMM':return MONTHS_SHORT[mi];
				case 'MM':return pad2(mi+1);
				case 'M':return String(mi+1);
				case 'DD':return pad2(day);
				case 'D':return String(day);
				case 'dddd':return WEEKDAYS_LONG[wi];
				case 'ddd':return WEEKDAYS_SHORT[wi];
				default:return token;
			}
		});
	}
	function escHtml(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;')}
	function labelize(s){
		var str=String(s);
		if(/^\\d{4}-\\d{2}-\\d{2}/.test(str)){var d=new Date(str);if(!isNaN(d.getTime()))return escHtml(formatDate(d))}
		return escHtml(str.replace(/_/g,' ').replace(/(^|[^\\p{L}\\p{M}\\p{N}_])(\\p{L})/gu,function(m,sep,letter){return sep+letter.toUpperCase()}))
	}
	function formatCompact(v){var a=Math.abs(v);if(a>=1e9)return (v/1e9).toFixed(1).replace(/[.]0$/,'')+'B';if(a>=1e6)return (v/1e6).toFixed(1).replace(/[.]0$/,'')+'M';if(a>=1e4)return (v/1e3).toFixed(1).replace(/[.]0$/,'')+'K';return v.toLocaleString('en-US')}
	// Faithful port of d3-format's SI-prefix formatting so exported values match the chart.
	var SI_PREFIXES=['y','z','a','f','p','n','µ','m','','k','M','G','T','P','E','Z','Y'];
	var siPrefixExponent=0;
	function formatDecimalParts(x,p){
		var e=p?x.toExponential(p-1):x.toExponential();
		var i=e.indexOf('e');
		if(i<0)return null;
		var coefficient=e.slice(0,i);
		return [coefficient.length>1?coefficient[0]+coefficient.slice(2):coefficient,+e.slice(i+1)];
	}
	function formatPrefixAuto(x,p){
		var d=formatDecimalParts(x,p);
		if(!d)return x+'';
		var coefficient=d[0],exponent=d[1];
		siPrefixExponent=Math.max(-8,Math.min(8,Math.floor(exponent/3)))*3;
		var i=exponent-siPrefixExponent+1,n=coefficient.length;
		return i===n?coefficient:i>n?coefficient+new Array(i-n+1).join('0'):i>0?coefficient.slice(0,i)+'.'+coefficient.slice(i):'0.'+new Array(1-i).join('0')+formatDecimalParts(x,Math.max(0,p+i-1))[0];
	}
	function formatTrim(s){
		out:for(var n=s.length,i=1,i0=-1,i1;i<n;++i){
			switch(s[i]){
				case '.':i0=i1=i;break;
				case '0':if(i0===0)i0=i;i1=i;break;
				default:if(!+s[i])break out;if(i0>0)i0=0;break;
			}
		}
		return i0>0?s.slice(0,i0)+s.slice(i1+1):s;
	}
	function formatSi(v,precision,trim,compact){
		var p=precision===undefined?6:precision;
		p=Math.max(1,Math.min(21,p));
		var negative=v<0;
		var value=formatPrefixAuto(Math.abs(v),p);
		if(trim)value=formatTrim(value);
		var unit=SI_PREFIXES[8+siPrefixExponent/3];
		if(compact!=='si'){if(unit==='k')unit='K';if(unit==='G')unit='B'}
		return (negative?'-':'')+value+unit;
	}
	function formatD3Common(v,spec,compact){
		var fixed=/^(,)?(?:\\.([0-9]+))?f$/.exec(spec);
		if(fixed){
			var decimals=fixed[2]===undefined?6:Number(fixed[2]);
			return fixed[1]?v.toLocaleString('en-US',{minimumFractionDigits:decimals,maximumFractionDigits:decimals}):v.toFixed(decimals);
		}
		if(spec===',')return v.toLocaleString('en-US');
		var si=/^\\.?([0-9]+)?(~)?s$/.exec(spec);
		if(si)return formatSi(v,si[1]===undefined?undefined:Number(si[1]),si[2]==='~',compact);
		return formatCompact(v);
	}
	function formatSeriesVal(v,fmt){
		if(typeof v!=='number')return String(v!=null?v:'');
		var number=fmt&&fmt.d3_format?formatD3Common(v,fmt.d3_format,fmt.compact):formatCompact(v);
		var prefix=fmt&&fmt.prefix?String(fmt.prefix):'';
		var suffix=fmt&&fmt.suffix?String(fmt.suffix):'';
		if(prefix&&number.charAt(0)==='-')number='-'+prefix+number.slice(1);
		else number=prefix+number;
		return number+suffix;
	}

	document.querySelectorAll('.nao-chart').forEach(function(container){
		var raw=container.getAttribute('data-chart');
		if(!raw)return;
		var cfg;try{cfg=JSON.parse(raw.replace(/&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&amp;/g,'&'))}catch(e){return}

		var pieColorMap=null;
		if(cfg.chartType==='pie'||cfg.chartType==='donut'){
			pieColorMap={};var ci=0;var seen={};
			cfg.data.forEach(function(d){
				var v=String(d[cfg.xAxisKey]!=null?d[cfg.xAxisKey]:'');
				if(!seen[v]){seen[v]=true;pieColorMap[v]=PIE_COLORS[ci%PIE_COLORS.length];ci++}
			});
		}

		var tip=document.createElement('div');
		tip.className='nao-tooltip';
		container.appendChild(tip);

		var svg=container.querySelector('svg');
		if(!svg)return;

		var bars=svg.querySelectorAll('.recharts-bar-rectangle');
		var areas=svg.querySelectorAll('.recharts-active-dot, .recharts-dot');
		var shapes=bars.length?bars:areas;

		if(cfg.chartType==='pie'||cfg.chartType==='donut'){
			var slices=svg.querySelectorAll('.recharts-pie-sector');
			slices.forEach(function(el,i){
				var row=cfg.data[i];
				if(!row)return;
				el.addEventListener('mouseenter',function(e){showTip(e,row)});
				el.addEventListener('mousemove',function(e){moveTip(e)});
				el.addEventListener('mouseleave',function(){hideTip()});
			});
		}else{
			var cellCount=cfg.data.length;
			if(bars.length>0){
				bars.forEach(function(el,i){
					var dataIndex=i%cellCount;
					var row=cfg.data[dataIndex];
					if(!row)return;
					el.addEventListener('mouseenter',function(e){showTip(e,row)});
					el.addEventListener('mousemove',function(e){moveTip(e)});
					el.addEventListener('mouseleave',function(){hideTip()});
				});
			}
			svg.addEventListener('mousemove',function(e){
				if(bars.length>0)return;
				var plotArea=svg.querySelector('.recharts-cartesian-grid')||svg.querySelector('.recharts-area');
				if(!plotArea)return;
				var pRect=plotArea.getBoundingClientRect();
				var relX=(e.clientX-pRect.left)/pRect.width;
				if(relX<0||relX>1){hideTip();return}
				var idx=Math.round(relX*(cellCount-1));
				idx=Math.max(0,Math.min(cellCount-1,idx));
				var row=cfg.data[idx];
				if(row){showTip(e,row);moveTip(e)}
			});
			svg.addEventListener('mouseleave',function(){hideTip()});
		}

		function showTip(e,row){
			var label=row[cfg.xAxisKey];
			var isPie=!!pieColorMap;
			var html='<div class="nao-tooltip-label">'+labelize(label!=null?label:'')+'</div>';
			html+='<div class="nao-tooltip-rows">';
			var isPercent=cfg.chartType==='stacked_bar_100'||cfg.chartType==='stacked_area_100'||cfg.chartType==='horizontal_bar_100';
			var isDualAxis=(cfg.series||[]).some(function(s){return s.y_axis==='right'});
			var seriesTotal=0;
			cfg.series.forEach(function(s){var sv=row[s.data_key];if(typeof sv==='number'&&!s.is_total)seriesTotal+=sv;});
			function pctShare(v){if(typeof v!=='number'||!seriesTotal)return '0%';var sh=Math.round(v/seriesTotal*1000)/10;return (sh%1===0?sh:sh.toFixed(1))+'%';}
			var numericValues=[];
			var hasTotalSeries=false;
			var firstNonTotalSeries=cfg.series.find(function(s){return !s.is_total})||cfg.series[0];
			cfg.series.forEach(function(s, si){
				// A total series is dropped from 100% stacked rendering, so hide its tooltip row too.
				if(isPercent&&s.is_total)return;
				var color;
				if(isPie){
					color=pieColorMap[String(label!=null?label:'')]||PIE_COLORS[0];
				}else{
					var fb=PIE_COLORS[si % PIE_COLORS.length];
					color=s.color||fb;
					if(!color||String(color).startsWith('var('))color=fb;
				}
				var val=row[s.data_key];
				if(typeof val==='number')numericValues.push(val);
				if(s.is_total)hasTotalSeries=true;
				var rowName=isPie?labelize(label!=null?label:''):labelize(s.label||s.data_key);
				html+='<div class="nao-tooltip-row">'
					+'<span class="nao-tooltip-swatch" style="background:'+escHtml(color)+'"></span>'
					+'<span class="nao-tooltip-name">'+rowName+'</span>'
					+'<span class="nao-tooltip-value">'+escHtml(isPercent?pctShare(val):formatSeriesVal(val,s.value_format))+'</span>'
					+'</div>';
			});
			if(numericValues.length>1 && !isDualAxis && (isPercent || (!hasTotalSeries && !cfg.hideTotal))){
				var total=numericValues.reduce(function(a,b){return a+b},0);
				html+='<div class="nao-tooltip-total">'
					+'<span class="nao-tooltip-name">Total</span>'
					+'<span class="nao-tooltip-value">'+escHtml(isPercent?'100%':formatSeriesVal(total,firstNonTotalSeries&&firstNonTotalSeries.value_format))+'</span>'
					+'</div>';
			}
			html+='</div>';
			tip.innerHTML=html;
			tip.classList.add('visible');
			moveTip(e);
		}

		function moveTip(e){
			var cr=container.getBoundingClientRect();
			var x=e.clientX-cr.left+12;
			var y=e.clientY-cr.top-10;
			if(x+tip.offsetWidth>cr.width)x=e.clientX-cr.left-tip.offsetWidth-12;
			tip.style.left=x+'px';
			tip.style.top=y+'px';
		}

		function hideTip(){tip.classList.remove('visible')}
	});
})();
`;

const MAP_INIT_SCRIPT_TEMPLATE = `
function naoInitMaps(maplibregl){
	var STYLE_URL=__MAP_STYLE_URL__;
	var LINE_ARROW=__LINE_ARROW_IMAGE__;
	var LINE_STYLE=__LINE_STYLE__;
	var containers=document.querySelectorAll('.nao-map');
	if(!containers.length){window.__naoMapsReady=true;window.__naoMapsRendered=0;return;}
	var pending=containers.length;
	var rendered=0;
	window.__naoMapsRendered=0;
	function markRendered(){rendered++;window.__naoMapsRendered=rendered;}
	function done(){pending--;if(pending<=0){window.__naoMapsReady=true;}}
	function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
	function norm(v){return v==null?null:String(v).trim().toLowerCase()||null;}
	function buildPopup(entry,color){
		var parts=[];
		if(entry.label!=null&&entry.label!==''){
			parts.push('<div class="nao-map-pop-title"><span class="nao-map-pop-dot" style="background:'+esc(color)+'"></span>'+esc(entry.label)+'</div>');
		}
		(entry.rows||[]).forEach(function(row){
			parts.push('<div class="nao-map-pop-row"><span class="nao-map-pop-name">'+esc(row[0])+'</span><span class="nao-map-pop-val">'+esc(row[1])+'</span></div>');
		});
		return parts.length?'<div class="nao-map-pop">'+parts.join('')+'</div>':'';
	}
	function extendBounds(bounds,coords){
		if(!Array.isArray(coords))return;
		if(typeof coords[0]==='number'&&typeof coords[1]==='number'){bounds.extend([coords[0],coords[1]]);return;}
		coords.forEach(function(c){extendBounds(bounds,c);});
	}
	function newMap(container){
		return new maplibregl.Map({container:container,style:STYLE_URL,attributionControl:{compact:true},canvasContextAttributes:{preserveDrawingBuffer:true}});
	}
	function clampMinZoom(map,container){var w=container.clientWidth;if(w)map.setMinZoom(Math.max(0,Math.log2(w/512)+0.02));}
	function renderPoints(map,cfg){
		var isBubble=cfg.type==='scatter_bubble';
		var features=cfg.points.map(function(point,i){
			return {type:'Feature',geometry:{type:'Point',coordinates:[point.lng,point.lat]},properties:{index:i,radius:point.radius||cfg.radius}};
		});
		map.addSource('query-points',{type:'geojson',data:{type:'FeatureCollection',features:features}});
		map.addLayer({id:'query-points-circles',type:'circle',source:'query-points',paint:{'circle-radius':isBubble?['get','radius']:cfg.radius,'circle-color':cfg.color,'circle-opacity':0.9,'circle-stroke-width':1,'circle-stroke-color':'#ffffff'}});
		try{
			if(cfg.bounds){map.fitBounds(cfg.bounds,{padding:40,maxZoom:14,duration:0});}
			else{var bounds=new maplibregl.LngLatBounds();cfg.points.forEach(function(point){bounds.extend([point.lng,point.lat]);});map.fitBounds(bounds,{padding:40,maxZoom:14,duration:0});}
		}catch(e){}
		var popup=new maplibregl.Popup({closeButton:false,closeOnClick:false,className:'map-tooltip',offset:12,maxWidth:'280px'});
		map.on('mousemove','query-points-circles',function(e){
			var feature=e.features&&e.features[0];if(!feature)return;
			var point=cfg.points[feature.properties.index];if(!point)return;
			var html=buildPopup(point,cfg.color);
			if(!html){popup.remove();return;}
			map.getCanvas().style.cursor='pointer';
			popup.setLngLat([point.lng,point.lat]).setHTML(html).addTo(map);
		});
		map.on('mouseleave','query-points-circles',function(){map.getCanvas().style.cursor='';popup.remove();});
		return features.length;
	}
	function renderChoropleth(map,cfg,boundaries){
		var index=null;
		if(boundaries&&boundaries.features){
			index={};
			boundaries.features.forEach(function(f){
				var props=f.properties||{};
				var keys=cfg.joinProps||Object.keys(props);
				keys.forEach(function(p){var k=norm(props[p]);if(k&&!index[k])index[k]=f.geometry;});
			});
		}
		var features=[];
		cfg.regions.forEach(function(region){
			var geometry=region.geometry||(index&&region.region?index[norm(region.region)]:null);
			if(!geometry)return;
			features.push({type:'Feature',geometry:geometry,properties:{value:region.value,tip:JSON.stringify({label:region.label,rows:region.rows,dot:region.dot})}});
		});
		map.addSource('query-regions',{type:'geojson',data:{type:'FeatureCollection',features:features}});
		map.addLayer({id:'query-regions-fill',type:'fill',source:'query-regions',paint:{'fill-color':cfg.color,'fill-opacity':cfg.fillOpacity}});
		map.addLayer({id:'query-regions-line',type:'line',source:'query-regions',paint:{'line-color':'#ffffff','line-width':0.75,'line-opacity':0.6}});
		var bounds=new maplibregl.LngLatBounds();
		features.forEach(function(f){extendBounds(bounds,f.geometry.coordinates);});
		try{if(!bounds.isEmpty())map.fitBounds(bounds,{padding:24,maxZoom:12,duration:0});}catch(e){}
		var popup=new maplibregl.Popup({closeButton:false,closeOnClick:false,className:'map-tooltip',offset:12,maxWidth:'280px'});
		map.on('mousemove','query-regions-fill',function(e){
			var feature=e.features&&e.features[0];if(!feature)return;
			var tip;try{tip=JSON.parse(feature.properties.tip);}catch(err){return;}
			var html=buildPopup(tip,tip.dot||cfg.color);
			if(!html){popup.remove();return;}
			map.getCanvas().style.cursor='pointer';
			popup.setLngLat(e.lngLat).setHTML(html).addTo(map);
		});
		map.on('mouseleave','query-regions-fill',function(){map.getCanvas().style.cursor='';popup.remove();});
		return features.length;
	}
	function firstSymbolLayerId(map){
		var style=map.getStyle&&map.getStyle();
		var layers=style&&style.layers;
		if(!layers)return undefined;
		for(var i=0;i<layers.length;i++){if(layers[i].type==='symbol')return layers[i].id;}
		return undefined;
	}
	function setLineHover(map,cfg,hoveredIndex){
		var active=hoveredIndex!==null;
		if(map.getLayer('query-lines-line')){
			map.setPaintProperty('query-lines-line','line-opacity',active?['case',['==',['get','index'],hoveredIndex],1,LINE_STYLE.dimOpacity]:cfg.opacity);
			map.setPaintProperty('query-lines-line','line-width',active?['case',['==',['get','index'],hoveredIndex],['+',['get','width'],LINE_STYLE.hoverExtra],['get','width']]:['get','width']);
		}
		if(map.getLayer('query-lines-casing')){
			map.setPaintProperty('query-lines-casing','line-opacity',active?['case',['==',['get','index'],hoveredIndex],0.95,LINE_STYLE.dimOpacity]:LINE_STYLE.casingOpacity);
			map.setPaintProperty('query-lines-casing','line-width',active?['case',['==',['get','index'],hoveredIndex],['+',['get','width'],LINE_STYLE.casingExtra+LINE_STYLE.hoverExtra],['+',['get','width'],LINE_STYLE.casingExtra]]:['+',['get','width'],LINE_STYLE.casingExtra]);
		}
		if(map.getLayer('query-line-arrows')){
			map.setPaintProperty('query-line-arrows','icon-opacity',active?['case',['==',['get','index'],hoveredIndex],1,LINE_STYLE.dimOpacity]:cfg.opacity);
		}
	}
	function addLineArrows(map,cfg,beforeId){
		var features=[];
		cfg.lines.forEach(function(line,i){(line.arrows||[]).forEach(function(arrow){
			features.push({type:'Feature',geometry:{type:'Point',coordinates:arrow.position},properties:{index:i,angle:arrow.angle,size:arrow.size}});
		});});
		if(!features.length)return;
		if(!map.hasImage('nao-line-arrow')){
			var alpha=atob(LINE_ARROW.alpha),data=new Uint8Array(alpha.length*4);
			for(var p=0;p<alpha.length;p++){data[p*4]=255;data[p*4+1]=255;data[p*4+2]=255;data[p*4+3]=alpha.charCodeAt(p);}
			map.addImage('nao-line-arrow',{width:LINE_ARROW.size,height:LINE_ARROW.size,data:data},{sdf:true,pixelRatio:LINE_ARROW.pixelRatio});
		}
		map.addSource('query-line-arrows',{type:'geojson',data:{type:'FeatureCollection',features:features}});
		map.addLayer({id:'query-line-arrows',type:'symbol',source:'query-line-arrows',layout:{'icon-image':'nao-line-arrow','icon-size':['/',['get','size'],LINE_ARROW.length],'icon-rotate':['get','angle'],'icon-rotation-alignment':'map','icon-allow-overlap':true,'icon-ignore-placement':true,'symbol-sort-key':['get','index']},paint:{'icon-color':cfg.color,'icon-opacity':cfg.opacity,'icon-halo-color':'#ffffff','icon-halo-width':LINE_STYLE.arrowHalo}},beforeId);
	}
	function renderLines(map,cfg){
		var beforeId=firstSymbolLayerId(map);
		var features=cfg.lines.map(function(line,i){
			return {type:'Feature',geometry:{type:'MultiLineString',coordinates:line.paths},properties:{index:i,width:line.width}};
		});
		var endpointFeatures=(cfg.endpoints||[]).map(function(ep){
			return {type:'Feature',geometry:{type:'Point',coordinates:ep.position},properties:{radius:ep.radius}};
		});
		map.addSource('query-lines',{type:'geojson',data:{type:'FeatureCollection',features:features}});
		map.addSource('query-line-endpoints',{type:'geojson',data:{type:'FeatureCollection',features:endpointFeatures}});
		map.addLayer({id:'query-lines-casing',type:'line',source:'query-lines',layout:{'line-cap':'round','line-join':'round','line-sort-key':['get','index']},paint:{'line-color':'#ffffff','line-width':['+',['get','width'],LINE_STYLE.casingExtra],'line-opacity':LINE_STYLE.casingOpacity}},beforeId);
		map.addLayer({id:'query-lines-line',type:'line',source:'query-lines',layout:{'line-cap':'round','line-join':'round','line-sort-key':['get','index']},paint:{'line-color':cfg.color,'line-width':['get','width'],'line-opacity':cfg.opacity}},beforeId);
		map.addLayer({id:'query-line-endpoints',type:'circle',source:'query-line-endpoints',paint:{'circle-radius':['get','radius'],'circle-color':'#ffffff','circle-stroke-color':cfg.color,'circle-stroke-width':LINE_STYLE.endpointStroke}},beforeId);
		map.addLayer({id:'query-lines-hit',type:'line',source:'query-lines',layout:{'line-sort-key':['get','index']},paint:{'line-color':cfg.color,'line-width':['+',['get','width'],8],'line-opacity':0}},beforeId);
		addLineArrows(map,cfg,'query-lines-hit');
		try{
			if(cfg.bounds){map.fitBounds(cfg.bounds,{padding:40,maxZoom:14,duration:0});}
			else{var bounds=new maplibregl.LngLatBounds();cfg.lines.forEach(function(line){extendBounds(bounds,line.paths);});if(!bounds.isEmpty())map.fitBounds(bounds,{padding:40,maxZoom:14,duration:0});}
		}catch(e){}
		var popup=new maplibregl.Popup({closeButton:false,closeOnClick:false,className:'map-tooltip',offset:12,maxWidth:'280px'});
		var hoveredIndex=null;
		map.on('mousemove','query-lines-hit',function(e){
			var feature=e.features&&e.features[0];if(!feature)return;
			var idx=feature.properties.index;
			if(idx!==hoveredIndex){hoveredIndex=idx;setLineHover(map,cfg,idx);}
			var line=cfg.lines[idx];if(!line)return;
			var html=buildPopup(line,cfg.color);
			if(!html){popup.remove();map.getCanvas().style.cursor='pointer';return;}
			map.getCanvas().style.cursor='pointer';
			popup.setLngLat(e.lngLat).setHTML(html).addTo(map);
		});
		map.on('mouseleave','query-lines-hit',function(){
			if(hoveredIndex!==null){hoveredIndex=null;setLineHover(map,cfg,null);}
			map.getCanvas().style.cursor='';popup.remove();
		});
		return features.length;
	}
	containers.forEach(function(container){
		var raw=container.getAttribute('data-map');
		var cfg;try{cfg=JSON.parse(raw);}catch(e){done();return;}
		var map;
		try{map=newMap(container);}catch(e){done();return;}
		var loaded=false;
		var settled=false;
		function settle(ok){if(settled)return;settled=true;if(ok){markRendered();}done();}
		map.addControl(new maplibregl.NavigationControl({showCompass:false}),'top-right');
		map.on('error',function(){if(!loaded){settle(false);}});
		map.on('load',function(){
			loaded=true;
			clampMinZoom(map,container);
		if(cfg.type==='choropleth'){
			var ready=cfg.inlineGeoJson?Promise.resolve(cfg.inlineGeoJson):cfg.boundaryUrl?fetch(cfg.boundaryUrl).then(function(r){return r.ok?r.json():null;}).catch(function(){return null;}):Promise.resolve(null);
				ready.then(function(boundaries){var count=renderChoropleth(map,cfg,boundaries);map.once('idle',function(){settle(count>0);});});
			}else if(cfg.type==='lines'){
				var lineCount=renderLines(map,cfg);
				map.once('idle',function(){settle(lineCount>0);});
			}else{
				var count=renderPoints(map,cfg);
				map.once('idle',function(){settle(count>0);});
			}
		});
	});
}
(function(){
	setTimeout(function(){window.__naoMapsReady=true;},12000);
	function unavailable(){window.__naoMapsReady=true;window.__naoMapsRendered=0;}
	if(!document.querySelector('.nao-map')){unavailable();return;}
	if(!/^https?:$/.test(location.protocol)){
		var NativeWorker=window.Worker;
		var workerUrl='data:text/javascript,'+encodeURIComponent('import '+JSON.stringify(__MAPLIBRE_WORKER_URL__));
		window.Worker=function(url,options){return new NativeWorker(workerUrl,options);};
	}
	import(__MAPLIBRE_ESM_URL__).then(naoInitMaps,unavailable);
})();
`;
