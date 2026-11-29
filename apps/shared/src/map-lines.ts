import { formatCompactNumber } from './chart-values';
import {
	bubbleLegendValues,
	isPlottableCoordinate,
	type MapBounds,
	type MapGeometry,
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
export const LINE_MIN_WIDTH = 1;
export const LINE_MAX_WIDTH = 8;
export const DEFAULT_LINE_WIDTH = 2;
export const LINE_OPACITY = 0.8;
export const LINE_ARROW_MIN_SIZE = 8;
export const LINE_ARROW_IMAGE_PIXEL_RATIO = 2;
/** Length in pixels of the triangle drawn by {@link lineArrowImage}, once divided by its pixel ratio. */
export const LINE_ARROW_IMAGE_LENGTH = 11;

const ARC_SEGMENTS = 32;
const ARC_BEND = 0.2;
const ARROW_WIDTH_RATIO = 2.2;
const ARROW_IMAGE_SIZE = 32;
const ARROW_IMAGE_TRIANGLE: LngLat[] = [
	[28, 16],
	[6, 27],
	[6, 5],
];
const SDF_RADIUS = 4;
const SDF_EDGE = 0.75;
const POSITION_DECIMALS = 5;
const DIRECTION_SEPARATOR = '>';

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

/** White east-pointing triangle encoded as a signed distance field, so that MapLibre can tint it with `icon-color`. */
export function lineArrowImage(): ArrowImage {
	const data = new Uint8Array(ARROW_IMAGE_SIZE * ARROW_IMAGE_SIZE * 4);
	for (let y = 0; y < ARROW_IMAGE_SIZE; y++) {
		for (let x = 0; x < ARROW_IMAGE_SIZE; x++) {
			const offset = (y * ARROW_IMAGE_SIZE + x) * 4;
			const outside = distanceOutsidePolygon([x + 0.5, y + 0.5], ARROW_IMAGE_TRIANGLE);
			data.fill(255, offset, offset + 3);
			data[offset + 3] = Math.round(255 * Math.min(1, Math.max(0, SDF_EDGE - outside / SDF_RADIUS)));
		}
	}
	return { width: ARROW_IMAGE_SIZE, height: ARROW_IMAGE_SIZE, data };
}

export function lineWidthLegend(lines: MapLine[]): LineWidthLegendItem[] {
	const domain = lineWeightDomain(lines);
	if (!domain) {
		return [];
	}
	return bubbleLegendValues(domain).map((value) => ({
		label: formatCompactNumber(value),
		width: scaleLineWidth(value, domain),
	}));
}

/** Quadratic curve that bends to the right of the travel direction, so A→B and B→A arcs never overlap. */
export function arcPath(origin: LngLat, destination: LngLat): LngLat[] {
	const [originLng, originLat] = origin;
	const [destinationLng, destinationLat] = destination;
	const controlLng = (originLng + destinationLng) / 2 + ARC_BEND * (destinationLat - originLat);
	const controlLat = (originLat + destinationLat) / 2 - ARC_BEND * (destinationLng - originLng);
	return Array.from({ length: ARC_SEGMENTS + 1 }, (_, index) => {
		const t = index / ARC_SEGMENTS;
		const originWeight = (1 - t) ** 2;
		const controlWeight = 2 * (1 - t) * t;
		const destinationWeight = t ** 2;
		return [
			originWeight * originLng + controlWeight * controlLng + destinationWeight * destinationLng,
			originWeight * originLat + controlWeight * controlLat + destinationWeight * destinationLat,
		];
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

/** Places the arrow halfway along the path as drawn on a Web Mercator map, pointing along the segment it falls on. */
function pathArrow(path: LngLat[], width: number): LineArrow[] {
	const projected = path.map(projectMercator);
	const lengths = projected.slice(1).map((point, index) => distance(projected[index], point));
	let remaining = lengths.reduce((total, length) => total + length, 0) / 2;
	const segment = lengths.findIndex((length) => {
		if (length > 0 && remaining <= length) {
			return true;
		}
		remaining -= length;
		return false;
	});
	if (segment < 0) {
		return [];
	}
	const [startX, startY] = projected[segment];
	const [endX, endY] = projected[segment + 1];
	const ratio = remaining / lengths[segment];
	const longitude = path[segment][0] + (path[segment + 1][0] - path[segment][0]) * ratio;
	const latitude = mercatorLatitude(startY + (endY - startY) * ratio);
	return [
		{
			position: [longitude, latitude],
			angle: (Math.atan2(endY - startY, endX - startX) * 180) / Math.PI,
			size: lineArrowSize(width),
		},
	];
}

/** Web Mercator with y growing southwards, like screen pixels, on the same scale as x. */
function projectMercator([longitude, latitude]: LngLat): LngLat {
	const sin = Math.sin((latitude * Math.PI) / 180);
	return [longitude / 360, -Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)];
}

function mercatorLatitude(y: number): number {
	return (Math.atan(Math.sinh(-y * 2 * Math.PI)) * 180) / Math.PI;
}

function distance([firstX, firstY]: LngLat, [secondX, secondY]: LngLat): number {
	return Math.hypot(secondX - firstX, secondY - firstY);
}

/** Signed distance to a convex polygon listed clockwise in screen space: negative inside, exact outside except near corners. */
function distanceOutsidePolygon(point: LngLat, corners: LngLat[]): number {
	return Math.max(
		...corners.map((corner, index) => {
			const next = corners[(index + 1) % corners.length];
			const length = distance(corner, next);
			const normalX = (next[1] - corner[1]) / length;
			const normalY = (corner[0] - next[0]) / length;
			return normalX * (point[0] - corner[0]) + normalY * (point[1] - corner[1]);
		}),
	);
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
