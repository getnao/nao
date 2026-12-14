import { formatCompactNumber } from './chart-values';
import {
	isPlottableCoordinate,
	type MapBounds,
	type MapGeometry,
	MERCATOR_MAX_LATITUDE,
	type NumericDomain,
	numericDomain,
	parseGeoJson,
	parseNumericValue,
} from './map';
import type * as displayMap from './tools/display-map';

export type LngLat = [number, number];

export interface MapLine {
	paths: LngLat[][];
	weight: number | null;
	width: number;
	arrows: LineArrow[];
	row: Record<string, unknown>;
}

/** Arrow halfway along a path. Its angle is in degrees clockwise from east on a north-up Web Mercator map, and its size is its length in pixels. */
export interface LineArrow {
	position: LngLat;
	angle: number;
	size: number;
}

/** Deduplicated route endpoint positioned at a line start or end, sized gently by its heaviest incident line. */
export interface LineEndpoint {
	position: LngLat;
	radius: number;
}

export type LineDropReason = 'same_origin_destination' | 'invalid_coordinates' | 'invalid_geometry';

export type LineDropCounts = Partial<Record<LineDropReason, number>>;

export interface LineWidthLegendItem {
	label: string;
	width: number;
}

export interface ArrowImage {
	width: number;
	height: number;
	data: Uint8Array;
}

export const MAX_MAP_LINES = 1000;
export const LINE_MIN_WIDTH = 1.5;
export const LINE_MAX_WIDTH = 8;
export const DEFAULT_LINE_WIDTH = 2.5;
export const LINE_OPACITY = 0.85;
export const LINE_DIM_OPACITY = 0.2;
export const LINE_CASING_EXTRA_WIDTH = 2.5;
export const LINE_CASING_OPACITY = 0.85;
export const LINE_HOVER_EXTRA_WIDTH = 1.5;
export const LINE_ENDPOINT_MIN_RADIUS = 2.75;
export const LINE_ENDPOINT_MAX_RADIUS = 4.5;
export const LINE_ENDPOINT_STROKE_WIDTH = 1.75;
export const LINE_ARROW_MIN_SIZE = 8;
export const LINE_ARROW_HALO_WIDTH = 1.5;
export const LINE_ARROW_IMAGE_PIXEL_RATIO = 2;
/** Length in pixels of the dart drawn by {@link lineArrowImage}, once divided by its pixel ratio. */
export const LINE_ARROW_IMAGE_LENGTH = 9;
/** Unit east-pointing notched dart centred at [0, 0] with length 1 in screen coordinates (+y south), shared across renderers. */
export const LINE_ARROW_UNIT_SHAPE: readonly LngLat[] = [
	[0.5, 0],
	[-0.5, 0.42],
	[-0.25, 0],
	[-0.5, -0.42],
];

const ARC_SEGMENTS = 32;
const ARC_BEND = 0.16;
const ARROW_WIDTH_RATIO = 1.65;
const ARROW_TANGENT_WINDOW = 0.03;
const ARROW_IMAGE_SIZE = 32;
const ARROW_IMAGE_PIXELS = LINE_ARROW_IMAGE_LENGTH * LINE_ARROW_IMAGE_PIXEL_RATIO;
const ARROW_IMAGE_POLYGON: LngLat[] = LINE_ARROW_UNIT_SHAPE.map(([x, y]) => [
	ARROW_IMAGE_SIZE / 2 + x * ARROW_IMAGE_PIXELS,
	ARROW_IMAGE_SIZE / 2 + y * ARROW_IMAGE_PIXELS,
]);
const SDF_RADIUS = 6;
const SDF_EDGE = 0.75;
const POSITION_DECIMALS = 5;
const DIRECTION_SEPARATOR = '>';
const MAX_MERCATOR_Y = Math.abs(projectMercator([0, MERCATOR_MAX_LATITUDE])[1]);

type LineSourceConfig = Pick<
	displayMap.Input,
	| 'origin_latitude_key'
	| 'origin_longitude_key'
	| 'destination_latitude_key'
	| 'destination_longitude_key'
	| 'geometry_key'
	| 'width_key'
	| 'curved'
	| 'arrows'
>;

type PathsReader = (row: Record<string, unknown>) => LngLat[][] | LineDropReason;

/** Builds one line per usable row, lightest first so that renderers draw the heaviest lines on top. */
export function buildMapLines(rows: Record<string, unknown>[], config: LineSourceConfig): MapLine[] {
	const readPaths = linePathsReader(config);
	const drafts = rows
		.flatMap((row) => {
			const paths = readPaths(row);
			return typeof paths === 'string' ? [] : [{ paths, weight: readWeight(row, config.width_key), row }];
		})
		.sort(compareWeights);
	const domain = lineWeightDomain(visibleMapLines(drafts));
	const withArrows = showsLineArrows(config);
	return drafts.map((draft) => {
		const width = config.width_key ? scaleLineWidth(draft.weight, domain) : DEFAULT_LINE_WIDTH;
		const arrows = withArrows ? draft.paths.flatMap((path) => pathArrow(path, width)) : [];
		return { ...draft, width, arrows };
	});
}

/** Counts the rows {@link buildMapLines} drops, by reason, leaving out the reasons that dropped nothing. */
export function countDroppedLineRows(rows: Record<string, unknown>[], config: LineSourceConfig): LineDropCounts {
	const readPaths = linePathsReader(config);
	const counts: LineDropCounts = {};
	for (const row of rows) {
		const paths = readPaths(row);
		if (typeof paths === 'string') {
			counts[paths] = (counts[paths] ?? 0) + 1;
		}
	}
	return counts;
}

/** Arcs show their direction by default, straight lines do not. */
export function showsLineArrows(config: Pick<displayMap.Input, 'arrows' | 'curved'>): boolean {
	return config.arrows ?? !!config.curved;
}

/** Keeps the {@link MAX_MAP_LINES} heaviest lines, still in drawing order. */
export function visibleMapLines<Line>(lines: Line[]): Line[] {
	return lines.length > MAX_MAP_LINES ? lines.slice(-MAX_MAP_LINES) : lines;
}

/** Counts the pairs of places joined by lines in both directions, once per pair however many lines join them. */
export function countReversedLinePairs(lines: MapLine[]): number {
	const directions = new Set(lines.flatMap(lineDirectionKey));
	const reversed = [...directions].filter((direction) => directions.has(reverseDirectionKey(direction)));
	return reversed.length / 2;
}

/**
 * The lightest drawn line is always the thinnest and the heaviest the thickest, whatever the spread of the values, and the square
 * root keeps mid-range lines readable when a few lines dwarf the others. The trade-off: widths are no longer proportional to the
 * values from zero, so the legend (lightest and heaviest values) carries the scale, as is usual on flow maps.
 */
export function scaleLineWidth(value: number | null, domain: NumericDomain | null): number {
	if (value === null || domain === null || !Number.isFinite(value) || value <= 0) {
		return LINE_MIN_WIDTH;
	}
	if (domain.min === domain.max) {
		return (LINE_MIN_WIDTH + LINE_MAX_WIDTH) / 2;
	}
	const ratio = Math.min(1, Math.max(0, (value - domain.min) / (domain.max - domain.min)));
	return LINE_MIN_WIDTH + (LINE_MAX_WIDTH - LINE_MIN_WIDTH) * Math.sqrt(ratio);
}

/** Grows with the line width, with a floor that keeps the arrow readable on the thinnest lines. */
export function lineArrowSize(width: number): number {
	return Math.max(LINE_ARROW_MIN_SIZE, width * ARROW_WIDTH_RATIO);
}

/** White east-pointing notched dart encoded as an exact signed distance field, so MapLibre can tint it and draw a crisp halo. */
export function lineArrowImage(): ArrowImage {
	const data = new Uint8Array(ARROW_IMAGE_SIZE * ARROW_IMAGE_SIZE * 4);
	for (let y = 0; y < ARROW_IMAGE_SIZE; y++) {
		for (let x = 0; x < ARROW_IMAGE_SIZE; x++) {
			const offset = (y * ARROW_IMAGE_SIZE + x) * 4;
			const signedDistance = signedDistanceToPolygon([x + 0.5, y + 0.5], ARROW_IMAGE_POLYGON);
			data.fill(255, offset, offset + 3);
			data[offset + 3] = Math.round(255 * Math.min(1, Math.max(0, SDF_EDGE - signedDistance / SDF_RADIUS)));
		}
	}
	return { width: ARROW_IMAGE_SIZE, height: ARROW_IMAGE_SIZE, data };
}

export function lineWidthLegend(lines: MapLine[]): LineWidthLegendItem[] {
	const domain = lineWeightDomain(lines);
	if (!domain) {
		return [];
	}
	const items: LineWidthLegendItem[] = [];
	const seen = new Set<string>();
	for (const value of lineLegendValues(domain)) {
		const label = formatCompactNumber(value);
		if (seen.has(label)) {
			continue;
		}
		seen.add(label);
		items.push({ label, width: scaleLineWidth(value, domain) });
	}
	return items;
}

/** Deduplicated start and end nodes across all lines, ordered smallest-first so major hubs render cleanly on top. */
export function lineEndpoints(lines: Pick<MapLine, 'paths' | 'width'>[]): LineEndpoint[] {
	const nodes = new Map<string, { position: LngLat; maxWidth: number }>();
	for (const line of lines) {
		for (const path of line.paths) {
			if (path.length < 2) {
				continue;
			}
			for (const position of [path[0], path[path.length - 1]]) {
				const key = roundedPosition(position);
				const existing = nodes.get(key);
				if (!existing) {
					nodes.set(key, { position, maxWidth: line.width });
				} else if (line.width > existing.maxWidth) {
					existing.maxWidth = line.width;
				}
			}
		}
	}
	return [...nodes.values()]
		.map(({ position, maxWidth }) => ({ position, radius: lineEndpointRadius(maxWidth) }))
		.sort((first, second) => first.radius - second.radius);
}

/** Quadratic curve in Web Mercator space bending to the right of travel, so A→B and B→A never overlap and every direction curves evenly. */
export function arcPath(origin: LngLat, destination: LngLat): LngLat[] {
	const [originX, originY] = projectMercator(origin);
	const [destinationX, destinationY] = projectMercator(destination);
	const deltaX = destinationX - originX;
	const deltaY = destinationY - originY;
	const controlX = (originX + destinationX) / 2 - ARC_BEND * deltaY;
	const controlY = (originY + destinationY) / 2 + ARC_BEND * deltaX;
	return Array.from({ length: ARC_SEGMENTS + 1 }, (_, index) => {
		if (index === 0) {
			return origin;
		}
		if (index === ARC_SEGMENTS) {
			return destination;
		}
		const t = index / ARC_SEGMENTS;
		const originWeight = (1 - t) ** 2;
		const controlWeight = 2 * (1 - t) * t;
		const destinationWeight = t ** 2;
		const x = originWeight * originX + controlWeight * controlX + destinationWeight * destinationX;
		const y = clampMercatorY(originWeight * originY + controlWeight * controlY + destinationWeight * destinationY);
		return [x * 360, mercatorLatitude(y)];
	});
}

/**
 * Plain min/max of every position. Lines keep their longitudes as given, so no line ever leaves the frame, even when the lines
 * span more than half the globe. The trade-off: a line between Asia and America crosses the map instead of the Pacific.
 */
export function mapLinesBounds(lines: MapLine[]): MapBounds | null {
	const positions = lines.flatMap((line) => line.paths.flat());
	if (positions.length === 0) {
		return null;
	}
	const bounds = { west: Infinity, south: Infinity, east: -Infinity, north: -Infinity };
	for (const [longitude, latitude] of positions) {
		bounds.west = Math.min(bounds.west, longitude);
		bounds.south = Math.min(bounds.south, latitude);
		bounds.east = Math.max(bounds.east, longitude);
		bounds.north = Math.max(bounds.north, latitude);
	}
	return bounds;
}

/** Tooltip columns for a lines map: the configured tooltip columns minus the label column, plus the width column. */
export function lineTooltipKeys(config: displayMap.Input): string[] {
	const keys = (config.tooltip_keys ?? []).filter((key) => key && key !== config.label_key);
	if (config.width_key && config.width_key !== config.label_key && !keys.includes(config.width_key)) {
		keys.push(config.width_key);
	}
	return keys;
}

function linePathsReader(config: LineSourceConfig): PathsReader {
	return config.geometry_key ? geometryPathsReader(config.geometry_key) : segmentPathsReader(config);
}

function segmentPathsReader(config: LineSourceConfig): PathsReader {
	return (row) => {
		const origin = readCoordinate(row, config.origin_latitude_key, config.origin_longitude_key);
		const destination = readCoordinate(row, config.destination_latitude_key, config.destination_longitude_key);
		if (!origin || !destination) {
			return 'invalid_coordinates';
		}
		if (isSameCoordinate(origin, destination)) {
			return 'same_origin_destination';
		}
		return [config.curved ? arcPath(origin, destination) : [origin, destination]];
	};
}

function geometryPathsReader(geometryKey: string): PathsReader {
	return (row) => {
		const geometry = parseGeoJson(row[geometryKey]);
		const paths = geometry
			? linePaths(geometry)
					.map(toPlottablePath)
					.filter((path) => path.length >= 2)
			: [];
		return paths.length > 0 ? paths : 'invalid_geometry';
	};
}

/** Keeps only the paths that are arrays, since parseGeoJson checks that the coordinates exist but not their shape. */
function linePaths(geometry: MapGeometry): unknown[][] {
	const paths = rawLinePaths(geometry);
	return Array.isArray(paths) ? paths.filter((path) => Array.isArray(path)) : [];
}

function rawLinePaths(geometry: MapGeometry): unknown {
	if (geometry.type === 'LineString') {
		return [geometry.coordinates];
	}
	if (geometry.type === 'MultiLineString') {
		return geometry.coordinates;
	}
	return [];
}

function toPlottablePath(positions: unknown[]): LngLat[] {
	return positions.flatMap((position) => {
		if (!Array.isArray(position)) {
			return [];
		}
		const longitude = parseNumericValue(position[0]);
		const latitude = parseNumericValue(position[1]);
		return longitude !== null && latitude !== null && isPlottableCoordinate(latitude, longitude)
			? [[longitude, latitude] as LngLat]
			: [];
	});
}

/** Places the arrow halfway along the path on a Web Mercator map, smoothing its angle over a small window so road kinks do not skew it. */
function pathArrow(path: LngLat[], width: number): LineArrow[] {
	const projected = path.map(projectMercator);
	const lengths = projected.slice(1).map((point, index) => distance(projected[index], point));
	const totalLength = lengths.reduce((total, length) => total + length, 0);
	if (totalLength === 0) {
		return [];
	}
	const midDistance = totalLength / 2;
	const mid = pointAtMercatorDistance(projected, lengths, midDistance);
	const window = totalLength * ARROW_TANGENT_WINDOW;
	const before = pointAtMercatorDistance(projected, lengths, Math.max(0, midDistance - window));
	const after = pointAtMercatorDistance(projected, lengths, Math.min(totalLength, midDistance + window));
	const tangentStart = distance(before.point, after.point) > 0 ? before.point : projected[mid.segment];
	const tangentEnd = distance(before.point, after.point) > 0 ? after.point : projected[mid.segment + 1];
	return [
		{
			position: [mid.point[0] * 360, mercatorLatitude(mid.point[1])],
			angle: (Math.atan2(tangentEnd[1] - tangentStart[1], tangentEnd[0] - tangentStart[0]) * 180) / Math.PI,
			size: lineArrowSize(width),
		},
	];
}

function pointAtMercatorDistance(
	projected: LngLat[],
	lengths: number[],
	target: number,
): { point: LngLat; segment: number } {
	let remaining = target;
	for (let index = 0; index < lengths.length; index++) {
		const length = lengths[index];
		if (length > 0 && remaining <= length) {
			const ratio = remaining / length;
			const [startX, startY] = projected[index];
			const [endX, endY] = projected[index + 1];
			return {
				point: [startX + (endX - startX) * ratio, startY + (endY - startY) * ratio],
				segment: index,
			};
		}
		remaining -= length;
	}
	const lastSegment = Math.max(0, lengths.length - 1);
	return { point: projected[projected.length - 1], segment: lastSegment };
}

/** Web Mercator with y growing southwards, like screen pixels, on the same scale as x. */
function projectMercator([longitude, latitude]: LngLat): LngLat {
	const clampedLat = Math.max(-MERCATOR_MAX_LATITUDE, Math.min(MERCATOR_MAX_LATITUDE, latitude));
	const sin = Math.sin((clampedLat * Math.PI) / 180);
	return [longitude / 360, -Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)];
}

function clampMercatorY(y: number): number {
	return Math.max(-MAX_MERCATOR_Y, Math.min(MAX_MERCATOR_Y, y));
}

function mercatorLatitude(y: number): number {
	return (Math.atan(Math.sinh(-y * 2 * Math.PI)) * 180) / Math.PI;
}

function distance([firstX, firstY]: LngLat, [secondX, secondY]: LngLat): number {
	return Math.hypot(secondX - firstX, secondY - firstY);
}

/** Exact Euclidean signed distance to a simple polygon: negative inside, positive outside. */
function signedDistanceToPolygon(point: LngLat, corners: LngLat[]): number {
	let minDistance = Infinity;
	for (let index = 0; index < corners.length; index++) {
		const next = corners[(index + 1) % corners.length];
		minDistance = Math.min(minDistance, distanceToSegment(point, corners[index], next));
	}
	return isInsidePolygon(point, corners) ? -minDistance : minDistance;
}

function distanceToSegment([px, py]: LngLat, [ax, ay]: LngLat, [bx, by]: LngLat): number {
	const dx = bx - ax;
	const dy = by - ay;
	const lengthSquared = dx * dx + dy * dy;
	const t = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / lengthSquared));
	return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function isInsidePolygon([px, py]: LngLat, corners: LngLat[]): boolean {
	let inside = false;
	for (let i = 0, j = corners.length - 1; i < corners.length; j = i++) {
		const [xi, yi] = corners[i];
		const [xj, yj] = corners[j];
		if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
			inside = !inside;
		}
	}
	return inside;
}

/** Values for the 3-stop square-root legend: min, the value near the visual width midpoint (25% of span), and max. */
function lineLegendValues(domain: NumericDomain): number[] {
	if (domain.min === domain.max) {
		return [domain.max];
	}
	const rawMid = domain.min + (domain.max - domain.min) * 0.25;
	const mid =
		Number.isInteger(domain.min) && Number.isInteger(domain.max)
			? Math.round(rawMid)
			: Number(rawMid.toPrecision(2));
	if (mid <= domain.min || mid >= domain.max) {
		return [domain.min, domain.max];
	}
	return [domain.min, mid, domain.max];
}

function lineEndpointRadius(maxLineWidth: number): number {
	const ratio = (maxLineWidth - LINE_MIN_WIDTH) / (LINE_MAX_WIDTH - LINE_MIN_WIDTH);
	const clamped = Math.min(1, Math.max(0, ratio));
	return LINE_ENDPOINT_MIN_RADIUS + (LINE_ENDPOINT_MAX_RADIUS - LINE_ENDPOINT_MIN_RADIUS) * clamped;
}

function readCoordinate(
	row: Record<string, unknown>,
	latitudeKey: string | undefined,
	longitudeKey: string | undefined,
): LngLat | null {
	const latitude = parseNumericValue(row[latitudeKey ?? '']);
	const longitude = parseNumericValue(row[longitudeKey ?? '']);
	if (latitude === null || longitude === null || !isPlottableCoordinate(latitude, longitude)) {
		return null;
	}
	return [longitude, latitude];
}

function readWeight(row: Record<string, unknown>, widthKey: string | undefined): number | null {
	return widthKey ? parseNumericValue(row[widthKey]) : null;
}

/** Domain of the positive weights only, so that a zero or a missing value does not pull the thinnest width down to it. */
function lineWeightDomain(lines: Pick<MapLine, 'weight'>[]): NumericDomain | null {
	return numericDomain(lines.map((line) => line.weight).filter((weight) => weight !== null && weight > 0));
}

function isSameCoordinate([firstLng, firstLat]: LngLat, [secondLng, secondLat]: LngLat): boolean {
	return firstLng === secondLng && firstLat === secondLat;
}

/** Compares the first and last positions rounded to 5 decimals (about a metre), so that tiny float differences still match. */
function lineDirectionKey(line: MapLine): string[] {
	const lastPath = line.paths[line.paths.length - 1];
	const origin = roundedPosition(line.paths[0][0]);
	const destination = roundedPosition(lastPath[lastPath.length - 1]);
	return origin === destination ? [] : [`${origin}${DIRECTION_SEPARATOR}${destination}`];
}

function reverseDirectionKey(direction: string): string {
	const [origin, destination] = direction.split(DIRECTION_SEPARATOR);
	return `${destination}${DIRECTION_SEPARATOR}${origin}`;
}

function roundedPosition(position: LngLat): string {
	return position.map((coordinate) => coordinate.toFixed(POSITION_DECIMALS)).join(',');
}

function compareWeights(first: Pick<MapLine, 'weight'>, second: Pick<MapLine, 'weight'>): number {
	const firstRank = first.weight ?? Number.NEGATIVE_INFINITY;
	const secondRank = second.weight ?? Number.NEGATIVE_INFINITY;
	if (firstRank === secondRank) {
		return 0;
	}
	return firstRank < secondRank ? -1 : 1;
}
