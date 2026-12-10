import { computeKpiComparison, DEFAULT_COLORS } from '@nao/shared';
import {
	chartTypeSupportsAxisLabels,
	chartTypeSupportsComboSeries,
	isBuiltinChartType,
	isPercentStackedChartType,
	isStackedChartType,
	resolveShowDataLabels,
} from '@nao/shared/chart-types';
import { chartTypeSupportsBreakdown } from '@nao/shared/chart-series';
import { displayChart } from '@nao/shared/tools';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChartArea, ChartBar, ChartColumn, ChartColumnIncreasing, ChartLine, Minus, Plus, Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { usePanelRef } from 'react-resizable-panels';

import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { ResizablePanel, ResizablePanelGroup, ResizableSeparator } from '../ui/resizable';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Switch } from '../ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { ChartEditorDataPanel, ChartEditorDataRail } from './chart-editor-data-panel';
import { ChartEditorPreview } from './chart-editor-preview';
import { ChartEditorQueryPane } from './chart-editor-query-pane';
import { ChartTypePicker, chartTypeLabel } from './chart-type-picker';
import { SeriesColorPicker } from './series-color-picker';
import type { ChartEditorQuerySource } from './chart-editor-data-panel';
import type { ColumnValueKind } from '@/lib/chart-selection-summary';
import type { SourceQuery } from '@/lib/execute-sql-messages';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { executeSql } from '@nao/shared/tools';
import type { ChartType } from '@nao/shared/chart-types';
import type { StoryTheme } from '@nao/shared/story-theme';
import type { UIMessage, UIToolPart } from '@nao/backend/chat';
import type { NumberFormatControls, NumberStyle } from '@/lib/number-format-controls';
import { StoryThemeProvider } from '@/components/story-theme-provider';
import { acceptNumericKind, useColumnDropTarget, useDraggedColumnKind } from '@/hooks/use-column-drag';
import { describeSemanticQueryFreshness, useSemanticQueryFreshness } from '@/hooks/use-semantic-query-freshness';
import { isSemanticSourceQuery } from '@/lib/execute-sql-messages';
import { trpc } from '@/main';
import { cn } from '@/lib/utils';
import { resolveCssVariableColorHex } from '@/lib/css-color';
import {
	controlsForStyle,
	convertCustomFormat,
	isSameValueFormat,
	MAX_FORMAT_DIGITS,
	NUMBER_FORMAT_PRESETS,
	parseNumberFormat,
	toD3Format,
} from '@/lib/number-format-controls';
import { summarizeChartSelection } from '@/lib/chart-selection-summary';
import { useAgentContext, useAgentMessagesGetter, useOptionalAgentContext } from '@/contexts/agent.provider';

const X_AXIS_TYPE_OPTIONS: { value: NonNullable<displayChart.XAxisType> | 'auto'; label: string }[] = [
	{ value: 'auto', label: 'Auto' },
	{ value: 'category', label: 'Category' },
	{ value: 'date', label: 'Date' },
	{ value: 'number', label: 'Number' },
];

const COMPARISON_MODE_OPTIONS: { value: displayChart.ComparisonMode; label: string }[] = [
	{ value: 'none', label: 'None' },
	{ value: 'percentage', label: 'Percentage' },
	{ value: 'variation', label: 'Variation' },
	{ value: 'absolute', label: 'Absolute' },
];

const SERIES_TYPE_OPTIONS: { value: displayChart.SeriesType; label: string; icon: LucideIcon }[] = [
	{ value: 'bar', label: 'Bar', icon: ChartColumnIncreasing },
	{ value: 'line', label: 'Line', icon: ChartLine },
	{ value: 'area', label: 'Area', icon: ChartArea },
];

const Y_AXIS_RANGE_UNSUPPORTED_CHART_TYPES = new Set<ChartType>([
	'pie',
	'kpi_card',
	'radar',
	'horizontal_bar',
	'horizontal_bar_100',
]);

type EditableChartInput = Omit<displayChart.KpiCardInput, 'chart_type'> & { chart_type: ChartType };

/** Maps a 100% stacked type back to its absolute-stacked counterpart, so the type dropdown stays clean. */
function baseChartType(type: ChartType): ChartType {
	if (type === 'stacked_bar_100') {
		return 'stacked_bar';
	}
	if (type === 'stacked_area_100') {
		return 'stacked_area';
	}
	if (type === 'horizontal_bar_100') {
		return 'horizontal_bar';
	}
	return type;
}

/** Maps a stacked type to its 100% (normalized) counterpart. */
function percentChartType(type: ChartType): ChartType {
	if (type === 'stacked_bar' || type === 'stacked_bar_100') {
		return 'stacked_bar_100';
	}
	if (type === 'stacked_area' || type === 'stacked_area_100') {
		return 'stacked_area_100';
	}
	if (type === 'horizontal_bar' || type === 'horizontal_bar_100') {
		return 'horizontal_bar_100';
	}
	return type;
}

/** Shifts open Format-panel indexes to stay aligned after the series at `removedIndex` is removed. */
function remapOpenIndexesAfterRemoval(openIndexes: Set<number>, removedIndex: number): Set<number> {
	const next = new Set<number>();
	for (const openIndex of openIndexes) {
		if (openIndex === removedIndex) {
			continue;
		}
		next.add(openIndex > removedIndex ? openIndex - 1 : openIndex);
	}
	return next;
}

interface ChartConfigEditDialogProps extends Omit<
	ChartConfigEditFormProps,
	'id' | 'onSaved' | 'onDraftChange' | 'className'
> {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	isSaving?: boolean;
	description?: string;
	sourceQuery?: SourceQuery | null;
	initialView?: ChartEditorView;
	previewTheme?: StoryTheme;
}

export type ChartEditorView = 'chart' | 'query';

type QueryEditorState = 'unopened' | 'open' | 'hidden';

const EMPTY_ROWS: Record<string, unknown>[] = [];

const DATA_PANEL_DEFAULT_WIDTH = 256;
const DATA_PANEL_MIN_WIDTH = 200;
const DATA_PANEL_MAX_WIDTH = 480;
const DATA_PANEL_COLLAPSED_WIDTH = 44;
const FORM_PANEL_DEFAULT_WIDTH = 416;
const FORM_PANEL_MIN_WIDTH = 320;
const FORM_PANEL_MAX_WIDTH = 720;
const CHART_PANEL_MIN_WIDTH = 320;
const PANEL_OVERFLOW_HIDDEN = { overflow: 'hidden' } as const;
const PANEL_SCROLL_Y = { overflowY: 'auto' } as const;
const COLUMN_SELECT_TRIGGER_CLASS =
	'w-full min-w-0 bg-panel [&_svg]:text-foreground! [&_svg]:opacity-100! *:data-[slot=select-value]:block *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:truncate';

/**
 * Chart editor dialog: the query result columns on the left, the configuration form in the
 * middle and the chart space on the right. Editing the SQL swaps the form and chart space for
 * the query editor.
 */
export function ChartConfigEditDialog({
	open,
	onOpenChange,
	isSaving = false,
	description = 'Tweak the chart parameters.',
	sourceQuery,
	initialView = 'chart',
	previewTheme,
	...form
}: ChartConfigEditDialogProps) {
	const formId = useId();
	const agent = useOptionalAgentContext();
	const [draft, setDraft] = useState<EditableChartInput>(form.config);
	const [paletteHexes, setPaletteHexes] = useState<string[]>(DEFAULT_COLORS);
	const [editedOutput, setEditedOutput] = useState<executeSql.Output | null>(null);
	const [queryEditorState, setQueryEditorState] = useState<QueryEditorState>('unopened');
	const data = useMemo(
		() => (editedOutput?.data as Record<string, unknown>[] | undefined) ?? form.data ?? EMPTY_ROWS,
		[editedOutput, form.data],
	);
	const columns = editedOutput?.columns ?? form.availableColumns;
	const summary = useMemo(() => summarizeChartSelection(draft, data, paletteHexes), [draft, data, paletteHexes]);
	const unsupportedNumberFormat = findUnsupportedNumberFormat(draft.series, form.enforceExportSafeFormats ?? true);
	const editableQuery = sourceQuery && isEditableSourceQuery(sourceQuery) ? sourceQuery : null;
	const canEditQuery = Boolean(editableQuery && !agent?.isReadonly && !agent?.isRunning);
	const querySource = useChartEditorQuerySource(open && canEditQuery ? editableQuery : null);
	const dataPanelRef = usePanelRef();
	const [isDataPanelCollapsed, setIsDataPanelCollapsed] = useState(false);
	const openQueryEditor = canEditQuery ? () => setQueryEditorState('open') : undefined;
	const isEditingQuery = canEditQuery && queryEditorState === 'open';

	useEffect(() => {
		if (open) {
			setPaletteHexes(form.palette ?? resolveChartPaletteHexes());
			setEditedOutput(null);
			setQueryEditorState(initialView === 'query' ? 'open' : 'unopened');
			setIsDataPanelCollapsed(false);
		}
	}, [open, form.palette, initialView]);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className='flex h-[min(92vh,60rem)] w-[min(96vw,100rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[100rem]'>
				<DialogHeader className='shrink-0 border-b px-6 py-4'>
					<DialogTitle>Edit chart</DialogTitle>
					<DialogDescription className='text-sm text-muted-foreground font-medium'>
						{description}
					</DialogDescription>
				</DialogHeader>
				<ResizablePanelGroup orientation='horizontal' className='min-h-0 flex-1'>
					<ResizablePanel
						id='data'
						panelRef={dataPanelRef}
						defaultSize={DATA_PANEL_DEFAULT_WIDTH}
						minSize={DATA_PANEL_MIN_WIDTH}
						maxSize={DATA_PANEL_MAX_WIDTH}
						collapsible
						collapsedSize={DATA_PANEL_COLLAPSED_WIDTH}
						onResize={() => setIsDataPanelCollapsed(dataPanelRef.current?.isCollapsed() ?? false)}
						className='flex flex-col'
						style={PANEL_OVERFLOW_HIDDEN}
					>
						{isDataPanelCollapsed ? (
							<ChartEditorDataRail
								onExpand={() => dataPanelRef.current?.expand()}
								onEditQuery={openQueryEditor}
								isEditingQuery={isEditingQuery}
								querySource={querySource}
							/>
						) : (
							<ChartEditorDataPanel
								className='flex h-full'
								columns={columns}
								data={data}
								summary={summary}
								onCollapse={() => dataPanelRef.current?.collapse()}
								onEditQuery={openQueryEditor}
								isEditingQuery={isEditingQuery}
								querySource={querySource}
							/>
						)}
					</ResizablePanel>
					<ResizableSeparator />
					<ResizablePanel id='workspace' className='flex flex-col' style={PANEL_OVERFLOW_HIDDEN}>
						{canEditQuery && editableQuery && queryEditorState !== 'unopened' && (
							<ChartEditorQueryPane
								className={cn(queryEditorState === 'hidden' && 'hidden')}
								sourceQuery={editableQuery}
								onOutputChange={setEditedOutput}
								onClose={() => setQueryEditorState('hidden')}
							/>
						)}
						<div className={cn('flex min-h-0 flex-1', isEditingQuery && 'hidden')}>
							<ResizablePanelGroup orientation='horizontal' className='min-h-0 flex-1'>
								<ResizablePanel
									id='form'
									defaultSize={FORM_PANEL_DEFAULT_WIDTH}
									minSize={FORM_PANEL_MIN_WIDTH}
									maxSize={FORM_PANEL_MAX_WIDTH}
									className='select-none'
									style={PANEL_SCROLL_Y}
								>
									<ChartConfigEditForm
										{...form}
										availableColumns={columns}
										data={data}
										id={formId}
										className='p-6'
										onDraftChange={setDraft}
										onSaved={() => onOpenChange(false)}
									/>
								</ResizablePanel>
								<ResizableSeparator />
								<ResizablePanel
									id='chart'
									minSize={CHART_PANEL_MIN_WIDTH}
									className='flex flex-col'
									style={PANEL_OVERFLOW_HIDDEN}
								>
									<ThemedPreview theme={previewTheme}>
										<ChartEditorPreview
											draft={draft}
											data={data}
											columns={columns}
											summary={summary}
											palette={form.palette}
										/>
									</ThemedPreview>
								</ResizablePanel>
							</ResizablePanelGroup>
						</div>
					</ResizablePanel>
				</ResizablePanelGroup>
				<ChartConfigEditActions
					formId={formId}
					className='shrink-0 border-t px-6 py-3'
					isSaving={isSaving}
					canSave={!unsupportedNumberFormat}
					onCancel={() => onOpenChange(false)}
				/>
			</DialogContent>
		</Dialog>
	);
}

/** Only wraps when a theme is given, so a chart already inside a themed story keeps the style it inherits. */
function ThemedPreview({ theme, children }: { theme?: StoryTheme; children: ReactNode }) {
	if (!theme) {
		return children;
	}
	return (
		<StoryThemeProvider theme={theme} className='flex flex-col'>
			{children}
		</StoryThemeProvider>
	);
}

interface ChartConfigEditFormProps {
	config: EditableChartInput;
	availableColumns: string[];
	onSave: (next: EditableChartInput) => Promise<void>;
	onSaved: () => void;
	onDraftChange?: (draft: EditableChartInput) => void;
	data?: Record<string, unknown>[];
	palette?: string[];
	enforceExportSafeFormats?: boolean;
	id?: string;
	className?: string;
}

/** The chart editing fields and their validation, submitted by the dialog's footer. */
function ChartConfigEditForm({
	config,
	availableColumns,
	onSave,
	onSaved,
	onDraftChange,
	data,
	palette,
	enforceExportSafeFormats = true,
	id,
	className,
}: ChartConfigEditFormProps) {
	const [draft, setDraft] = useState<EditableChartInput>(config);
	const [yAxisMinText, setYAxisMinText] = useState(toRangeString(config.y_axis_min));
	const [yAxisMaxText, setYAxisMaxText] = useState(toRangeString(config.y_axis_max));
	const [yAxisRightMinText, setYAxisRightMinText] = useState(toRangeString(config.y_axis_right_min));
	const [yAxisRightMaxText, setYAxisRightMaxText] = useState(toRangeString(config.y_axis_right_max));
	const [heightText, setHeightText] = useState(toRangeString(config.height));
	const [error, setError] = useState<string | null>(null);
	const [openValueFormatIndexes, setOpenValueFormatIndexes] = useState<Set<number>>(new Set());
	// Chart palette resolved to hex so a series without an explicit color shows
	// the same swatch the chart draws for it. Refreshed on open for the theme.
	const [paletteHexes, setPaletteHexes] = useState<string[]>(DEFAULT_COLORS);
	const supportsYAxisRange = !Y_AXIS_RANGE_UNSUPPORTED_CHART_TYPES.has(draft.chart_type);
	const supportsAxisLabels = chartTypeSupportsAxisLabels(draft.chart_type);
	const isPercentNormalized = isPercentStackedChartType(draft.chart_type);
	const isHorizontalBar = baseChartType(draft.chart_type) === 'horizontal_bar';
	const showNormalizeToggle =
		isStackedChartType(draft.chart_type) && (!isHorizontalBar || isPercentNormalized || draft.series.length >= 2);
	const canEnableNormalize = !isHorizontalBar || draft.series.length >= 2;
	const unsupportedNumberFormat = useMemo(
		() => findUnsupportedNumberFormat(draft.series, enforceExportSafeFormats),
		[draft.series, enforceExportSafeFormats],
	);
	const canShowComparisonPill = useMemo(
		() => draft.chart_type === 'kpi_card' && hasRenderableKpiComparison(data, draft.x_axis_key, draft.series),
		[draft.chart_type, draft.x_axis_key, draft.series, data],
	);
	const isCombo = chartTypeSupportsComboSeries(draft.chart_type);
	const hasRightAxis = isCombo && displayChart.hasRightAxisSeries(draft.series);
	const hasLeftAxis = !isCombo || draft.series.some((s) => s.y_axis !== 'right');
	const draggedColumnKind = useDraggedColumnKind();
	const isDraggingSeriesColumn = draggedColumnKind !== null && acceptNumericKind(draggedColumnKind);

	useEffect(() => {
		setDraft(config);
		setYAxisMinText(toRangeString(config.y_axis_min));
		setYAxisMaxText(toRangeString(config.y_axis_max));
		setYAxisRightMinText(toRangeString(config.y_axis_right_min));
		setYAxisRightMaxText(toRangeString(config.y_axis_right_max));
		setHeightText(toRangeString(config.height));
		setError(null);
		setOpenValueFormatIndexes(new Set());
	}, [config]);

	useEffect(() => {
		setPaletteHexes(palette ?? resolveChartPaletteHexes());
	}, [palette]);

	useEffect(() => {
		onDraftChange?.(draft);
	}, [draft, onDraftChange]);

	const xAxisOptions = useMemo(() => {
		if (availableColumns.length === 0) {
			return [config.x_axis_key ?? ''];
		}
		return availableColumns;
	}, [availableColumns, config.x_axis_key]);

	const handleSubmit = async (event: React.FormEvent) => {
		event.preventDefault();
		if (unsupportedNumberFormat) {
			setError(UNSUPPORTED_NUMBER_FORMAT_MESSAGE);
			return;
		}

		const trimmedHeight = heightText.trim();
		if (draft.chart_type !== 'kpi_card' && trimmedHeight !== '') {
			const parsedHeight = Number(trimmedHeight);
			if (
				!Number.isInteger(parsedHeight) ||
				parsedHeight < displayChart.MIN_CHART_HEIGHT ||
				parsedHeight > displayChart.MAX_CHART_HEIGHT
			) {
				setError(
					`Height must be a whole number between ${displayChart.MIN_CHART_HEIGHT}px and ${displayChart.MAX_CHART_HEIGHT}px.`,
				);
				return;
			}
		}

		const normalized: EditableChartInput =
			draft.chart_type === 'kpi_card'
				? { ...draft, x_axis_key: draft.x_axis_key || '', x_axis_type: draft.x_axis_type ?? null }
				: draft;
		if (normalized.chart_type === 'kpi_card') {
			delete normalized.height;
		}
		const parsed = displayChart.InputSchema.safeParse(normalized);
		if (!parsed.success) {
			setError(parsed.error.issues[0]?.message ?? 'Invalid chart configuration.');
			return;
		}
		if (displayChart.isTableInput(parsed.data)) {
			setError('Invalid chart configuration.');
			return;
		}
		if (!isBuiltinChartType(parsed.data.chart_type)) {
			setError('Custom charts cannot be edited here.');
			return;
		}

		try {
			await onSave({ ...parsed.data, chart_type: parsed.data.chart_type });
			onSaved();
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Failed to update chart.');
		}
	};

	const updateSeriesAt = (index: number, patch: Partial<displayChart.SeriesConfig>) => {
		setDraft((prev) => ({
			...prev,
			series: prev.series.map((s, i) => (i === index ? { ...s, ...patch } : s)),
		}));
	};

	const toggleValueFormat = (index: number) => {
		setOpenValueFormatIndexes((previous) => {
			const next = new Set(previous);
			if (next.has(index)) {
				next.delete(index);
			} else {
				next.add(index);
			}
			return next;
		});
	};

	const removeSeriesAt = (index: number) => {
		setDraft((prev) => {
			if (prev.series.length <= 1) {
				return prev;
			}
			return { ...prev, series: prev.series.filter((_, i) => i !== index) };
		});
		setOpenValueFormatIndexes((previous) => remapOpenIndexesAfterRemoval(previous, index));
	};

	const usedSeriesKeys = new Set(draft.series.map((s) => s.data_key));
	const nextUnusedSeriesColumn = getSelectableColumns(availableColumns).find(
		(column) => column !== draft.x_axis_key && !usedSeriesKeys.has(column),
	);

	const addSeries = (column?: string) => {
		if (column && (column === draft.x_axis_key || usedSeriesKeys.has(column))) {
			return;
		}
		const nextColumn = column ?? nextUnusedSeriesColumn;
		if (!nextColumn) {
			setError('No columns are available to add as a series.');
			return;
		}

		setError(null);
		setDraft((prev) => ({
			...prev,
			series: [...prev.series, { data_key: nextColumn }],
		}));
	};

	const updateYAxisMin = (value: string) => {
		setYAxisMinText(value);
		const parsed = parseRangeInput(value);
		setDraft((prev) => ({ ...prev, y_axis_min: parsed }));
	};

	const updateYAxisMax = (value: string) => {
		setYAxisMaxText(value);
		const parsed = parseRangeInput(value);
		setDraft((prev) => ({ ...prev, y_axis_max: parsed }));
	};

	const updateYAxisRightMin = (value: string) => {
		setYAxisRightMinText(value);
		const parsed = parseRangeInput(value);
		setDraft((prev) => ({ ...prev, y_axis_right_min: parsed }));
	};

	const updateYAxisRightMax = (value: string) => {
		setYAxisRightMaxText(value);
		const parsed = parseRangeInput(value);
		setDraft((prev) => ({ ...prev, y_axis_right_max: parsed }));
	};

	const updateHeight = (value: string) => {
		setHeightText(value);
		const parsed = parseRangeInput(value);
		setDraft((prev) => ({ ...prev, height: parsed }));
	};

	return (
		<form id={id} onSubmit={handleSubmit} className={cn('flex flex-col gap-4', className)}>
			<div className='grid gap-2'>
				<label htmlFor='chart-title' className='text-sm font-semibold text-foreground'>
					Title
				</label>
				<Input
					id='chart-title'
					className='h-8 bg-panel'
					value={draft.title}
					onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
					placeholder='Chart title'
				/>
			</div>

			<div className='grid gap-2'>
				<div className='flex items-baseline justify-between gap-2'>
					<span className='text-sm font-semibold text-foreground'>Chart type</span>
					<span className='text-xs text-muted-foreground'>
						{chartTypeLabel(baseChartType(draft.chart_type))}
					</span>
				</div>
				<ChartTypePicker
					value={baseChartType(draft.chart_type)}
					onValueChange={(nextBase) =>
						setDraft((prev) => {
							const keepPercent =
								isPercentStackedChartType(prev.chart_type) && isStackedChartType(nextBase);
							return {
								...prev,
								chart_type: keepPercent ? percentChartType(nextBase) : nextBase,
							};
						})
					}
				/>
			</div>

			{showNormalizeToggle && (
				<div className='flex items-center justify-between gap-3'>
					<div className='grid gap-0.5'>
						<label htmlFor='chart-normalize' className='text-sm font-semibold text-foreground'>
							Normalize to 100%
						</label>
						<span className='text-xs text-muted-foreground'>
							Show each series as a share of the category total.
						</span>
					</div>
					<Switch
						id='chart-normalize'
						checked={isPercentNormalized}
						disabled={!isPercentNormalized && !canEnableNormalize}
						onCheckedChange={(checked) =>
							setDraft((prev) => ({
								...prev,
								chart_type: checked
									? percentChartType(prev.chart_type)
									: baseChartType(prev.chart_type),
							}))
						}
					/>
				</div>
			)}

			{draft.chart_type !== 'kpi_card' && (
				<div className='grid gap-3 py-2'>
					<span className='text-sm font-semibold text-foreground'>X-axis</span>
					<div className={`grid gap-3 items-end ${supportsAxisLabels ? 'grid-cols-3' : 'grid-cols-2'}`}>
						<div className='grid gap-1'>
							<span className='text-xs text-muted-foreground'>Column</span>
							<ColumnSelect
								value={draft.x_axis_key ?? ''}
								columns={xAxisOptions}
								onChange={(value) => setDraft((prev) => ({ ...prev, x_axis_key: value }))}
								draggedColumnKind={draggedColumnKind}
							/>
						</div>
						{supportsAxisLabels && (
							<div className='grid gap-1'>
								<span className='text-xs text-muted-foreground'>Label</span>
								<Input
									className='h-8 bg-panel'
									placeholder='Label (optional)'
									value={draft.x_axis_label ?? ''}
									onChange={(e) =>
										setDraft((prev) => ({
											...prev,
											x_axis_label: e.target.value || undefined,
										}))
									}
								/>
							</div>
						)}
						<div className='grid gap-1'>
							<span className='text-xs text-muted-foreground'>Type</span>
							<Select
								value={draft.x_axis_type ?? 'auto'}
								onValueChange={(value) =>
									setDraft((prev) => ({
										...prev,
										x_axis_type: value === 'auto' ? null : (value as displayChart.XAxisType),
									}))
								}
							>
								<SelectTrigger className='w-full bg-panel [&_svg]:text-foreground! [&_svg]:opacity-100!'>
									<SelectValue />
								</SelectTrigger>
								<SelectContent className='border-none bg-panel [&_svg]:text-foreground! [&_svg]:opacity-100!'>
									{X_AXIS_TYPE_OPTIONS.map((option) => (
										<SelectItem key={option.value} value={option.value}>
											{option.label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
					</div>
				</div>
			)}

			{chartTypeSupportsBreakdown(draft.chart_type) && (
				<BreakdownFields
					columns={availableColumns}
					breakdownKey={draft.breakdown_key}
					breakdownLimit={draft.breakdown_limit}
					onChange={(breakdown) => setDraft((prev) => ({ ...prev, ...breakdown }))}
				/>
			)}

			<div className='grid gap-2'>
				<div className='flex items-center justify-between py-2'>
					<span className='text-sm font-semibold text-foreground'>Series</span>
					<Button
						type='button'
						size='sm'
						variant='outline'
						className='rounded-full text-xs'
						onClick={() => addSeries()}
						disabled={!nextUnusedSeriesColumn}
						title={nextUnusedSeriesColumn ? undefined : 'All columns are already used'}
					>
						<Plus className='size-3.5' /> Add series
					</Button>
				</div>
				<div className='@container flex flex-col gap-3'>
					{draft.series.map((series, index) => {
						const unit = series.value_format?.prefix || series.value_format?.suffix || '';
						const isOpen = openValueFormatIndexes.has(index);
						const row = (
							<div className='flex flex-wrap items-center gap-2'>
								<ColumnSelect
									value={series.data_key}
									columns={availableColumns.length > 0 ? availableColumns : [series.data_key]}
									onChange={(value) => updateSeriesAt(index, { data_key: value })}
									draggedColumnKind={draggedColumnKind}
									acceptsKind={acceptNumericKind}
									className='basis-full @lg:grow @lg:basis-32'
								/>
								<Input
									value={series.label ?? ''}
									onChange={(e) => updateSeriesAt(index, { label: e.target.value || undefined })}
									placeholder='Label (optional)'
									className='h-8 grow basis-32 rounded-lg text-sm bg-panel'
								/>
								{isCombo && (
									<YAxisSideToggle
										value={series.y_axis ?? 'left'}
										onChange={(value) => updateSeriesAt(index, { y_axis: value })}
									/>
								)}
								<ValueFormatToggle unit={unit} open={isOpen} onClick={() => toggleValueFormat(index)} />
								<SeriesColorPicker
									value={normalizeHexColor(series.color, paletteHexes[index % paletteHexes.length])}
									palette={paletteHexes}
									onChange={(color) => updateSeriesAt(index, { color })}
								/>
								<Button
									type='button'
									size='icon-sm'
									variant='ghost-muted'
									className='size-8'
									onClick={() => removeSeriesAt(index)}
									disabled={draft.series.length <= 1}
									title='Remove series'
								>
									<Trash2 className='size-4' />
								</Button>
							</div>
						);

						if (!isCombo) {
							return (
								<div key={index} className='flex flex-col gap-2 rounded-md'>
									{row}
									{isOpen && (
										<SeriesValueFormatFields
											valueFormat={series.value_format}
											onChange={(valueFormat) =>
												updateSeriesAt(index, { value_format: cleanValueFormat(valueFormat) })
											}
										/>
									)}
								</div>
							);
						}

						return (
							<fieldset key={index} className='rounded-md border border-border px-3 pt-1 pb-3'>
								<legend className='ml-1'>
									<SeriesTypeSelect
										value={series.series_type ?? 'bar'}
										onChange={(value) => updateSeriesAt(index, { series_type: value })}
									/>
								</legend>
								<div className='flex flex-col gap-2'>
									{row}
									{isOpen && (
										<SeriesValueFormatFields
											valueFormat={series.value_format}
											onChange={(valueFormat) =>
												updateSeriesAt(index, { value_format: cleanValueFormat(valueFormat) })
											}
										/>
									)}
								</div>
							</fieldset>
						);
					})}
					{isDraggingSeriesColumn && <SeriesDropZone onDrop={addSeries} />}
				</div>
			</div>

			{isCombo
				? (hasLeftAxis || hasRightAxis) && (
						<div className='grid gap-3 py-2'>
							<span className='text-sm font-semibold text-foreground'>Y-axis range</span>
							{hasLeftAxis && (
								<AxisFields
									name='Left label'
									showRange={supportsYAxisRange}
									labelPlaceholder='Label (optional)'
									labelValue={draft.y_axis_label ?? ''}
									onLabelChange={(value) =>
										setDraft((prev) => ({ ...prev, y_axis_label: value || undefined }))
									}
									minId='chart-y-axis-min'
									maxId='chart-y-axis-max'
									minValue={yAxisMinText}
									maxValue={yAxisMaxText}
									onMinChange={updateYAxisMin}
									onMaxChange={updateYAxisMax}
								/>
							)}
							{hasRightAxis && (
								<AxisFields
									name='Right label'
									showRange={supportsYAxisRange}
									labelPlaceholder='Label (optional)'
									labelValue={draft.y_axis_right_label ?? ''}
									onLabelChange={(value) =>
										setDraft((prev) => ({
											...prev,
											y_axis_right_label: value || undefined,
										}))
									}
									minId='chart-y-axis-right-min'
									maxId='chart-y-axis-right-max'
									minValue={yAxisRightMinText}
									maxValue={yAxisRightMaxText}
									onMinChange={updateYAxisRightMin}
									onMaxChange={updateYAxisRightMax}
								/>
							)}
						</div>
					)
				: (supportsAxisLabels || supportsYAxisRange) && (
						<div className='grid gap-3 py-2'>
							<span className='text-sm font-semibold text-foreground'>Y-axis</span>
							{supportsAxisLabels ? (
								<AxisFields
									name='Label'
									showRange={supportsYAxisRange}
									labelPlaceholder='Label (optional)'
									labelValue={draft.y_axis_label ?? ''}
									onLabelChange={(value) =>
										setDraft((prev) => ({ ...prev, y_axis_label: value || undefined }))
									}
									minId='chart-y-axis-min'
									maxId='chart-y-axis-max'
									minValue={yAxisMinText}
									maxValue={yAxisMaxText}
									onMinChange={updateYAxisMin}
									onMaxChange={updateYAxisMax}
								/>
							) : (
								<div className='grid grid-cols-[1fr_1fr] gap-3 items-end'>
									<MinMaxFields
										minId='chart-y-axis-min'
										maxId='chart-y-axis-max'
										minValue={yAxisMinText}
										maxValue={yAxisMaxText}
										onMinChange={updateYAxisMin}
										onMaxChange={updateYAxisMax}
									/>
								</div>
							)}
						</div>
					)}

			<div className='grid gap-2'>
				<span className='text-sm font-semibold text-foreground'>Options</span>
				{draft.chart_type !== 'kpi_card' && (
					<div className='grid gap-1'>
						<label htmlFor='chart-height' className='text-sm text-foreground'>
							Height (px)
						</label>
						<Input
							id='chart-height'
							type='text'
							inputMode='numeric'
							className='h-8 bg-panel'
							placeholder='Default'
							value={heightText}
							onChange={(event) => updateHeight(event.target.value)}
						/>
						<span className='text-xs text-muted-foreground'>
							Between {displayChart.MIN_CHART_HEIGHT}px and {displayChart.MAX_CHART_HEIGHT}px. Leave blank
							to use the default size.
						</span>
					</div>
				)}
				{canShowComparisonPill && (
					<div className='grid gap-2'>
						<span className='text-sm font-semibold text-foreground'>Comparison pill</span>
						<Select
							value={'comparison_mode' in draft ? (draft.comparison_mode ?? 'none') : 'none'}
							onValueChange={(value) =>
								setDraft((prev) => ({
									...prev,
									comparison_mode: value as displayChart.ComparisonMode,
								}))
							}
						>
							<SelectTrigger className='w-full bg-panel [&_svg]:text-foreground! [&_svg]:opacity-100!'>
								<SelectValue />
							</SelectTrigger>
							<SelectContent className='border-none bg-panel [&_svg]:text-foreground! [&_svg]:opacity-100!'>
								{COMPARISON_MODE_OPTIONS.map((option) => (
									<SelectItem key={option.value} value={option.value}>
										{option.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				)}
				<div className='flex h-8 items-center justify-between'>
					<label htmlFor='show-data-labels' className='text-sm text-foreground'>
						Show data labels
					</label>
					<Switch
						id='show-data-labels'
						checked={resolveShowDataLabels(draft.chart_type, draft.show_data_labels)}
						onCheckedChange={(v) => setDraft((prev) => ({ ...prev, show_data_labels: v }))}
					/>
				</div>
				{draft.chart_type !== 'kpi_card' && (
					<div className='flex h-8 items-center justify-between'>
						<label htmlFor='show-legend' className='text-sm text-foreground'>
							Show legend
						</label>
						<Switch
							id='show-legend'
							checked={draft.show_legend ?? true}
							onCheckedChange={(v) => setDraft((prev) => ({ ...prev, show_legend: v }))}
						/>
					</div>
				)}
			</div>

			{(error || unsupportedNumberFormat) && (
				<p className='text-xs text-destructive'>{error ?? UNSUPPORTED_NUMBER_FORMAT_MESSAGE}</p>
			)}
		</form>
	);
}

interface ChartConfigEditActionsProps {
	isSaving: boolean;
	canSave: boolean;
	onCancel: () => void;
	formId?: string;
	className?: string;
}

function ChartConfigEditActions({ isSaving, canSave, onCancel, formId, className }: ChartConfigEditActionsProps) {
	return (
		<DialogFooter className={className}>
			<Button type='button' variant='ghost' className='rounded-full border' onClick={onCancel}>
				Cancel
			</Button>
			<Button
				variant='primary-gradient'
				type='submit'
				form={formId}
				className='rounded-full'
				isLoading={isSaving}
				disabled={isSaving || !canSave}
			>
				Save
			</Button>
		</DialogFooter>
	);
}

interface DisplayChartEditDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	toolCallId: string;
	config: EditableChartInput;
	availableColumns: string[];
	data?: Record<string, unknown>[];
	sourceQuery?: SourceQuery;
}

/** Edit dialog bound to a `tool-display_chart` message part: persists through `chart.updateConfig`. */
export function DisplayChartEditDialog({
	open,
	onOpenChange,
	toolCallId,
	config,
	availableColumns,
	data,
	sourceQuery,
}: DisplayChartEditDialogProps) {
	const queryClient = useQueryClient();
	const { setMessages } = useAgentContext();
	const getMessages = useAgentMessagesGetter();

	const updateMutation = useMutation(
		trpc.chart.updateConfig.mutationOptions({
			onSuccess: () => {
				queryClient.invalidateQueries({ queryKey: [['chat', 'get']] });
			},
		}),
	);

	const handleSave = async (next: EditableChartInput) => {
		const previousMessages = getMessages();
		setMessages(applyChartConfigToMessages(previousMessages, toolCallId, next));
		try {
			await updateMutation.mutateAsync({ toolCallId, config: next });
		} catch (err) {
			setMessages(previousMessages);
			throw err;
		}
	};

	return (
		<ChartConfigEditDialog
			open={open}
			onOpenChange={onOpenChange}
			config={config}
			availableColumns={availableColumns}
			data={data}
			onSave={handleSave}
			isSaving={updateMutation.isPending}
			description='Tweak the chart parameters. Changes are saved to the chat.'
			sourceQuery={sourceQuery}
		/>
	);
}

interface ColumnSelectProps {
	value: string;
	columns: string[];
	onChange: (value: string) => void;
	draggedColumnKind: ColumnValueKind | null;
	acceptsKind?: (kind: ColumnValueKind) => boolean;
	className?: string;
}

function ColumnSelect({ value, columns, onChange, draggedColumnKind, acceptsKind, className }: ColumnSelectProps) {
	const { isOver, dropTargetProps } = useColumnDropTarget({ onDrop: onChange, acceptsKind });
	const isDropCandidate = draggedColumnKind !== null && (acceptsKind?.(draggedColumnKind) ?? true);
	const columnsWithValues = getSelectableColumns(columns);
	const items = value && !columnsWithValues.includes(value) ? [value, ...columnsWithValues] : columnsWithValues;
	return (
		<div
			{...dropTargetProps}
			className={cn(
				'min-w-0 rounded-md',
				isDropCandidate && 'outline-2 outline-offset-2 outline-primary/40 outline-dashed',
				isOver && 'outline-primary outline-solid',
				className,
			)}
		>
			<Select value={value} onValueChange={onChange} disabled={items.length === 0}>
				<SelectTrigger className={COLUMN_SELECT_TRIGGER_CLASS}>
					<SelectValue placeholder='Select column' />
				</SelectTrigger>
				<SelectContent className='bg-panel [&_svg]:text-foreground! [&_svg]:opacity-100!'>
					{items.map((column) => (
						<SelectItem key={column} value={column}>
							{column}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}

function SeriesDropZone({ onDrop }: { onDrop: (column: string) => void }) {
	const { isOver, dropTargetProps } = useColumnDropTarget({ onDrop, acceptsKind: acceptNumericKind });
	return (
		<div
			{...dropTargetProps}
			className={cn(
				'flex h-10 items-center justify-center gap-1.5 rounded-md border border-dashed border-primary/40 text-xs text-muted-foreground transition-colors',
				isOver && 'border-primary bg-accent text-foreground',
			)}
		>
			<Plus className='size-3.5' /> Drop to add a series
		</div>
	);
}

interface AxisFieldsProps {
	name: string;
	showRange: boolean;
	labelPlaceholder: string;
	labelValue: string;
	onLabelChange: (value: string) => void;
	minId: string;
	maxId: string;
	minValue: string;
	maxValue: string;
	onMinChange: (value: string) => void;
	onMaxChange: (value: string) => void;
}

/** One axis on a single row: label field with its min/max fields underneath their headers. */
function AxisFields({
	name,
	showRange,
	labelPlaceholder,
	labelValue,
	onLabelChange,
	minId,
	maxId,
	minValue,
	maxValue,
	onMinChange,
	onMaxChange,
}: AxisFieldsProps) {
	return (
		<div className={`grid gap-3 items-end ${showRange ? 'grid-cols-[2fr_1fr_1fr]' : 'grid-cols-1'}`}>
			<div className='grid gap-1'>
				<span className='text-xs text-muted-foreground'>{name}</span>
				<Input
					className='h-8 bg-panel'
					placeholder={labelPlaceholder}
					value={labelValue}
					onChange={(e) => onLabelChange(e.target.value)}
				/>
			</div>
			{showRange && (
				<MinMaxFields
					minId={minId}
					maxId={maxId}
					minValue={minValue}
					maxValue={maxValue}
					onMinChange={onMinChange}
					onMaxChange={onMaxChange}
				/>
			)}
		</div>
	);
}

const NO_BREAKDOWN = '__none__';

interface BreakdownFieldsProps {
	columns: string[];
	breakdownKey?: string;
	breakdownLimit?: number;
	onChange: (breakdown: { breakdown_key?: string; breakdown_limit?: number }) => void;
}

function BreakdownFields({ columns, breakdownKey, breakdownLimit, onChange }: BreakdownFieldsProps) {
	return (
		<div className='grid gap-3 py-2'>
			<span className='text-sm font-semibold text-foreground'>Break down by</span>
			<div className='grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-3 items-end'>
				<div className='grid gap-1'>
					<span className='text-xs text-muted-foreground'>Column</span>
					<Select
						value={breakdownKey ?? NO_BREAKDOWN}
						onValueChange={(value) =>
							onChange({
								breakdown_key: value === NO_BREAKDOWN ? undefined : value,
								breakdown_limit: breakdownLimit,
							})
						}
					>
						<SelectTrigger className={COLUMN_SELECT_TRIGGER_CLASS}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent className='border-none bg-panel [&_svg]:text-foreground! [&_svg]:opacity-100!'>
							<SelectItem value={NO_BREAKDOWN}>None</SelectItem>
							{columns.map((column) => (
								<SelectItem key={column} value={column}>
									{column}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				<div className='grid gap-1'>
					<span className='text-xs text-muted-foreground'>Max values</span>
					<Input
						type='number'
						min={1}
						className='h-8 bg-panel'
						placeholder='All'
						disabled={!breakdownKey}
						value={breakdownLimit ?? ''}
						onChange={(e) =>
							onChange({
								breakdown_key: breakdownKey,
								breakdown_limit: parsePositiveInteger(e.target.value),
							})
						}
					/>
				</div>
			</div>
		</div>
	);
}

function parsePositiveInteger(value: string): number | undefined {
	const parsed = Number.parseInt(value, 10);
	return parsed > 0 ? parsed : undefined;
}

interface MinMaxFieldsProps {
	minId: string;
	maxId: string;
	minValue: string;
	maxValue: string;
	onMinChange: (value: string) => void;
	onMaxChange: (value: string) => void;
}

function MinMaxFields({ minId, maxId, minValue, maxValue, onMinChange, onMaxChange }: MinMaxFieldsProps) {
	return (
		<>
			<div className='grid gap-1'>
				<label htmlFor={minId} className='text-xs text-muted-foreground'>
					Min
				</label>
				<Input
					id={minId}
					className='h-8 bg-panel'
					type='text'
					inputMode='decimal'
					placeholder='Auto'
					value={minValue}
					onChange={(e) => onMinChange(e.target.value)}
				/>
			</div>
			<div className='grid gap-1'>
				<label htmlFor={maxId} className='text-xs text-muted-foreground'>
					Max
				</label>
				<Input
					id={maxId}
					className='h-8 bg-panel'
					type='text'
					inputMode='decimal'
					placeholder='Auto'
					value={maxValue}
					onChange={(e) => onMaxChange(e.target.value)}
				/>
			</div>
		</>
	);
}

interface SeriesTypeSelectProps {
	value: displayChart.SeriesType;
	onChange: (value: displayChart.SeriesType) => void;
}

function SeriesTypeSelect({ value, onChange }: SeriesTypeSelectProps) {
	return (
		<Select value={value} onValueChange={(next) => onChange(next as displayChart.SeriesType)}>
			<SelectTrigger variant='ghost' size='sm' className='h-auto gap-1 px-1 py-0 text-xs [&_svg]:size-3.5'>
				<SelectValue />
			</SelectTrigger>
			<SelectContent className='bg-panel [&_svg]:text-foreground! [&_svg]:opacity-100!'>
				{SERIES_TYPE_OPTIONS.map(({ value: optionValue, label, icon: Icon }) => (
					<SelectItem key={optionValue} value={optionValue}>
						<Icon strokeWidth={1.5} />
						{label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

interface SeriesValueFormatFieldsProps {
	valueFormat?: displayChart.ValueFormat;
	onChange: (valueFormat: displayChart.ValueFormat) => void;
}

function SeriesValueFormatFields({ valueFormat, onChange }: SeriesValueFormatFieldsProps) {
	const controls = parseNumberFormat(valueFormat?.d3_format);
	const convertedFormat = controls ? null : convertCustomFormat(valueFormat ?? {});
	const setControls = (next: NumberFormatControls) => {
		onChange({ ...valueFormat, d3_format: toD3Format(next) });
	};
	const setAffix = (field: 'prefix' | 'suffix', value: string) => {
		onChange({ ...valueFormat, [field]: value || undefined });
	};

	return (
		<div className='grid gap-3 rounded-md border border-dashed border-border p-3'>
			<div className='flex flex-wrap gap-1.5'>
				{NUMBER_FORMAT_PRESETS.map((preset) => (
					<button
						key={preset.label}
						type='button'
						onClick={() => onChange(preset.valueFormat)}
						className={cn(
							'h-7 rounded-full border border-border bg-panel px-2.5 text-xs tabular-nums transition-colors hover:bg-accent',
							isSameValueFormat(valueFormat, preset.valueFormat) && 'border-primary bg-accent',
						)}
					>
						{preset.label}
					</button>
				))}
			</div>
			{controls ? (
				<NumberFormatControlFields controls={controls} onChange={setControls} />
			) : (
				<CustomFormatNotice
					d3Format={valueFormat?.d3_format ?? ''}
					onConvert={convertedFormat ? () => onChange(convertedFormat) : undefined}
				/>
			)}
			<div className='grid grid-cols-2 gap-2'>
				<div className='grid gap-1'>
					<span className='text-xs text-muted-foreground'>Before</span>
					<Input
						value={valueFormat?.prefix ?? ''}
						onChange={(event) => setAffix('prefix', event.target.value)}
						placeholder='e.g. $'
						aria-label='Text before the number'
						className='h-8 rounded-lg text-sm bg-panel'
					/>
				</div>
				<div className='grid gap-1'>
					<span className='text-xs text-muted-foreground'>After</span>
					<Input
						value={valueFormat?.suffix ?? ''}
						onChange={(event) => setAffix('suffix', event.target.value)}
						placeholder='e.g. % or  USD'
						aria-label='Text after the number'
						className='h-8 rounded-lg text-sm bg-panel'
					/>
				</div>
			</div>
		</div>
	);
}

interface NumberFormatControlFieldsProps {
	controls: NumberFormatControls;
	onChange: (controls: NumberFormatControls) => void;
}

function NumberFormatControlFields({ controls, onChange }: NumberFormatControlFieldsProps) {
	const isAutomatic = controls.style === 'automatic';
	const minDigits = controls.style === 'compact' ? 1 : 0;
	return (
		<>
			<div className='grid grid-cols-2 gap-2'>
				<div className='grid gap-1'>
					<span className='text-xs text-muted-foreground'>Style</span>
					<Select
						value={controls.style}
						onValueChange={(style) => onChange(controlsForStyle(style as NumberStyle, controls))}
					>
						<SelectTrigger aria-label='Number style' className='h-8 w-full bg-panel text-sm'>
							<SelectValue />
						</SelectTrigger>
						<SelectContent className='bg-panel'>
							<SelectItem value='automatic'>Automatic</SelectItem>
							<SelectItem value='number'>Number · 1,234</SelectItem>
							<SelectItem value='compact'>Compact · 1.2M</SelectItem>
						</SelectContent>
					</Select>
				</div>
				<div className={cn('grid gap-1', isAutomatic && 'opacity-50')}>
					<span className='text-xs text-muted-foreground'>
						{controls.style === 'compact' ? 'Significant digits' : 'Decimals'}
					</span>
					<div className='flex h-8 items-center justify-between rounded-lg border border-input bg-panel'>
						<Button
							type='button'
							variant='ghost'
							size='icon-sm'
							aria-label='Fewer digits'
							disabled={isAutomatic || controls.digits <= minDigits}
							onClick={() => onChange({ ...controls, digits: controls.digits - 1 })}
						>
							<Minus className='size-3.5' />
						</Button>
						<span className='text-sm tabular-nums'>{isAutomatic ? 'Auto' : controls.digits}</span>
						<Button
							type='button'
							variant='ghost'
							size='icon-sm'
							aria-label='More digits'
							disabled={isAutomatic || controls.digits >= MAX_FORMAT_DIGITS}
							onClick={() => onChange({ ...controls, digits: controls.digits + 1 })}
						>
							<Plus className='size-3.5' />
						</Button>
					</div>
				</div>
			</div>
			{controls.style === 'number' && (
				<label className='flex items-center justify-between gap-2 text-sm'>
					Thousands separator
					<Switch
						checked={controls.thousandsSeparator}
						onCheckedChange={(thousandsSeparator) => onChange({ ...controls, thousandsSeparator })}
					/>
				</label>
			)}
		</>
	);
}

function CustomFormatNotice({ d3Format, onConvert }: { d3Format: string; onConvert?: () => void }) {
	return (
		<div className='flex items-center justify-between gap-3 rounded-md bg-muted px-3 py-2 text-xs'>
			<span className='text-muted-foreground'>
				Custom format <code className='font-mono text-foreground'>{d3Format}</code> can't be edited with the
				controls.{!onConvert && ' Pick a preset to replace it.'}
			</span>
			{onConvert && (
				<Button type='button' size='sm' variant='outline' onClick={onConvert}>
					Convert
				</Button>
			)}
		</div>
	);
}

interface ValueFormatToggleProps {
	unit: string;
	open: boolean;
	onClick: () => void;
}

function ValueFormatToggle({ unit, open, onClick }: ValueFormatToggleProps) {
	return (
		<Button
			type='button'
			variant='outline'
			size='icon-sm'
			className='size-8 overflow-hidden bg-panel'
			aria-label='Value formatting'
			aria-expanded={open}
			title={unit || 'Value formatting'}
			onClick={onClick}
		>
			{unit ? (
				<span className='max-w-full truncate px-0.5 text-xs font-semibold'>{unit}</span>
			) : (
				<span className='max-w-full truncate px-0.5 text-xs font-semibold text-muted-foreground'>$</span>
			)}
		</Button>
	);
}

interface YAxisSideToggleProps {
	value: displayChart.YAxisSide;
	onChange: (value: displayChart.YAxisSide) => void;
}

function YAxisSideToggle({ value, onChange }: YAxisSideToggleProps) {
	const isRight = value === 'right';
	const Icon = isRight ? ChartBar : ChartColumn;
	const [open, setOpen] = useState(false);
	return (
		<Tooltip open={open} onOpenChange={setOpen} delayDuration={0}>
			<TooltipTrigger asChild>
				<Button
					type='button'
					variant='outline'
					size='icon-sm'
					className='size-8 bg-panel'
					aria-label={isRight ? 'Right Y-axis' : 'Left Y-axis'}
					onClick={() => {
						onChange(isRight ? 'left' : 'right');
						setOpen(true);
					}}
				>
					<Icon className={`size-4 transition-transform ${isRight ? '-rotate-90' : ''}`} />
				</Button>
			</TooltipTrigger>
			<TooltipContent side='top'>{isRight ? 'Right Y-axis' : 'Left Y-axis'}</TooltipContent>
		</Tooltip>
	);
}

function getSelectableColumns(columns: string[]): string[] {
	return Array.from(new Set(columns.filter((column) => column.length > 0)));
}

/**
 * Whether a comparison pill can actually render for the current data: the last two rows must
 * yield two valid numeric values for at least one series. Checked in 'absolute' mode so the gate
 * stays mode-agnostic (the user still picks percentage/variation/absolute in the selector).
 */
function hasRenderableKpiComparison(
	data: Record<string, unknown>[] | undefined,
	xAxisKey: string | undefined,
	series: displayChart.ChartInput['series'],
): boolean {
	if (!data || data.length < 2 || !series) {
		return false;
	}
	return series.some((s) => computeKpiComparison(data, xAxisKey ?? '', s.data_key, 'absolute') != null);
}

function toRangeString(n: number | undefined): string {
	return n === undefined ? '' : String(n);
}

function parseRangeInput(value: string): number | undefined {
	if (value.trim() === '') {
		return undefined;
	}
	const n = Number(value);
	return Number.isFinite(n) ? n : undefined;
}

function cleanValueFormat(
	valueFormat: NonNullable<displayChart.SeriesConfig['value_format']>,
): displayChart.SeriesConfig['value_format'] {
	return valueFormat.d3_format || valueFormat.prefix || valueFormat.suffix ? valueFormat : undefined;
}

const UNSUPPORTED_NUMBER_FORMAT_MESSAGE =
	'This number format renders differently in story exports. Use formats like ,.2f, .2f, , or .2s.';

/**
 * Number formats that render identically in the interactive chart (d3-format) and in the
 * static story export formatter. Exposing only these in the editor keeps both paths consistent.
 */
const EXPORT_SAFE_NUMBER_FORMATS = [/^(,)?(?:\.\d+)?f$/, /^,$/, /^(?:\.\d+)?~?s$/];

type EditableSourceQuery = SourceQuery & { input: executeSql.Input };

/** A semantic query is edited through its metric query, never through the SQL the layer compiled. */
function isEditableSourceQuery(sourceQuery: SourceQuery): sourceQuery is EditableSourceQuery {
	if (!sourceQuery.input || !sourceQuery.output.id) {
		return false;
	}
	return isSemanticSourceQuery(sourceQuery) || !('compiled_sql' in sourceQuery.output);
}

function useChartEditorQuerySource(editableQuery: EditableSourceQuery | null): ChartEditorQuerySource {
	const semanticQuery = editableQuery && isSemanticSourceQuery(editableQuery) ? editableQuery : null;
	const freshness = useSemanticQueryFreshness(
		semanticQuery && {
			queryId: semanticQuery.output.id,
			semanticQuery: semanticQuery.semanticQuery,
			compiledSql: semanticQuery.input.sql_query,
		},
	);
	if (semanticQuery) {
		return { kind: 'semantic', warning: describeSemanticQueryFreshness(freshness) };
	}
	return { kind: 'sql', dialect: editableQuery?.output.dialect };
}

function findUnsupportedNumberFormat(
	series: displayChart.SeriesConfig[],
	enforceExportSafeFormats: boolean,
): string | undefined {
	if (!enforceExportSafeFormats) {
		return undefined;
	}
	return series
		.map((entry) => entry.value_format?.d3_format)
		.find((format): format is string => format !== undefined && !isExportSafeNumberFormat(format));
}

function isExportSafeNumberFormat(format: string): boolean {
	return format === '' || EXPORT_SAFE_NUMBER_FORMATS.some((pattern) => pattern.test(format));
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
function normalizeHexColor(color: string | undefined, fallback: string): string {
	if (color && HEX_RE.test(color)) {
		return color;
	}
	return HEX_RE.test(fallback) ? fallback : DEFAULT_COLORS[0];
}

export function resolveChartPaletteHexes(element?: HTMLElement | null): string[] {
	return DEFAULT_COLORS.map((fallback, index) =>
		resolveCssVariableColorHex(`--chart-${index + 1}`, fallback, element),
	);
}

function applyChartConfigToMessages(
	messages: UIMessage[],
	toolCallId: string,
	config: EditableChartInput,
): UIMessage[] {
	return messages.map((message) => {
		let changed = false;
		const parts = message.parts.map((part) => {
			if (part.type !== 'tool-display_chart') {
				return part;
			}
			const toolPart = part as UIToolPart<'display_chart'>;
			if (toolPart.toolCallId !== toolCallId) {
				return part;
			}
			changed = true;
			return { ...toolPart, input: config } as typeof part;
		});
		return changed ? { ...message, parts } : message;
	});
}
