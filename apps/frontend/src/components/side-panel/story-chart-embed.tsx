import { resolveDataKey } from '@nao/shared';
import { countPlottedRows } from '@nao/shared/chart-series';
import { usesDefaultChartAspect } from '@nao/shared/chart-types';
import { extractParameterIds } from '@nao/shared/story-parameter-template';
import { partAttributes } from '@nao/shared/story-parts';
import { Code, Pencil } from 'lucide-react';
import { memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { StoryBlockDragContext } from './story-editor-drag-context';
import { StoryEmbedFallback } from './story-embed-fallback';
import type { ChartType } from '@nao/shared/chart-types';
import type { ParsedChartBlock } from '@nao/shared/story-segments';
import type { displayChart } from '@nao/shared/tools';

import type { ChartEditorView } from '@/components/tool-calls/display-chart-edit-dialog';
import {
	StoryChartFilterFailure,
	StoryChartQueryView,
	StoryQueryFilterBadge,
	StoryQueryFilterError,
} from '@/components/side-panel/story-chart-query';
import { ChartDisplay } from '@/components/tool-calls/display-chart';
import { LazyChartConfigEditDialog } from '@/components/tool-calls/lazy-edit-dialogs';
import { Button } from '@/components/ui/button';
import { useStoryChartEdit } from '@/contexts/story-chart-edit';
import { useStoryEmbedData } from '@/contexts/story-embed-data';
import { useIsDarkMode } from '@/contexts/theme.provider';
import { useStoryFilterHover, useStoryQuerySql } from '@/contexts/story-query-sql';
import { useSourceQuery } from '@/hooks/use-source-query';
import { useStoryChartSourceQuery } from '@/hooks/use-story-chart-source-query';
import { resolveChartPaletteHexes } from '@/lib/chart-palette';
import { sortByDateKey } from '@/lib/charts.utils';
import { cn } from '@/lib/utils';

const STORY_CHART_HEIGHT_CLASS = 'h-72';
export const STORY_CHART_DEFAULT_HEIGHT = 288;
const EMPTY_ROWS: Record<string, unknown>[] = [];

type ChartBlock = ParsedChartBlock;

export const StoryChartEmbed = memo(function StoryChartEmbed({
	chart,
	dragHandle,
	dragHandlePlacement = 'trailing',
	isSelected,
}: {
	chart: ChartBlock;
	dragHandle?: React.ReactNode;
	dragHandlePlacement?: 'leading' | 'trailing';
	isSelected?: boolean;
}) {
	const embedData = useStoryEmbedData();
	const storyBlockDrag = useContext(StoryBlockDragContext);
	const embedSourceData = embedData?.[chart.queryId];
	const { sourceData: agentSourceData } = useSourceQuery(embedSourceData ? undefined : chart.queryId);
	const sourceData = embedSourceData ?? agentSourceData;

	const data = useMemo(
		() =>
			sourceData?.data && chart.xAxisType === 'date'
				? sortByDateKey(sourceData.data, resolveDataKey(sourceData.data, chart.xAxisKey))
				: (sourceData?.data ?? []),
		[sourceData?.data, chart.xAxisType, chart.xAxisKey],
	);

	if (!sourceData?.data || sourceData.data.length === 0) {
		return (
			<StoryChartFilterFailure queryId={chart.queryId}>
				<StoryEmbedFallback dragHandle={dragHandle} dragHandlePlacement={dragHandlePlacement}>
					Chart data unavailable (query: {chart.queryId})
				</StoryEmbedFallback>
			</StoryChartFilterFailure>
		);
	}

	if (chart.series.length === 0) {
		return (
			<StoryEmbedFallback dragHandle={dragHandle} dragHandlePlacement={dragHandlePlacement}>
				No series configured for chart
			</StoryEmbedFallback>
		);
	}

	const xAxisType = chart.xAxisType === 'number' ? 'number' : ('category' as const);
	const isKpi = chart.chartType === 'kpi_card';
	const kpiLeadingHandle = isKpi && dragHandlePlacement === 'leading' ? dragHandle : undefined;

	return (
		<StoryChartEmbedShell
			chart={chart}
			availableColumns={sourceData.columns ?? []}
			data={sourceData.data ?? []}
			dragHandle={kpiLeadingHandle ? undefined : dragHandle}
			dragHandlePlacement={dragHandlePlacement}
		>
			<ChartDisplay
				data={data}
				chartType={chart.chartType as ChartType}
				xAxisKey={chart.xAxisKey}
				xAxisType={xAxisType}
				xAxisLabel={chart.xAxisLabel}
				series={chart.series}
				title={chart.title}
				yAxisMin={chart.yAxisMin}
				yAxisMax={chart.yAxisMax}
				yAxisLabel={chart.yAxisLabel}
				yAxisRightMin={chart.yAxisRightMin}
				yAxisRightMax={chart.yAxisRightMax}
				yAxisRightLabel={chart.yAxisRightLabel}
				showDataLabels={chart.showDataLabels}
				showLegend={chart.showLegend}
				comparisonMode={chart.comparisonMode}
				normalSize
				hideTotal={chart.hideTotal}
				breakdownKey={chart.breakdownKey}
				breakdownLimit={chart.breakdownLimit}
				height={chart.height}
				defaultHeight={STORY_CHART_DEFAULT_HEIGHT}
				kpiLeadingSlot={kpiLeadingHandle}
				disableTooltip={isSelected || storyBlockDrag?.isDragging === true}
				className={cn(isKpi && storyBlockDrag != null && 'select-none')}
			/>
		</StoryChartEmbedShell>
	);
});

interface StoryChartEmbedShellProps {
	chart: ChartBlock;
	availableColumns: string[];
	data?: Record<string, unknown>[];
	dragHandle?: React.ReactNode;
	dragHandlePlacement?: 'leading' | 'trailing';
	children: React.ReactNode;
}

/**
 * Wraps a rendered chart with an "Edit chart" button when the surrounding story
 * context provides a save handler.
 */
export function StoryChartEmbedShell({
	chart,
	availableColumns,
	data,
	dragHandle,
	dragHandlePlacement = 'trailing',
	children,
}: StoryChartEmbedShellProps) {
	const edit = useStoryChartEdit();
	const querySqlSource = useStoryQuerySql();
	const paletteScopeRef = useRef<HTMLDivElement>(null);
	const isDarkMode = useIsDarkMode();
	const [isEditOpen, setIsEditOpen] = useState(false);
	const [editorView, setEditorView] = useState<ChartEditorView>('chart');
	const [showQuery, setShowQuery] = useState(false);
	const [palette, setPalette] = useState<string[] | undefined>();
	const canEdit = Boolean(edit && chart.rawTag && !usesStoryParameters(chart.rawTag));
	const sourceQuery = useStoryChartSourceQuery({
		queryId: chart.queryId,
		story: edit?.story,
		columns: availableColumns,
		data: data ?? EMPTY_ROWS,
		enabled: canEdit && isEditOpen,
	});
	const canOpenQueryEditor = canEdit && (sourceQuery !== null || Boolean(edit?.story));
	const canViewQuery = canOpenQueryEditor || Boolean(querySqlSource);
	const filterStatus = querySqlSource?.queryFilterStatuses?.[chart.queryId];
	const isFaded = useIsFadedByFilterHover(querySqlSource?.filterTargets?.[chart.queryId]);
	const filterBadge = filterStatus ? <StoryQueryFilterBadge status={filterStatus} /> : null;

	const config = useMemo(
		() => ({
			query_id: chart.queryId,
			chart_type: chart.chartType as ChartType,
			x_axis_key: chart.xAxisKey,
			x_axis_type: (chart.xAxisType || null) as displayChart.XAxisType | null,
			x_axis_label: chart.xAxisLabel,
			series: chart.series.map((s) => ({
				data_key: s.data_key,
				color: s.color || undefined,
				label: s.label,
				is_total: s.is_total,
				value_format: s.value_format,
				series_type: s.series_type,
				y_axis: s.y_axis,
			})),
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
		}),
		[chart],
	);

	const isKpi = chart.chartType === 'kpi_card';
	const plottedRowCount = countPlottedRows(data ?? EMPTY_ROWS, chart.xAxisKey, chart.breakdownKey);
	const usesFixedStoryHeight =
		!showQuery &&
		usesDefaultChartAspect({
			chartType: chart.chartType,
			rowCount: plottedRowCount,
			requestedHeight: chart.height,
			defaultHeight: STORY_CHART_DEFAULT_HEIGHT,
		});
	const openEditor = (view: ChartEditorView) => {
		setEditorView(view);
		setPalette(resolveChartPaletteHexes(paletteScopeRef.current));
		setIsEditOpen(true);
	};

	useEffect(() => {
		if (isEditOpen) {
			setPalette(resolveChartPaletteHexes(paletteScopeRef.current));
		}
	}, [isEditOpen, isDarkMode]);
	const editButton = canEdit ? (
		<Button
			variant='ghost-muted'
			size='icon-xs'
			onClick={() => openEditor('chart')}
			title='Edit chart'
			className='shrink-0 hover:bg-accent hover:rounded-full'
		>
			<Pencil className='size-3.5' />
		</Button>
	) : null;
	const queryButton = canViewQuery ? (
		<Button
			variant='ghost-muted'
			size='icon-xs'
			onClick={() => (canOpenQueryEditor ? openEditor('query') : setShowQuery((current) => !current))}
			title={canOpenQueryEditor ? 'Edit SQL query' : showQuery ? 'Hide SQL query' : 'View SQL query'}
			className={cn('shrink-0 hover:bg-accent hover:rounded-full', showQuery && 'bg-accent rounded-full')}
		>
			<Code className='size-3.5' />
		</Button>
	) : null;

	return (
		<div
			ref={paletteScopeRef}
			className={cn('my-2 flex flex-col gap-4 transition-opacity duration-500 ease-out', isFaded && 'opacity-30')}
		>
			{!isKpi && (canEdit || canViewQuery || dragHandle != null || chart.title) && (
				<div className='flex w-full items-center justify-between gap-2'>
					<div className='flex min-w-0 flex-1 items-center gap-1'>
						{dragHandlePlacement === 'leading' ? dragHandle : null}
						{chart.title ? (
							<span
								className='text-sm font-medium text-foreground min-w-0 truncate'
								{...partAttributes({ kind: 'title' })}
							>
								{chart.title}
							</span>
						) : null}
					</div>
					<div className='flex shrink-0 items-center gap-1'>
						{dragHandlePlacement === 'leading' ? null : dragHandle}
						{filterBadge}
						{queryButton}
						{editButton}
					</div>
				</div>
			)}
			<div
				className={cn(
					'relative',
					usesFixedStoryHeight && STORY_CHART_HEIGHT_CLASS,
					isKpi && showQuery && 'pt-8',
				)}
			>
				{showQuery && querySqlSource ? (
					<StoryChartQueryView queryId={chart.queryId} source={querySqlSource} />
				) : (
					children
				)}
				{isKpi && ((dragHandlePlacement !== 'leading' && dragHandle != null) || canViewQuery || canEdit) && (
					<div className='absolute top-0 right-0 z-10 flex items-center gap-1'>
						{dragHandlePlacement === 'leading' ? null : dragHandle}
						{filterBadge}
						{queryButton}
						{editButton}
					</div>
				)}
			</div>
			{filterStatus?.state === 'failed' && !showQuery && (
				<StoryQueryFilterError
					error={filterStatus.error}
					onViewQuery={() => (canOpenQueryEditor ? openEditor('query') : setShowQuery(true))}
				/>
			)}
			{canEdit && edit && chart.rawTag && (
				<LazyChartConfigEditDialog
					open={isEditOpen}
					onOpenChange={setIsEditOpen}
					config={config}
					availableColumns={availableColumns}
					data={data}
					palette={palette}
					isSaving={edit.isSaving}
					onSave={(next) => edit.saveChart(chart.rawTag!, next)}
					description={edit.saveDescription}
					sourceQuery={sourceQuery}
					initialView={editorView}
				/>
			)}
		</div>
	);
}

/** While the reader hovers a story filter, the charts it cannot change fade. */
function useIsFadedByFilterHover(filterIds: string[] | undefined): boolean {
	const hoveredFilterId = useStoryFilterHover()?.hoveredFilterId;
	return hoveredFilterId ? !filterIds?.includes(hoveredFilterId) : false;
}

/** The visual editor rebuilds the tag from resolved values, which would drop `{{ params.<id> }}` placeholders. */
function usesStoryParameters(rawTag: string): boolean {
	return extractParameterIds(rawTag).length > 0;
}
