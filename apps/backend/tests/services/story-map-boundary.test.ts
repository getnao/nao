import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getStoryProjectId: vi.fn(async () => 'project-1'),
	getCustomBoundaries: vi.fn(),
	loadBoundarySet: vi.fn(),
	fetchBoundary: vi.fn(),
}));

vi.mock('../../src/queries/story.queries', () => ({
	getStoryProjectId: mocks.getStoryProjectId,
	getStoryByChatAndSlug: vi.fn(),
}));
vi.mock('../../src/queries/project.queries', () => ({
	getCustomBoundaries: mocks.getCustomBoundaries,
}));
vi.mock('../../src/utils/map-boundary-resolve', () => ({
	loadBoundarySet: mocks.loadBoundarySet,
	fetchBoundary: mocks.fetchBoundary,
}));

import { readClassicStoryMapBoundaries } from '../../src/services/story-map-boundary';

const SHAPES = { type: 'FeatureCollection', features: [] };
const SALES_AREAS = { key: 'sales_areas', label: 'Sales areas', joinProperty: 'code', regionKeyHint: 'area' };
const CUSTOMER_SITES = { key: 'customer_sites', label: 'Customer sites', joinProperty: 'id', regionKeyHint: 'site' };

function choropleth(boundaryAttribute: string, mapType = 'choropleth') {
	return `<map query_id="q_sales" map_type="${mapType}" region_key="area" value_key="sales" ${boundaryAttribute} />`;
}

describe('readClassicStoryMapBoundaries', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getCustomBoundaries.mockResolvedValue([SALES_AREAS, CUSTOMER_SITES]);
		mocks.loadBoundarySet.mockResolvedValue({ geojson: SHAPES, joinProps: ['code'] });
		mocks.fetchBoundary.mockResolvedValue(SHAPES);
	});

	it.each([
		[
			'a project set the story names',
			choropleth('region_boundaries="sales_areas"'),
			{ sales_areas: { geojson: SHAPES, joinProperties: ['code'] } },
		],
		[
			'a boundaries file the story links to',
			choropleth('boundaries_url="https://example.com/areas.geojson"'),
			{ 'https://example.com/areas.geojson': { geojson: SHAPES, joinProperties: [] } },
		],
		['a built-in set, which loads from its public URL', choropleth('region_boundaries="world_countries"'), {}],
		['a map that draws no regions', choropleth('region_boundaries="sales_areas"', 'points'), {}],
	])('loads %s', async (_label, code, expected) => {
		await expect(readClassicStoryMapBoundaries('story-1', code)).resolves.toEqual(expected);
		expect(mocks.loadBoundarySet).not.toHaveBeenCalledWith('customer_sites', expect.anything());
	});
});
