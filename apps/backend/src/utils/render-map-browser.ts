import {
	BUBBLE_MAX_RADIUS,
	bubbleLegendValues,
	buildChoroplethEntries,
	buildChoroplethLegend,
	buildChoroplethScale,
	buildMapLines,
	buildMapPoints,
	CHOROPLETH_MIN_OPACITY,
	type ChoroplethLegendModel,
	choroplethOpacityExpression,
	computeMapBounds,
	type CustomBoundarySet,
	DEFAULT_MARKER_COLOR,
	DEFAULT_MARKER_RADIUS,
	formatCompactNumber,
	indexBoundaries,
	LINE_OPACITY,
	type LineWidthLegendItem,
	type MapGeometry,
	MAX_MAP_POINTS,
	type NumericDomain,
	numericDomain,
	parseNumericValue,
	resolveMapConfig,
	scaleBubbleRadius,
	visibleMapLines,
	withOpacity,
} from '@nao/shared';
import { DEFAULT_DATE_FORMAT_SETTINGS } from '@nao/shared/date';
import type { displayMap } from '@nao/shared/tools';

import { getBrowser } from './headless-browser';
import { logger } from './logger';
import { resolveChoroplethBoundary } from './map-boundary-resolve';
import { VIEW_HEIGHT, VIEW_WIDTH } from './static-map-svg';
import { buildLinePayload, type LinePayload, MAPLIBRE_CSS_URL, renderMapScript } from './story-html';

const TITLE_BAND_HEIGHT = 40;
const MAP_PADDING = 8;
const MAP_CORNER_RADIUS = 12;
const READY_TIMEOUT_MS = 20000;
const SETTLE_MS = 300;

export interface BrowserMapInput {
	config: displayMap.Input;
	rows: Record<string, unknown>[];
	customBoundaries?: CustomBoundarySet[];
}

interface MapPointConfig {
	lng: number;
	lat: number;
	radius: number;
}

/**
 * Renders a `display_map` to a PNG by loading the same MapLibre + Positron vector style the interactive UI uses
 * inside headless Chromium and screenshotting it, so messaging surfaces match the UI download. Returns null when
 * there is nothing to draw or no headless browser is available — callers fall back to the inline-SVG raster pipeline.
 */
export async function renderMapWithBrowser({
	config,
	rows,
	customBoundaries = [],
}: BrowserMapInput): Promise<Buffer | null> {
	if (process.env.NAO_MAP_BROWSER_RENDER === 'false') {
		return null;
	}
	const built = await buildMap(resolveMapConfig(rows, config), rows, customBoundaries);
	if (!built) {
		return null;
	}

	const html = buildMapHtml({ title: config.title, dataMap: built.dataMap, legendHtml: built.legendHtml });
	return captureHtml(html, Boolean(config.title));
}

interface BuiltMap {
	dataMap: DataMap;
	legendHtml: string;
}

async function buildMap(
	config: displayMap.Input,
	rows: Record<string, unknown>[],
	customBoundaries: CustomBoundarySet[],
): Promise<BuiltMap | null> {
	if (config.map_type === 'choropleth') {
		return buildChoroplethMap(config, rows, customBoundaries);
	}
	if (config.map_type === 'lines') {
		return buildLinesMap(config, rows);
	}
	return buildPointsMap(config, rows);
}

function buildLinesMap(config: displayMap.Input, rows: Record<string, unknown>[]): BuiltMap | null {
	const lines = visibleMapLines(buildMapLines(rows, config));
	if (lines.length === 0) {
		return null;
	}
	const payload = buildLinePayload(lines, config, DEFAULT_DATE_FORMAT_SETTINGS);
	return { dataMap: payload, legendHtml: lineLegendHtml(payload.color, payload.legend, payload.legendTitle) };
}

function buildPointsMap(config: displayMap.Input, rows: Record<string, unknown>[]): BuiltMap | null {
	const points = buildMapPoints(rows, config).slice(0, MAX_MAP_POINTS);
	if (points.length === 0) {
		return null;
	}

	const isBubble = config.map_type === 'scatter_bubble';
	const color = config.color?.trim() || DEFAULT_MARKER_COLOR;
	const maxRadius = config.radius ?? BUBBLE_MAX_RADIUS;
	const defaultRadius = config.radius ?? DEFAULT_MARKER_RADIUS;
	const sizeDomain =
		isBubble && config.size_key
			? numericDomain(points.map((point) => parseNumericValue(point.row[config.size_key ?? ''])))
			: null;

	const mapPoints: MapPointConfig[] = points.map((point) => ({
		lng: point.longitude,
		lat: point.latitude,
		radius: isBubble
			? scaleBubbleRadius(parseNumericValue(point.row[config.size_key ?? '']), sizeDomain, maxRadius)
			: defaultRadius,
	}));

	const bounds = computeMapBounds(points);

	return {
		dataMap: {
			type: config.map_type,
			color,
			radius: defaultRadius,
			points: mapPoints,
			bounds: bounds
				? [
						[bounds.west, bounds.south],
						[bounds.east, bounds.north],
					]
				: null,
		},
		legendHtml: isBubble && sizeDomain ? bubbleLegendHtml(color, sizeDomain, maxRadius) : '',
	};
}

async function buildChoroplethMap(
	config: displayMap.Input,
	rows: Record<string, unknown>[],
	customBoundaries: CustomBoundarySet[],
): Promise<BuiltMap | null> {
	const entries = buildChoroplethEntries(rows, config);
	const scale = buildChoroplethScale(entries, config.color_scale);
	const color = config.color?.trim() || DEFAULT_MARKER_COLOR;

	const boundary = await resolveChoroplethBoundary(config, customBoundaries);
	const index = boundary ? indexBoundaries(boundary.geojson, boundary.joinProps ?? undefined) : null;

	const regions: ChoroplethRegionConfig[] = [];
	for (const entry of entries) {
		if (entry.value === null) {
			continue;
		}
		const geometry = entry.geometry ?? (index && entry.region ? index.get(entry.region) : undefined);
		if (!geometry) {
			continue;
		}
		regions.push({ geometry, value: entry.value });
	}
	if (regions.length === 0) {
		return null;
	}

	return {
		dataMap: {
			type: 'choropleth',
			color,
			regions,
			fillOpacity: choroplethOpacityExpression(scale),
		},
		legendHtml: scale ? choroplethLegendHtml(color, buildChoroplethLegend(scale)) : '',
	};
}

async function captureHtml(html: string, hasTitle: boolean): Promise<Buffer | null> {
	let page: Awaited<ReturnType<Awaited<ReturnType<typeof getBrowser>>['newPage']>> | null = null;
	try {
		const browser = await getBrowser();
		page = await browser.newPage();
		await page.setViewport({
			width: VIEW_WIDTH + MAP_PADDING * 2,
			height: VIEW_HEIGHT + MAP_PADDING * 2 + (hasTitle ? TITLE_BAND_HEIGHT : 0),
			deviceScaleFactor: 2,
		});
		await page.setContent(html, { waitUntil: 'load', timeout: 30000 });
		await page.waitForFunction('window.__naoMapsReady === true', { timeout: READY_TIMEOUT_MS }).catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
		const rendered = await page
			.evaluate(() => (window as unknown as { __naoMapsRendered?: number }).__naoMapsRendered ?? 0)
			.catch(() => 0);
		if (rendered < 1) {
			return null;
		}
		const element = await page.$('#nao-map-wrap');
		if (!element) {
			return null;
		}
		const screenshot = await element.screenshot({ type: 'png' });
		return Buffer.from(screenshot);
	} catch (error) {
		logger.warn(`Browser map render failed, falling back to static image: ${String(error)}`, { source: 'system' });
		return null;
	} finally {
		await page?.close().catch(() => {});
	}
}

interface PointsDataMap {
	type: displayMap.MapType;
	color: string;
	radius: number;
	points: MapPointConfig[];
	bounds: [[number, number], [number, number]] | null;
}

interface ChoroplethRegionConfig {
	geometry: MapGeometry;
	value: number;
}

interface ChoroplethDataMap {
	type: 'choropleth';
	color: string;
	regions: ChoroplethRegionConfig[];
	fillOpacity: number | unknown[];
}

type DataMap = PointsDataMap | ChoroplethDataMap | LinePayload;

function buildMapHtml({
	title,
	dataMap,
	legendHtml,
}: {
	title?: string;
	dataMap: DataMap;
	legendHtml: string;
}): string {
	const dataAttr = escapeAttribute(JSON.stringify(dataMap));
	const titleBar = title ? `<div id="nao-map-title">${escapeHtml(title)}</div>` : '';
	return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<link rel="stylesheet" href="${MAPLIBRE_CSS_URL}" />
<style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{background:#ffffff}
#nao-map-wrap{width:${VIEW_WIDTH + MAP_PADDING * 2}px;background:#ffffff;padding:${MAP_PADDING}px}
#nao-map-title{height:${TITLE_BAND_HEIGHT}px;display:flex;align-items:center;justify-content:center;background:#ffffff;color:#0a0a0a;font:300 15px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.nao-map{width:${VIEW_WIDTH}px;height:${VIEW_HEIGHT}px;position:relative;overflow:hidden;border-radius:${MAP_CORNER_RADIUS}px}
.nao-map canvas{display:block}
.maplibregl-ctrl-group{display:none!important}
.nao-map-legend{position:absolute;left:8px;bottom:8px;z-index:2;display:flex;align-items:flex-end;gap:8px;background:rgba(255,255,255,0.9);border:1px solid rgba(0,0,0,0.08);border-radius:6px;padding:6px 8px;font:10px ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;color:#6b7280}
.nao-map-legend-item{display:flex;flex-direction:column;align-items:center;gap:4px}
.nao-map-legend-circle-wrap{display:flex;align-items:flex-end}
.nao-map-legend-circle{display:block;border-radius:9999px}
.nao-map-legend-scale{display:flex;flex-direction:column;gap:4px}
.nao-map-legend-bar{width:96px;height:8px;border-radius:4px}
.nao-map-legend-scale-labels{position:relative;display:flex;justify-content:space-between}
.nao-map-legend-tick{position:absolute;transform:translateX(-50%)}
.nao-map-legend-classes{display:grid;gap:3px}
.nao-map-legend-title{font:500 10px/1.2 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#111827}
.nao-map-legend-class{display:flex;align-items:center;gap:6px}
.nao-map-legend-swatch{display:block;width:10px;height:10px;border-radius:2px}
.nao-map-legend-line{display:block;width:24px;border-radius:9999px}
</style>
</head>
<body>
<div id="nao-map-wrap">
${titleBar}
<div class="nao-map" data-map="${dataAttr}">${legendHtml}</div>
</div>
<script>${renderMapScript()}</script>
</body>
</html>`;
}

function bubbleLegendHtml(color: string, domain: NumericDomain, maxRadius: number): string {
	const items = bubbleLegendValues(domain)
		.map((value) => {
			const radius = scaleBubbleRadius(value, domain, maxRadius);
			const size = radius * 2;
			const wrapStyle = escapeAttribute(`height:${maxRadius * 2}px`);
			const circleStyle = escapeAttribute(
				`width:${size}px;height:${size}px;background:${withOpacity(color, 0.9)}`,
			);
			return `<div class="nao-map-legend-item"><div class="nao-map-legend-circle-wrap" style="${wrapStyle}"><span class="nao-map-legend-circle" style="${circleStyle}"></span></div><span>${escapeHtml(formatCompactNumber(value))}</span></div>`;
		})
		.join('');
	return `<div class="nao-map-legend">${items}</div>`;
}

function lineLegendHtml(color: string, items: LineWidthLegendItem[], title?: string): string {
	if (items.length === 0) {
		return '';
	}
	const heading = title ? `<div class="nao-map-legend-title">${escapeHtml(title)}</div>` : '';
	const rows = items
		.map((item) => {
			const sampleStyle = escapeAttribute(
				`height:${item.width}px;background:${withOpacity(color, LINE_OPACITY)}`,
			);
			return `<div class="nao-map-legend-class"><span class="nao-map-legend-line" style="${sampleStyle}"></span><span>${escapeHtml(item.label)}</span></div>`;
		})
		.join('');
	return `<div class="nao-map-legend"><div class="nao-map-legend-classes">${heading}${rows}</div></div>`;
}

function choroplethLegendHtml(color: string, legend: ChoroplethLegendModel): string {
	if (legend.kind === 'classes') {
		const rows = legend.classes
			.map((item) => {
				const swatchStyle = escapeAttribute(`background:${withOpacity(color, item.opacity)}`);
				return `<div class="nao-map-legend-class"><span class="nao-map-legend-swatch" style="${swatchStyle}"></span><span>${escapeHtml(item.label)}</span></div>`;
			})
			.join('');
		return `<div class="nao-map-legend"><div class="nao-map-legend-classes">${rows}</div></div>`;
	}
	const gradient = `linear-gradient(to right, ${withOpacity(color, CHOROPLETH_MIN_OPACITY)}, ${color})`;
	const barStyle = escapeAttribute(`background:${gradient}`);
	const labels = legend.ticks
		.map((tick) => {
			const attributes =
				tick.align === 'center'
					? ` class="nao-map-legend-tick" style="${escapeAttribute(`left:${tick.position * 100}%`)}"`
					: '';
			return `<span${attributes}>${escapeHtml(tick.label)}</span>`;
		})
		.join('');
	return `<div class="nao-map-legend"><div class="nao-map-legend-scale"><span class="nao-map-legend-bar" style="${barStyle}"></span><span class="nao-map-legend-scale-labels">${labels}</span></div></div>`;
}

function escapeHtml(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttribute(value: string): string {
	return escapeHtml(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
