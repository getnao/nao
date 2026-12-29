import {
	closestCenter,
	DndContext,
	DragOverlay,
	KeyboardSensor,
	PointerSensor,
	useSensor,
	useSensors,
} from '@dnd-kit/core';
import {
	arrayMove,
	horizontalListSortingStrategy,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { createCellBackgroundResolver } from '@nao/shared/conditional-formatting';
import { partAttributes } from '@nao/shared/story-parts';
import { formatCellValue, formatColumnLabel } from '@nao/shared/story-table-utils';
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Copy, Download, Maximize2 } from 'lucide-react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core';
import type { ColumnConditionalFormats } from '@nao/shared/conditional-formatting';
import type { DateFormatSettings } from '@nao/shared/date';
import type { TableColumnHeaderProps, TableDisplayProps } from '@nao/shared/table-display';
import type { executeSql } from '@nao/shared/tools';
import type { DataExportFormat } from '@/components/export-data-menu';
import { ExportDataMenu } from '@/components/export-data-menu';
import { TableDisplay } from '@/components/tool-calls/display-table';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useDateFormat } from '@/hooks/use-date-format';
import { tableToTsv } from '@/lib/table-export';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

export interface EditableTableColumn {
	key: string;
	label?: string;
}

interface ColumnEditing {
	columns: EditableTableColumn[];
	onChange: (columns: EditableTableColumn[]) => void;
	onCommit: (columns: EditableTableColumn[]) => void;
}

type ColumnTransforms = Record<string, { transform: string; transition?: string }>;

interface DataTableCardProps {
	columns: string[];
	columnLabels?: Record<string, string>;
	data: Record<string, unknown>[];
	nonFiniteRowIndexes?: executeSql.Output['non_finite_row_indexes'];
	rowTotals?: TableDisplayProps['rowTotals'];
	title?: string;
	className?: string;
	tableContainerClassName?: string;
	maxRowsBeforePagination?: number;
	chatId?: string;
	conditionalFormats?: ColumnConditionalFormats;
	leadingHeader?: ReactNode;
	/** Extra toolbar controls rendered before the copy/download/fullscreen actions. */
	headerActions?: ReactNode;
	/** Shown in place of the rows, such as the query behind them. */
	replacementBody?: ReactNode;
	columnEditing?: ColumnEditing;
}

export const DataTableCard = memo(
	({
		columns,
		columnLabels,
		data,
		nonFiniteRowIndexes,
		rowTotals,
		title,
		className,
		tableContainerClassName,
		maxRowsBeforePagination = 10,
		chatId,
		conditionalFormats,
		leadingHeader,
		headerActions,
		replacementBody,
		columnEditing,
	}: DataTableCardProps) => {
		const [isFullscreen, setIsFullscreen] = useState(false);
		const [activeColumnKey, setActiveColumnKey] = useState<string>();
		const [activeColumnWidth, setActiveColumnWidth] = useState(160);
		const [columnTransforms, setColumnTransforms] = useState<ColumnTransforms>({});
		const [visibleRows, setVisibleRows] = useState(() => data.slice(0, maxRowsBeforePagination));
		const logDownload = useMutation(trpc.analyticsEvent.logChatDownload.mutationOptions());
		const dateFormat = useDateFormat();
		const dragStartColumnsRef = useRef<EditableTableColumn[] | undefined>(undefined);
		const sensors = useSensors(
			useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
			useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
		);
		const overlayCellBackground = useMemo(
			() => createCellBackgroundResolver(data, conditionalFormats),
			[data, conditionalFormats],
		);
		const unreadableCells = useMemo(
			() => indexUnreadableCells(data, nonFiniteRowIndexes),
			[data, nonFiniteRowIndexes],
		);

		const resolvedColumns = columns.length > 0 ? columns : inferColumns(data);

		if (resolvedColumns.length === 0) {
			return null;
		}

		const handleCopy = () =>
			navigator.clipboard.writeText(tableToTsv(resolvedColumns, data, dateFormat, columnLabels));
		const handleExport = (format: DataExportFormat) => {
			if (chatId) {
				logDownload.mutate({ chatId, format, title });
			}
		};
		const handleDragStart = ({ active }: DragStartEvent) => {
			if (!columnEditing || !columnEditing.columns.some(({ key }) => key === active.id)) {
				return;
			}
			dragStartColumnsRef.current = columnEditing.columns;
			setActiveColumnKey(String(active.id));
			setActiveColumnWidth(active.rect.current.initial?.width ?? 160);
		};
		const handleDragEnd = ({ active, over }: DragEndEvent) => {
			const original = dragStartColumnsRef.current;
			if (!columnEditing || !original || !over || active.id === over.id) {
				clearDraggingColumn();
				return;
			}
			const from = original.findIndex(({ key }) => key === active.id);
			const to = original.findIndex(({ key }) => key === over.id);
			if (from === -1 || to === -1) {
				clearDraggingColumn();
				return;
			}
			const next = arrayMove(original, from, to);
			if (!sameColumns(next, original)) {
				columnEditing.onChange(next);
				columnEditing.onCommit(next);
			}
			clearDraggingColumn();
		};
		const handleDragCancel = () => {
			clearDraggingColumn();
		};
		const clearDraggingColumn = () => {
			dragStartColumnsRef.current = undefined;
			setActiveColumnKey(undefined);
			setColumnTransforms({});
		};
		const renderColumnHeader = (header: TableColumnHeaderProps) => {
			if (!columnEditing) {
				return null;
			}
			const column = columnEditing.columns.find(({ key }) => key === header.column);
			if (!column) {
				return header.label;
			}
			return (
				<EditableColumnHeader
					header={header}
					column={column}
					setColumnTransforms={setColumnTransforms}
					onChange={(label) =>
						columnEditing.onChange(
							columnEditing.columns.map((candidate) =>
								candidate.key === column.key ? { ...candidate, label } : candidate,
							),
						)
					}
					onCommit={() => columnEditing.onCommit(columnEditing.columns)}
				/>
			);
		};
		const table = (
			<TableDisplay
				data={data}
				unreadableCells={unreadableCells}
				rowTotals={rowTotals}
				columns={resolvedColumns}
				columnLabels={columnLabels}
				tableContainerClassName={tableContainerClassName}
				maxRowsBeforePagination={maxRowsBeforePagination}
				compactFooter={true}
				conditionalFormats={conditionalFormats}
				humanizeColumnLabels={true}
				onVisibleRowsChange={columnEditing ? setVisibleRows : undefined}
				renderColumnHeader={columnEditing ? renderColumnHeader : undefined}
				columnClassName={
					activeColumnKey ? (column) => (column === activeColumnKey ? 'opacity-0' : undefined) : undefined
				}
				columnStyle={(column) =>
					column === activeColumnKey
						? undefined
						: {
								transform: columnTransforms[column]?.transform,
								transition: columnTransforms[column]?.transition,
							}
				}
			/>
		);
		const activeColumn = columnEditing?.columns.find(({ key }) => key === activeColumnKey);

		return (
			<div data-slot='data-table-card' className={cn('flex flex-col gap-2 border rounded-lg pt-2', className)}>
				<div
					className={cn(
						'flex items-center gap-1 px-3',
						title || leadingHeader ? 'justify-between' : 'justify-end',
					)}
				>
					{title || leadingHeader ? (
						<div className='flex min-w-0 items-center gap-1'>
							{leadingHeader}
							{title ? (
								<span className='text-sm font-medium truncate' {...partAttributes({ kind: 'title' })}>
									{title}
								</span>
							) : null}
						</div>
					) : null}
					<div className='flex items-center gap-1'>
						{headerActions}
						<Button
							variant='ghost-muted'
							size='icon-xs'
							className='hover:rounded-full hover:bg-accent/70'
							onClick={handleCopy}
							title='Copy rows'
						>
							<Copy className='size-3 text-muted-foreground/70' />
						</Button>
						<ExportDataMenu
							columns={resolvedColumns}
							columnLabels={columnLabels}
							data={data}
							filename={title || 'table'}
							onExport={handleExport}
						>
							<Button
								variant='ghost-muted'
								size='icon-xs'
								className='hover:rounded-full hover:bg-accent/70'
								title='Export data'
							>
								<Download className='size-3 text-muted-foreground/70' />
							</Button>
						</ExportDataMenu>
						<Button
							variant='ghost-muted'
							size='icon-xs'
							className='hover:rounded-full hover:bg-accent/70'
							onClick={() => setIsFullscreen(true)}
							title='View fullscreen'
						>
							<Maximize2 className='size-3 text-muted-foreground/70' />
						</Button>
					</div>
				</div>

				{replacementBody ??
					(columnEditing ? (
						<DndContext
							sensors={sensors}
							collisionDetection={closestCenter}
							onDragStart={handleDragStart}
							onDragEnd={handleDragEnd}
							onDragCancel={handleDragCancel}
						>
							<SortableContext
								items={columnEditing.columns.map(({ key }) => key)}
								strategy={horizontalListSortingStrategy}
							>
								{table}
							</SortableContext>
							<DragOverlay dropAnimation={null}>
								{activeColumn ? (
									<DraggedColumnOverlay
										column={activeColumn}
										rows={visibleRows}
										width={activeColumnWidth}
										dateFormat={dateFormat}
										cellBackground={overlayCellBackground}
										unreadableCells={unreadableCells}
									/>
								) : null}
							</DragOverlay>
						</DndContext>
					) : (
						table
					))}

				<Dialog open={isFullscreen} onOpenChange={setIsFullscreen}>
					<DialogContent className='flex max-h-[90vh] w-fit min-w-[32rem] max-w-[95vw] flex-col gap-2 sm:max-w-[95vw]'>
						<DialogTitle className='sr-only'>{title ?? 'Table'}</DialogTitle>
						<div className='flex flex-row justify-end gap-1 -my-1 px-5'>
							<Button
								variant='ghost-muted'
								size='icon-xs'
								className='hover:rounded-full'
								onClick={handleCopy}
								title='Copy rows'
							>
								<Copy className='size-3.5' />
							</Button>
							<ExportDataMenu
								columns={resolvedColumns}
								columnLabels={columnLabels}
								data={data}
								filename={title || 'table'}
								onExport={handleExport}
							>
								<Button
									variant='ghost-muted'
									size='icon-xs'
									className='hover:rounded-full'
									title='Export data'
								>
									<Download className='size-3.5' />
								</Button>
							</ExportDataMenu>
						</div>
						<TableDisplay
							data={data}
							unreadableCells={unreadableCells}
							rowTotals={rowTotals}
							columns={resolvedColumns}
							columnLabels={columnLabels}
							className='min-h-0 min-w-0 overflow-hidden rounded-lg border'
							tableContainerClassName='max-h-[75vh] border-t-0'
							maxRowsBeforePagination={maxRowsBeforePagination}
							compactFooter={true}
							conditionalFormats={conditionalFormats}
							humanizeColumnLabels={true}
						/>
					</DialogContent>
				</Dialog>
			</div>
		);
	},
);

function EditableColumnHeader({
	header,
	column,
	onChange,
	onCommit,
	setColumnTransforms,
}: {
	header: TableColumnHeaderProps;
	column: EditableTableColumn;
	onChange: (label: string) => void;
	onCommit: () => void;
	setColumnTransforms: Dispatch<SetStateAction<ColumnTransforms>>;
}) {
	const { attributes, listeners, setNodeRef, transform, transition } = useSortable({
		id: column.key,
	});
	const transformValue = CSS.Transform.toString(transform);
	useLayoutEffect(() => {
		setColumnTransforms((current) => {
			const previous = current[column.key];
			if (!transformValue) {
				if (!previous) {
					return current;
				}
				const next = { ...current };
				delete next[column.key];
				return next;
			}
			if (previous?.transform === transformValue && previous.transition === transition) {
				return current;
			}
			return {
				...current,
				[column.key]: {
					transform: transformValue,
					...(transition ? { transition } : {}),
				},
			};
		});
	}, [column.key, setColumnTransforms, transformValue, transition]);
	const label = column.label ?? header.label;
	const labelOnFocusRef = useRef(label);

	return (
		<div
			ref={setNodeRef}
			aria-label={`Reorder ${column.key}`}
			className='-mx-3 -my-2 flex w-[calc(100%+1.5rem)] min-w-0 touch-none cursor-grab items-center gap-0.5 px-3 py-2 active:cursor-grabbing'
			{...attributes}
			{...listeners}
		>
			<input
				value={label}
				style={{ width: `${Math.max(4, Math.min(14, label.length + 1))}ch` }}
				onPointerDown={(event) => event.stopPropagation()}
				onChange={(event) => onChange(event.target.value)}
				onFocus={() => {
					labelOnFocusRef.current = label;
				}}
				onBlur={() => {
					if (label !== labelOnFocusRef.current) {
						onCommit();
					}
				}}
				onKeyDown={(event) => {
					event.stopPropagation();
					if (event.key === 'Enter') {
						event.currentTarget.blur();
					}
				}}
				aria-label={`Display label for ${column.key}`}
				className='h-6 min-w-0 max-w-32 cursor-text border-0 border-b border-transparent bg-transparent px-0.5 text-left text-xs font-medium outline-none focus:border-primary dark:bg-transparent'
			/>
			<button
				type='button'
				onClick={header.onSort}
				onPointerDown={(event) => event.stopPropagation()}
				onKeyDown={(event) => event.stopPropagation()}
				aria-label={`Sort by ${label}`}
				className='flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground/60 hover:bg-accent hover:text-foreground'
			>
				<span className='inline-flex shrink-0 flex-col -space-y-1'>
					<ChevronUp
						className={cn(
							'size-3',
							header.sortDirection === 'asc' ? 'text-foreground' : 'text-muted-foreground/50',
						)}
					/>
					<ChevronDown
						className={cn(
							'size-3',
							header.sortDirection === 'desc' ? 'text-foreground' : 'text-muted-foreground/50',
						)}
					/>
				</span>
			</button>
		</div>
	);
}

function DraggedColumnOverlay({
	column,
	rows,
	width,
	dateFormat,
	cellBackground,
	unreadableCells,
}: {
	column: EditableTableColumn;
	rows: Record<string, unknown>[];
	width: number;
	dateFormat: DateFormatSettings;
	cellBackground: ((column: string, value: unknown) => string | undefined) | undefined;
	unreadableCells?: TableDisplayProps['unreadableCells'];
}) {
	const label = column.label?.trim() || formatColumnLabel(column.key);

	return (
		<div
			style={{ width }}
			className='pointer-events-none overflow-hidden rounded-md border bg-background shadow-xl'
		>
			<div className='border-b bg-panel px-2 py-1.5'>
				<div className='truncate text-xs font-medium text-foreground'>{label}</div>
				<div className='truncate font-mono text-[9px] text-muted-foreground'>{column.key}</div>
			</div>
			{rows.map((row, index) => {
				const value = row[column.key];
				return (
					<div
						key={index}
						className='h-7 truncate border-b border-border/50 px-3 py-1 font-mono text-[11px] leading-5 last:border-b-0'
						style={{ backgroundColor: cellBackground?.(column.key, value) }}
					>
						{unreadableCells?.get(row)?.has(column.key) ? (
							<span className='italic text-muted-foreground'>Unreadable</span>
						) : value === null || value === undefined ? (
							<span className='italic text-muted-foreground/60'>NULL</span>
						) : (
							formatCellValue(value, dateFormat)
						)}
					</div>
				);
			})}
		</div>
	);
}

function indexUnreadableCells(
	data: DataTableCardProps['data'],
	nonFiniteRowIndexes: DataTableCardProps['nonFiniteRowIndexes'],
): TableDisplayProps['unreadableCells'] {
	if (!nonFiniteRowIndexes?.length) {
		return undefined;
	}
	const cells = new Map<Record<string, unknown>, Set<string>>();
	for (const [column, indexes] of nonFiniteRowIndexes) {
		for (const index of indexes) {
			const row = data[index];
			if (!row || row[column] !== null) {
				continue;
			}
			const columns = cells.get(row) ?? new Set<string>();
			columns.add(column);
			cells.set(row, columns);
		}
	}
	return cells;
}

function sameColumns(left: EditableTableColumn[], right: EditableTableColumn[]): boolean {
	return (
		left.length === right.length &&
		left.every((column, index) => column.key === right[index]?.key && column.label === right[index]?.label)
	);
}

function inferColumns(data: Record<string, unknown>[]): string[] {
	const seen = new Set<string>();
	const columns: string[] = [];

	for (const row of data) {
		for (const column of Object.keys(row)) {
			if (seen.has(column)) {
				continue;
			}
			seen.add(column);
			columns.push(column);
		}
	}

	return columns;
}
