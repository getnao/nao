import z from 'zod/v3';

import { BUILTIN_BOUNDARY_REGION_KEY_HINTS, type CustomBoundarySet } from '../map';

export const MapTypeEnum = z.enum(['points', 'scatter_bubble', 'choropleth', 'lines']);

export const RegionBoundariesEnum = z.enum(['world_countries', 'france_regions']);

export const ColorScaleEnum = z.enum(['linear', 'log', 'quantile']);

/** Flat schema shared by every map type — all type-specific columns are optional here and made required per map_type in {@link buildInputSchema}. Exported as a plain `ZodObject` so MCP clients get a serializable input schema (a `ZodEffects`/`ZodIntersection` would advertise zero parameters). */
export function buildInputObjectSchema(customSets?: CustomBoundarySet[]) {
	const builtinKeys = RegionBoundariesEnum.options;
	const customKeys = customSets?.map((s) => s.key) ?? [];
	const allKeys = [...builtinKeys, ...customKeys] as [string, ...string[]];

	const customGuidance =
		customSets && customSets.length > 0
			? ' ' + customSets.map((s) => `For "${s.key}" (${s.label}): ${s.regionKeyHint}.`).join(' ')
			: '';

	const regionBoundariesDescription =
		`Built-in boundary set for a "choropleth", joined via region_key. Available sets: ${allKeys.join(', ')}.` +
		` Omit when providing boundaries_url or geometry_key instead.`;

	const regionKeyDescription =
		`Column identifying each region for a "choropleth". For "world_countries" match ${BUILTIN_BOUNDARY_REGION_KEY_HINTS.world_countries}; for "france_regions" match ${BUILTIN_BOUNDARY_REGION_KEY_HINTS.france_regions}.` +
		customGuidance;

	return z.object({
		query_id: z.string().describe("The id of a previous `execute_sql` tool call's output to get data from."),
		map_type: MapTypeEnum.describe(
			'Type of map: "points" (markers), "scatter_bubble" (markers sized by a numeric column), "choropleth" (regions shaded by a numeric column), or "lines" (one line per row between two places, e.g. flows or links, optionally sized by a numeric column; more than about 100 lines rarely reads well on one map, so keep the heaviest flows).',
		),
		latitude_key: z
			.string()
			.optional()
			.describe('Column with the latitude in WGS84 decimal degrees. Required for "points" and "scatter_bubble".'),
		longitude_key: z
			.string()
			.optional()
			.describe(
				'Column with the longitude in WGS84 decimal degrees. Required for "points" and "scatter_bubble".',
			),
		origin_latitude_key: z
			.string()
			.optional()
			.describe(
				'Column with the latitude where each line starts, for a "lines" map. Use with origin_longitude_key, destination_latitude_key and destination_longitude_key, or use geometry_key instead.',
			),
		origin_longitude_key: z
			.string()
			.optional()
			.describe('Column with the longitude where each line starts, for a "lines" map.'),
		destination_latitude_key: z
			.string()
			.optional()
			.describe('Column with the latitude where each line ends, for a "lines" map.'),
		destination_longitude_key: z
			.string()
			.optional()
			.describe('Column with the longitude where each line ends, for a "lines" map.'),
		width_key: z
			.string()
			.optional()
			.describe(
				'Numeric column that sets the width of each line in a "lines" map (e.g. a trip count or a volume): the lightest line is the thinnest, the heaviest the thickest, on a square-root scale in between. The heaviest lines are drawn on top.',
			),
		curved: z
			.boolean()
			.optional()
			.describe(
				'Draws a "lines" map with arcs instead of straight lines, so that A→B and B→A lines do not overlap. Only applies to the origin/destination columns.',
			),
		arrows: z
			.boolean()
			.optional()
			.describe(
				'Draws an arrow in the middle of each line of a "lines" map, pointing from the origin to the destination, or along the geometry_key path. Defaults to curved: arcs show their direction, straight lines do not. Set it to false for links that have no direction.',
			),
		label_key: z
			.string()
			.optional()
			.describe('Column name used as the title of the popup shown when a point, line or region is clicked.'),
		tooltip_keys: z
			.array(z.string())
			.optional()
			.describe('Additional column names to display as label/value rows in the popup.'),
		color: z
			.string()
			.optional()
			.describe(
				'CSS color for point/bubble markers and lines, and the base color of the choropleth color scale. Defaults to the theme primary color when unset.',
			),
		radius: z
			.number()
			.min(1)
			.max(30)
			.optional()
			.describe(
				'Radius in pixels of the markers ("points"), or the largest bubble ("scatter_bubble"). Ignored by "choropleth" and "lines". Defaults to 5.',
			),
		size_key: z
			.string()
			.optional()
			.describe('Numeric column that scales the bubble radius. Required for "scatter_bubble".'),
		value_key: z
			.string()
			.optional()
			.describe('Numeric column mapped to the choropleth color scale. Required for "choropleth".'),
		color_scale: ColorScaleEnum.optional().describe(
			'How a "choropleth" maps value_key to shades: "linear" (default), "log" (log10, needs values > 0) or "quantile" (5 classes with the same number of regions). Use "log" or "quantile" when values are heavily skewed (e.g. counts per small area). Keep value_key in raw units, never log-transform it in SQL.',
		),
		region_key: z.string().optional().describe(regionKeyDescription),
		region_boundaries: z.enum(allKeys).optional().describe(regionBoundariesDescription),
		boundaries_url: z
			.string()
			.optional()
			.describe(
				'HTTPS URL to a public GeoJSON FeatureCollection of boundary polygons for a "choropleth". Prefer this over geometry_key whenever a public URL exists (countries, US states, regions, etc.) — it avoids pulling large geometry through SQL. Pair with region_key to join data rows to features, and optionally boundaries_join_property to specify which feature property to match on.',
			),
		boundaries_join_property: z
			.string()
			.optional()
			.describe(
				'Feature property name in the boundaries_url GeoJSON to match against region_key values. Optional — when omitted the join is attempted against all feature properties automatically.',
			),
		geometry_key: z
			.string()
			.optional()
			.describe(
				'Column containing a GeoJSON geometry (string or object) per row (e.g. ST_AsGeoJSON in PostGIS). For a custom "choropleth", a polygon per region: use it only when the geometry lives in the warehouse and no public URL exists — prefer boundaries_url instead. For a "lines" map, a LineString or MultiLineString per row, for paths with intermediate points; use the origin/destination columns instead for straight lines. Never fabricate or approximate shapes (e.g. bounding boxes). When no real geometry exists for the requested zones, use a "points"/"scatter_bubble" map at each area centroid instead.',
			),
		title: z
			.string()
			.describe(
				'A concise and descriptive title of what the map shows. Do not include the type of map in the title or other map configurations.',
			),
	});
}

const CHOROPLETH_BOUNDARY_MESSAGE = {
	message:
		'A choropleth needs one of: geometry_key, boundaries_url with region_key, or both region_boundaries and region_key.',
};

const choroplethHasBoundary = (
	input: Pick<Input, 'geometry_key' | 'boundaries_url' | 'region_boundaries' | 'region_key'>,
) =>
	!!input.geometry_key ||
	(!!input.boundaries_url && !!input.region_key) ||
	(!!input.region_boundaries && !!input.region_key);

const LINE_SEGMENT_KEYS = [
	'origin_latitude_key',
	'origin_longitude_key',
	'destination_latitude_key',
	'destination_longitude_key',
] as const;

const LINES_SOURCE_MESSAGE = {
	message:
		'A lines map needs origin_latitude_key, origin_longitude_key, destination_latitude_key and destination_longitude_key, or geometry_key.',
};

const LINES_EXCLUSIVE_SOURCE_MESSAGE = {
	message: 'A lines map takes either the origin/destination columns or geometry_key, not both.',
};

const linesHaveSource = (input: Input) => !!input.geometry_key || LINE_SEGMENT_KEYS.every((key) => !!input[key]);

const linesHaveSingleSource = (input: Input) => !input.geometry_key || LINE_SEGMENT_KEYS.every((key) => !input[key]);

export function buildInputSchema(customSets?: CustomBoundarySet[]) {
	const base = buildInputObjectSchema(customSets);
	const schemas: Record<MapType, z.ZodType> = {
		points: base.required({ latitude_key: true, longitude_key: true }),
		scatter_bubble: base.required({ latitude_key: true, longitude_key: true, size_key: true }),
		choropleth: base.required({ value_key: true }).refine(choroplethHasBoundary, CHOROPLETH_BOUNDARY_MESSAGE),
		lines: base
			.refine(linesHaveSource, LINES_SOURCE_MESSAGE)
			.refine(linesHaveSingleSource, LINES_EXCLUSIVE_SOURCE_MESSAGE),
	};

	return base.superRefine((input, context) => {
		const result = schemas[input.map_type].safeParse(input);
		if (result.success) {
			return;
		}
		for (const issue of result.error.issues) {
			context.addIssue(issue);
		}
	}) as z.ZodType<Input>;
}

export const InputSchema = buildInputSchema();

/** Lists the columns `InputSchema` requires for the input's map_type that the input leaves out. */
export function getMissingMapAttributes(input: Input): string[] {
	const result = InputSchema.safeParse(withBuiltinRegionBoundaries(input));
	if (result.success) {
		return [];
	}
	return result.error.issues.flatMap(describeMissingAttribute);
}

const CHOROPLETH_BOUNDARY_ATTRIBUTES = 'region_key with region_boundaries or boundaries_url, or geometry_key';

const LINES_SOURCE_ATTRIBUTES =
	'origin_latitude_key, origin_longitude_key, destination_latitude_key and destination_longitude_key, or geometry_key';

/**
 * Only the presence of region_boundaries matters for missing columns. A project's custom set fails the
 * built-in enum, which would stop the schema before it checks the required columns.
 */
function withBuiltinRegionBoundaries(input: Input): Input {
	if (!input.region_boundaries) {
		return input;
	}
	return { ...input, region_boundaries: RegionBoundariesEnum.options[0] };
}

function describeMissingAttribute(issue: z.ZodIssue): string[] {
	if (issue.code === z.ZodIssueCode.invalid_type && issue.received === 'undefined') {
		return [issue.path.join('.')];
	}
	if (issue.message === CHOROPLETH_BOUNDARY_MESSAGE.message) {
		return [CHOROPLETH_BOUNDARY_ATTRIBUTES];
	}
	if (issue.message === LINES_SOURCE_MESSAGE.message) {
		return [LINES_SOURCE_ATTRIBUTES];
	}
	return [];
}

export const OutputSchema = z.object({
	_version: z.literal('1').optional(),
	success: z.boolean(),
	error: z.string().optional(),
	warning: z.string().optional(),
	point_count: z.number().optional(),
	region_count: z.number().optional(),
	line_count: z.number().optional(),
	dropped_row_count: z.number().optional(),
	dropped_reasons: z
		.object({
			same_origin_destination: z.number().optional(),
			invalid_coordinates: z.number().optional(),
			invalid_geometry: z.number().optional(),
		})
		.optional(),
});

export type MapType = z.infer<typeof MapTypeEnum>;
export type ColorScale = z.infer<typeof ColorScaleEnum>;
export type RegionBoundaries = string;
type BaseInput = z.infer<ReturnType<typeof buildInputObjectSchema>>;
export type Input = Omit<BaseInput, 'region_boundaries'> & { region_boundaries?: string };
export type Output = z.infer<typeof OutputSchema>;
