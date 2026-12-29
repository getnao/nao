import { createElement, lazy, Suspense } from 'react';
import type { ComponentType, ReactNode } from 'react';
import type { BarChartProps } from './story-kit/bar-chart';
import type { BrandHeaderProps } from './story-kit/brand-header';
import type { CanvasProps } from './story-kit/canvas';
import type { GenericChartProps } from './story-kit/chart';
import type { DataTableProps } from './story-kit/data-table';
import type { KpiCardProps } from './story-kit/kpi-card';
import type { LineChartProps } from './story-kit/line-chart';
import type { PointMapProps } from './story-kit/point-map';
import type { SlidesProps } from './story-kit/slides';

export type { BarChartProps } from './story-kit/bar-chart';
export type { BlockProps } from './story-kit/block';
export { Block, BlockState } from './story-kit/block';
export type { BrandHeaderProps } from './story-kit/brand-header';
export type { CanvasProps } from './story-kit/canvas';
export type { ChartAxisProps } from './story-kit/block-config';
export type { SeriesInput } from '@nao/shared/story-kit-block';
export type { GenericChartProps } from './story-kit/chart';
export type { ChartProps } from './story-kit/chart-shared';
export { seriesColorAt as seriesColor } from '@nao/shared/chart-types';
export type { ColumnInput, DataTableProps } from './story-kit/data-table';
export type { FormatOptions, ValueFormat } from './story-kit/format';
export { formatNumber } from './story-kit/format';
export type {
	MapBoundaryState,
	QueryDataResult,
	QueryDataState,
	UseQueryDataOptions,
	UseSqlOptions,
} from './story-kit/hooks';
export { useMapBoundary, useMapTiles, useQueryData, useSql, useStoryTheme } from './story-kit/hooks';
export type { ImageProps } from './story-kit/image';
export { Image } from './story-kit/image';
export type { StoryQueryFilters, StoryQueryFilterValue, StoryQueryParams } from '@nao/shared/story-query-inputs';
export type { StoryModel, StoryModelResult } from '@nao/shared/story-models';
export type { KpiCardProps } from './story-kit/kpi-card';
export type { LineChartProps } from './story-kit/line-chart';
export type { MapTileLayer } from './story-kit/map-tiles';
export type { MarkTooltipProps, TooltipCardProps } from './story-kit/mark-tooltip';
export { MarkTooltip, TooltipCard } from './story-kit/mark-tooltip';
export type { PointMapProps } from './story-kit/point-map';
export type { ModelResult, ModelsResult, UseModelOptions, UseModelRequest } from './story-kit/models';
export { useModel, useModels } from './story-kit/models';
export type { NarrativeProps } from './story-kit/narrative';
export { Narrative } from './story-kit/narrative';
export type { SelectableElement } from '@nao/shared/story-parts';
export { selectable } from '@nao/shared/story-parts';
export type { SlideProps } from './story-kit/slide';
export { Slide } from './story-kit/slide';
export type { SlidesProps } from './story-kit/slides';
export type { BlockData, BlockDataSource, Row } from './story-kit/use-block-data';
export { useBlockData } from './story-kit/use-block-data';
export type { StoryStateSetter } from './story-kit/use-story-state';
export { useSharedStoryState, useStoryState } from './story-kit/use-story-state';

const SKELETON = createElement('div', { className: 'nao-skeleton', 'aria-busy': 'true' });

/** Heavy blocks (Recharts, Leaflet, TanStack Table, deck chrome) load only when a page actually renders them. */
function lazyBlock<Props extends object>(
	load: () => Promise<{ default: ComponentType<Props> }>,
	fallback: ReactNode = SKELETON,
): ComponentType<Props> {
	const Lazy = lazy(load);
	return function LazyStoryKitBlock(props: Props) {
		return createElement(Suspense, { fallback }, createElement(Lazy, props));
	};
}

export const BarChart = lazyBlock<BarChartProps>(() =>
	import('./story-kit/bar-chart').then((module) => ({ default: module.BarChart })),
);
export const BrandHeader = lazyBlock<BrandHeaderProps>(
	() => import('./story-kit/brand-header').then((module) => ({ default: module.BrandHeader })),
	null,
);
export const Canvas = lazyBlock<CanvasProps>(() =>
	import('./story-kit/canvas').then((module) => ({ default: module.Canvas })),
);
export const Chart = lazyBlock<GenericChartProps>(() =>
	import('./story-kit/chart').then((module) => ({ default: module.Chart })),
);
export const DataTable = lazyBlock<DataTableProps>(() =>
	import('./story-kit/data-table').then((module) => ({ default: module.DataTable })),
);
export const KpiCard = lazyBlock<KpiCardProps>(() =>
	import('./story-kit/kpi-card').then((module) => ({ default: module.KpiCard })),
);
export const LineChart = lazyBlock<LineChartProps>(() =>
	import('./story-kit/line-chart').then((module) => ({ default: module.LineChart })),
);
export const MapTiles = lazyBlock<Record<string, never>>(
	() => import('./story-kit/map-tiles').then((module) => ({ default: module.MapTiles })),
	null,
);
export const PointMap = lazyBlock<PointMapProps>(() =>
	import('./story-kit/point-map').then((module) => ({ default: module.PointMap })),
);
export const Slides = lazyBlock<SlidesProps>(() =>
	import('./story-kit/slides').then((module) => ({ default: module.Slides })),
);
