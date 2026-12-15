// @vitest-environment jsdom

import { LINE_CASING_EXTRA_WIDTH, LINE_DIM_OPACITY, LINE_MAX_WIDTH, LINE_MIN_WIDTH, LINE_OPACITY } from '@nao/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { displayMap } from '@nao/shared/tools';
import type { MapPoint } from '@nao/shared';

import MapView from '@/components/tool-calls/display-map-view';
import { InlinedMapBoundariesProvider } from '@/contexts/inlined-map-boundaries';

const { FakeMap, FakePopup, createdMaps } = vi.hoisted(() => {
	const maps: InstanceType<typeof FakeMapClass>[] = [];

	class FakeMapClass {
		camera = { center: { lng: 0, lat: 0 }, zoom: 0, bearing: 0, pitch: 0 };
		handlers = new Map<string, ((event?: unknown) => void)[]>();
		layers = new Set<string>();
		canvas = document.createElement('canvas');
		jumpTo = vi.fn((camera: Partial<FakeMapClass['camera']>) => Object.assign(this.camera, camera));
		fitBounds = vi.fn();
		setPaintProperty = vi.fn();

		constructor() {
			maps.push(this);
		}

		on(event: string, layerOrHandler: string | ((event?: unknown) => void), handler?: (event?: unknown) => void) {
			const key = typeof layerOrHandler === 'string' ? `${event}:${layerOrHandler}` : event;
			const listener = typeof layerOrHandler === 'function' ? layerOrHandler : handler;
			if (listener) {
				this.handlers.set(key, [...(this.handlers.get(key) ?? []), listener]);
			}
		}

		emit(event: string, payload?: unknown, layerId?: string) {
			const key = layerId ? `${event}:${layerId}` : event;
			this.handlers.get(key)?.forEach((listener) => listener(payload));
		}

		getStyle() {
			return {
				layers: [
					{ id: 'background', type: 'background' },
					{ id: 'road-primary', type: 'line' },
					{ id: 'place-city', type: 'symbol' },
				],
			};
		}
		getCenter() {
			return this.camera.center;
		}
		getZoom() {
			return this.camera.zoom;
		}
		getBearing() {
			return this.camera.bearing;
		}
		getPitch() {
			return this.camera.pitch;
		}
		getContainer() {
			return document.createElement('div');
		}
		getCanvas() {
			return this.canvas;
		}
		getSource() {
			return undefined;
		}
		getLayer(id: string) {
			return this.layers.has(id) ? { id } : undefined;
		}
		addControl() {}
		hasImage() {
			return false;
		}
		addImage = vi.fn();
		addSource = vi.fn();
		addLayer = vi.fn(
			(
				layer: { id: string; layout?: Record<string, unknown>; paint?: Record<string, unknown> },
				_beforeId?: string,
			) => {
				this.layers.add(layer.id);
			},
		);
		remove() {}
	}

	class FakePopupClass {
		setLngLat() {
			return this;
		}
		setDOMContent() {
			return this;
		}
		addTo() {
			return this;
		}
		remove() {
			return this;
		}
	}

	return { FakeMap: FakeMapClass, FakePopup: FakePopupClass, createdMaps: maps };
});

vi.mock('@/lib/maplibre', () => ({
	maplibregl: { Map: FakeMap, NavigationControl: class {}, Popup: FakePopup },
}));

vi.mock('@/main', () => ({
	trpc: {
		project: {
			getMapBoundaries: {
				queryOptions: () => ({ queryKey: ['map-boundaries'], queryFn: () => new Promise(() => {}) }),
			},
		},
	},
}));

const CONFIG: displayMap.Input = {
	query_id: 'query',
	title: 'Stores',
	map_type: 'points',
	latitude_key: 'lat',
	longitude_key: 'lng',
};
const CHOROPLETH_CONFIG: displayMap.Input = {
	query_id: 'query',
	title: 'Regions',
	map_type: 'choropleth',
	region_boundaries: 'world_countries',
	region_key: 'country',
	value_key: 'sales',
};
const PARIS: MapPoint[] = [{ latitude: 48.85, longitude: 2.35, row: {} }];
const TOKYO: MapPoint[] = [{ latitude: 35.68, longitude: 139.69, row: {} }];

let setNearViewport: (isIntersecting: boolean) => void = () => {};

beforeEach(() => {
	vi.stubGlobal(
		'IntersectionObserver',
		class {
			constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
				setNearViewport = (isIntersecting) => act(() => callback([{ isIntersecting }]));
			}
			observe() {}
			disconnect() {}
		},
	);
});

afterEach(() => {
	cleanup();
	createdMaps.length = 0;
	vi.unstubAllGlobals();
});

describe('MapView camera across viewport releases', () => {
	it('restores the camera the user left when the map comes back', () => {
		renderMap(PARIS);
		setNearViewport(true);
		const firstMap = lastMap();
		act(() => firstMap.emit('style.load'));
		firstMap.camera = { center: { lng: 5, lat: 45 }, zoom: 9, bearing: 10, pitch: 20 };

		setNearViewport(false);
		setNearViewport(true);
		act(() => lastMap().emit('style.load'));

		expect(lastMap()).not.toBe(firstMap);
		expect(lastMap().jumpTo).toHaveBeenCalledWith(firstMap.camera);
		expect(lastMap().fitBounds).not.toHaveBeenCalled();
	});

	it('does not save the default camera of a map released before its style loaded', () => {
		renderMap(PARIS);
		setNearViewport(true);

		setNearViewport(false);
		setNearViewport(true);
		act(() => lastMap().emit('style.load'));

		expect(lastMap().jumpTo).not.toHaveBeenCalled();
		expect(lastMap().fitBounds).toHaveBeenCalledOnce();
	});

	it('fits the new data instead of restoring the camera when data changed off-screen', () => {
		const { rerender } = renderMap(PARIS);
		setNearViewport(true);
		act(() => lastMap().emit('style.load'));
		setNearViewport(false);

		rerender(<MapView points={TOKYO} rows={[]} config={CONFIG} customBoundaries={[]} />);
		setNearViewport(true);
		act(() => lastMap().emit('style.load'));

		expect(lastMap().jumpTo).not.toHaveBeenCalled();
		expect(lastMap().fitBounds).toHaveBeenCalledOnce();
	});

	it('restores the camera of a choropleth while its boundary sets are still loading', () => {
		renderWithQueryClient(<MapView points={[]} rows={[]} config={CHOROPLETH_CONFIG} />);
		setNearViewport(true);
		const firstMap = lastMap();
		act(() => firstMap.emit('style.load'));
		firstMap.camera = { center: { lng: 5, lat: 45 }, zoom: 9, bearing: 10, pitch: 20 };

		setNearViewport(false);
		setNearViewport(true);
		act(() => lastMap().emit('style.load'));

		expect(lastMap().jumpTo).toHaveBeenCalledWith(firstMap.camera);
	});
});

describe('MapView choropleth', () => {
	it('draws the regions of shapes its page received, without fetching the signed-in boundary routes', () => {
		const fetchBoundaries = vi.fn();
		vi.stubGlobal('fetch', fetchBoundaries);
		const north = {
			type: 'Feature' as const,
			properties: { code: 'north' },
			geometry: {
				type: 'Polygon' as const,
				coordinates: [
					[
						[0, 0],
						[1, 0],
						[1, 1],
						[0, 0],
					],
				],
			},
		};
		const salesAreas = {
			geojson: { type: 'FeatureCollection' as const, features: [north] },
			joinProperties: ['code'],
		};
		renderWithQueryClient(
			<InlinedMapBoundariesProvider value={{ sales_areas: salesAreas }}>
				<MapView
					points={[]}
					rows={[{ area: 'north', sales: 3 }]}
					config={{ ...CHOROPLETH_CONFIG, region_boundaries: 'sales_areas', region_key: 'area' }}
				/>
			</InlinedMapBoundariesProvider>,
		);
		setNearViewport(true);
		act(() => lastMap().emit('style.load'));

		expect(lastMap().addSource).toHaveBeenCalledWith(
			'query-regions',
			expect.objectContaining({ data: expect.objectContaining({ features: [expect.anything()] }) }),
		);
		expect(fetchBoundaries).not.toHaveBeenCalled();
	});
});

describe('MapView lines', () => {
	const LINES_CONFIG: displayMap.Input = {
		query_id: 'query',
		title: 'Flows',
		map_type: 'lines',
		origin_latitude_key: 'from_lat',
		origin_longitude_key: 'from_lng',
		destination_latitude_key: 'to_lat',
		destination_longitude_key: 'to_lng',
		width_key: 'trips',
	};
	const FLOWS = [
		{ from_lat: 45.76, from_lng: 4.84, to_lat: 45.19, to_lng: 5.72, trips: 8 },
		{ from_lat: 45.76, from_lng: 4.84, to_lat: 45.9, to_lng: 6.13, trips: 4 },
	];

	it('draws cased lines, deduplicated endpoints, and hit layer below basemap symbol labels, and fits them', () => {
		renderWithQueryClient(<MapView points={[]} rows={FLOWS} config={LINES_CONFIG} customBoundaries={[]} />);
		setNearViewport(true);
		act(() => lastMap().emit('style.load'));

		const [lineSourceId, lineSource] = lastMap().addSource.mock.calls[0];
		const [endpointSourceId, endpointSource] = lastMap().addSource.mock.calls[1];
		expect(lineSourceId).toBe('query-lines');
		expect(
			lineSource.data.features.map((feature: { properties: { width: number } }) => feature.properties.width),
		).toEqual([LINE_MIN_WIDTH, LINE_MAX_WIDTH]);
		expect(endpointSourceId).toBe('query-line-endpoints');
		expect(endpointSource.data.features).toHaveLength(3);
		expect(
			lastMap().addLayer.mock.calls.map(([layer, beforeId]) => [layer.id, layer.paint?.['line-width'], beforeId]),
		).toEqual([
			['query-lines-casing', ['+', ['get', 'width'], LINE_CASING_EXTRA_WIDTH], 'place-city'],
			['query-lines-line', ['get', 'width'], 'place-city'],
			['query-line-endpoints', undefined, 'place-city'],
			['query-lines-hit', ['+', ['get', 'width'], 8], 'place-city'],
		]);
		expect(lastMap().fitBounds).toHaveBeenCalledWith(
			[
				[4.84, 45.19],
				[6.13, 45.9],
			],
			expect.anything(),
		);
	});

	it('adds an arrow layer with halo under the hit layer along each curved line', () => {
		renderWithQueryClient(
			<MapView points={[]} rows={FLOWS} config={{ ...LINES_CONFIG, curved: true }} customBoundaries={[]} />,
		);
		setNearViewport(true);
		act(() => lastMap().emit('style.load'));

		const [, arrowSource] = lastMap().addSource.mock.calls[2];
		const [arrowLayer, beforeId] = lastMap().addLayer.mock.calls[4];
		expect(arrowSource.data.features).toHaveLength(FLOWS.length);
		expect(arrowLayer.layout?.['icon-rotate']).toEqual(['get', 'angle']);
		expect(arrowLayer.paint?.['icon-opacity']).toBe(LINE_OPACITY);
		expect(arrowLayer.paint?.['icon-halo-width']).toBeGreaterThan(0);
		expect(beforeId).toBe('query-lines-hit');
		expect(lastMap().addImage).toHaveBeenCalledOnce();
	});

	it('highlights the hovered line and dims sibling lines until mouseleave', () => {
		renderWithQueryClient(
			<MapView points={[]} rows={FLOWS} config={{ ...LINES_CONFIG, curved: true }} customBoundaries={[]} />,
		);
		setNearViewport(true);
		const map = lastMap();
		act(() => map.emit('style.load'));
		map.setPaintProperty.mockClear();

		map.emit(
			'mousemove',
			{ features: [{ properties: { index: 1, tip: '{"label":"Lyon → Grenoble","rows":[]}' } }], lngLat: [5, 45] },
			'query-lines-hit',
		);

		expect(map.setPaintProperty).toHaveBeenCalledWith('query-lines-line', 'line-opacity', [
			'case',
			['==', ['get', 'index'], 1],
			1,
			LINE_DIM_OPACITY,
		]);
		expect(map.setPaintProperty).toHaveBeenCalledWith('query-line-arrows', 'icon-opacity', [
			'case',
			['==', ['get', 'index'], 1],
			1,
			LINE_DIM_OPACITY,
		]);

		map.setPaintProperty.mockClear();
		map.emit('mouseleave', undefined, 'query-lines-hit');

		expect(map.setPaintProperty).toHaveBeenCalledWith('query-lines-line', 'line-opacity', LINE_OPACITY);
		expect(map.setPaintProperty).toHaveBeenCalledWith('query-line-arrows', 'icon-opacity', LINE_OPACITY);
	});

	it.each([
		{
			variant: 'shows the metric title and 3-stop width legend with width_key',
			config: LINES_CONFIG,
			title: 'Trips',
			labels: ['4', '5', '8'],
		},
		{
			variant: 'shows no legend without width_key',
			config: { ...LINES_CONFIG, width_key: undefined },
			title: undefined,
			labels: [],
		},
	])('$variant', ({ config, title, labels }) => {
		const { container } = renderWithQueryClient(
			<MapView points={[]} rows={FLOWS} config={config} customBoundaries={[]} />,
		);

		expect([...container.querySelectorAll('.font-mono')].map((label) => label.textContent)).toEqual(labels);
		if (title) {
			expect(container.textContent).toContain(title);
		}
	});
});

function renderMap(points: MapPoint[]) {
	return renderWithQueryClient(<MapView points={points} rows={[]} config={CONFIG} customBoundaries={[]} />);
}

function renderWithQueryClient(element: ReactNode) {
	const queryClient = new QueryClient();
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
	return render(element, { wrapper });
}

function lastMap() {
	return createdMaps[createdMaps.length - 1];
}
