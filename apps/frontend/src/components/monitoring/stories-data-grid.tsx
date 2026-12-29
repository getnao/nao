import {
	flexRender,
	getCoreRowModel,
	getExpandedRowModel,
	getFilteredRowModel,
	getGroupedRowModel,
	getPaginationRowModel,
	getSortedRowModel,
	useReactTable,
} from '@tanstack/react-table';
import { ChevronDown, ChevronRight, Columns3, Group } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Fragment, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type {
	ColumnDef,
	ColumnFiltersState,
	ExpandedState,
	GroupingState,
	Row,
	RowSelectionState,
	SortingState,
} from '@tanstack/react-table';

import type { StoryMonitoringRow, StoryMonitoringStatus } from '@nao/backend/story-monitoring';
import type { StorySummary } from '@nao/shared/types';
import type { QueryDataMap } from '@/components/story-embeds';
import { CustomStoryThumbnail } from '@/components/custom-story-thumbnail';
import { ErrorRate, HIGH_ERROR_RATE } from '@/components/monitoring/error-rate';
import {
	ColumnMenu,
	EDGE_CELL_CLASS_NAME,
	MonitoringTableSection,
	QuickFilterChip,
	STICKY_HEADER_CLASS_NAME,
	valuesIn,
} from '@/components/monitoring/monitoring-table-section';
import { StatusPill } from '@/components/monitoring/status-label';
import { PublicLinkSwitch } from '@/components/monitoring/story-admin-actions';
import { SearchBar } from '@/components/search-bar';
import { Bars } from '@/components/story-monitoring-kpis';
import { StoryThumbnail } from '@/components/story-thumbnail';
import { Avatar } from '@/components/ui/avatar';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TablePagination } from '@/components/ui/table-pagination';
import { formatInteger, formatUsd } from '@/lib/monitoring-format';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

export type QuickFilter = 'over_limit' | 'unread' | 'failing' | 'public_link';
type GroupableColumn = 'owner' | 'status' | 'schedule' | 'publicLink';

export interface GridStory extends StoryMonitoringRow {
	lastReadDays: number | null;
}

const DAY_MS = 86_400_000;

const STATUS_LABELS: Record<StoryMonitoringStatus, string> = {
	live: 'Live',
	not_live: 'Not live',
	archived: 'Archived',
};

const QUICK_FILTERS: { id: QuickFilter; label: string; match: (story: GridStory) => boolean }[] = [
	{ id: 'over_limit', label: 'Over limit', match: (story) => story.costPerDay > story.limit },
	{ id: 'unread', label: 'Live, no reader', match: (story) => story.status === 'live' && story.views === 0 },
	{ id: 'failing', label: 'Failing', match: (story) => story.failureRate >= HIGH_ERROR_RATE },
	{ id: 'public_link', label: 'Public link', match: (story) => story.hasPublicLink },
];

const GROUP_OPTIONS: { value: GroupableColumn | 'none'; label: string }[] = [
	{ value: 'none', label: 'No grouping' },
	{ value: 'owner', label: 'Owner' },
	{ value: 'status', label: 'Status' },
	{ value: 'schedule', label: 'Refresh schedule' },
	{ value: 'publicLink', label: 'Public link' },
];

const PUBLIC_LINK_LABELS = { on: 'Public link on', off: 'No public link' } as const;

/** Spreadsheet-like list of every story: sort and filter any column, group by owner to get a leaderboard. */
export function StoriesDataGrid({
	stories: rows,
	quickFilters,
	onQuickFiltersChange: setQuickFilters,
	onOpenStory,
	renderSelectionActions,
}: {
	stories: StoryMonitoringRow[];
	quickFilters: QuickFilter[];
	onQuickFiltersChange: (filters: QuickFilter[]) => void;
	onOpenStory: (story: GridStory) => void;
	/** Gets the checked stories that the search and filters still show, and starts afresh when the checks change. */
	renderSelectionActions: (selected: GridStory[], clearSelection: () => void) => ReactNode;
}) {
	const [search, setSearch] = useState('');
	const [sorting, setSorting] = useState<SortingState>([{ id: 'costPerDay', desc: true }]);
	const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
	const [grouping, setGrouping] = useState<GroupingState>([]);
	const [expanded, setExpanded] = useState<ExpandedState>({});
	const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
	const thumbnails = useStoryThumbnails();
	const columns = useMemo(() => buildColumns(thumbnails), [thumbnails]);
	const stories = useMemo(() => rows.map(toGridStory), [rows]);

	const data = useMemo(() => {
		const query = search.trim().toLowerCase();
		return stories.filter(
			(story) =>
				(!query || story.title.toLowerCase().includes(query) || story.owner.toLowerCase().includes(query)) &&
				quickFilters.every((id) => QUICK_FILTERS.find((filter) => filter.id === id)!.match(story)),
		);
	}, [stories, search, quickFilters]);

	const table = useReactTable({
		data,
		columns,
		state: { sorting, columnFilters, grouping, expanded, rowSelection },
		getRowId: (story) => story.id,
		onRowSelectionChange: setRowSelection,
		onSortingChange: setSorting,
		onColumnFiltersChange: setColumnFilters,
		onGroupingChange: setGrouping,
		onExpandedChange: setExpanded,
		getCoreRowModel: getCoreRowModel(),
		getFilteredRowModel: getFilteredRowModel(),
		getSortedRowModel: getSortedRowModel(),
		getGroupedRowModel: getGroupedRowModel(),
		getExpandedRowModel: getExpandedRowModel(),
		getPaginationRowModel: getPaginationRowModel(),
		paginateExpandedRows: false,
		autoResetExpanded: false,
		initialState: { pagination: { pageSize: 15 } },
	});

	const groupValue = (grouping[0] as GroupableColumn | undefined) ?? 'none';
	const filteredCount = table.getFilteredRowModel().rows.length;
	const selected = table.getFilteredSelectedRowModel().flatRows.map((row) => row.original);

	return (
		<>
			<MonitoringTableSection
				title='Stories'
				shownCount={filteredCount}
				totalCount={stories.length}
				controls={
					<>
						<SearchBar
							value={search}
							onChange={setSearch}
							placeholder='Search stories or owners...'
							ariaLabel='Search stories or owners'
							className='sm:w-64'
						/>
						{QUICK_FILTERS.map((filter) => {
							const isOn = quickFilters.includes(filter.id);
							return (
								<QuickFilterChip
									key={filter.id}
									label={filter.label}
									count={stories.filter(filter.match).length}
									isOn={isOn}
									onToggle={() =>
										setQuickFilters(
											isOn
												? quickFilters.filter((id) => id !== filter.id)
												: [...quickFilters, filter.id],
										)
									}
								/>
							);
						})}
						<Select
							value={groupValue}
							onValueChange={(value) => {
								setGrouping(value === 'none' ? [] : [value]);
								setExpanded({});
							}}
						>
							<SelectTrigger className='h-8 w-auto gap-1.5 text-xs'>
								<Group className='size-3.5' />
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{GROUP_OPTIONS.map((option) => (
									<SelectItem key={option.value} value={option.value}>
										{option.value === 'none'
											? option.label
											: `Group by ${option.label.toLowerCase()}`}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<button
							type='button'
							className='flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs text-muted-foreground'
						>
							<Columns3 className='size-3.5' />
							Columns
						</button>
					</>
				}
				filters={
					columnFilters.length > 0 &&
					columnFilters.map((filter) => (
						<span key={filter.id} className='flex items-center gap-1 rounded-full bg-muted px-2.5 py-1'>
							<span className='text-muted-foreground'>{COLUMN_LABELS[filter.id]}:</span>
							{(filter.value as string[])
								.map((value) =>
									filter.id === 'status' ? STATUS_LABELS[value as StoryMonitoringStatus] : value,
								)
								.join(', ')}
							<button
								type='button'
								className='ml-1 text-muted-foreground hover:text-foreground'
								onClick={() => table.getColumn(filter.id)?.setFilterValue(undefined)}
							>
								×
							</button>
						</span>
					))
				}
				pagination={
					<TablePagination
						totalRows={table.getPrePaginationRowModel().rows.length}
						pageIndex={table.getState().pagination.pageIndex}
						pageSize={table.getState().pagination.pageSize}
						pageCount={table.getPageCount()}
						pageSizeOptions={[15, 50, 100]}
						onPageChange={(page) => table.setPageIndex(page)}
						onPageSizeChange={(size) => table.setPageSize(size)}
					/>
				}
			>
				<table className='w-full min-w-[900px] text-sm'>
					<TableHeader className={STICKY_HEADER_CLASS_NAME}>
						{table.getHeaderGroups().map((headerGroup) => (
							<TableRow key={headerGroup.id} className='hover:bg-transparent'>
								{headerGroup.headers.map((header) => (
									<TableHead
										key={header.id}
										className={cn(
											'h-9 px-3',
											EDGE_CELL_CLASS_NAME,
											header.column.id === SELECT_COLUMN_ID && 'w-9 pr-0',
											header.column.columnDef.meta?.align === 'right' && 'text-right',
										)}
									>
										{header.column.id === SELECT_COLUMN_ID ? (
											<Checkbox
												aria-label='Select all stories'
												checked={
													table.getIsAllRowsSelected() ||
													(table.getIsSomeRowsSelected() && 'indeterminate')
												}
												onCheckedChange={(checked) => table.toggleAllRowsSelected(!!checked)}
											/>
										) : (
											<ColumnMenu
												column={header.column}
												label={COLUMN_LABELS[header.column.id]}
												rows={stories}
												formatValue={(value) =>
													header.column.id === 'status'
														? STATUS_LABELS[value as StoryMonitoringStatus]
														: value
												}
											/>
										)}
									</TableHead>
								))}
							</TableRow>
						))}
					</TableHeader>
					<TableBody>
						{table.getRowModel().rows.map((row) => (
							<GridRow key={row.id} row={row} onOpenStory={onOpenStory} />
						))}
					</TableBody>
				</table>
			</MonitoringTableSection>
			<Fragment key={Object.keys(rowSelection).sort().join()}>
				{renderSelectionActions(selected, () => setRowSelection({}))}
			</Fragment>
		</>
	);
}

function GridRow({ row, onOpenStory }: { row: Row<GridStory>; onOpenStory: (story: GridStory) => void }) {
	const isGroup = row.getIsGrouped();
	return (
		<TableRow
			onClick={isGroup ? row.getToggleExpandedHandler() : () => onOpenStory(row.original)}
			className={cn(
				'!border-0 cursor-pointer',
				isGroup && 'bg-muted/25 font-medium',
				row.depth > 0 && 'text-[13px]',
			)}
		>
			{row.getVisibleCells().map((cell) => (
				<TableCell
					key={cell.id}
					className={cn(
						'px-3 py-2',
						EDGE_CELL_CLASS_NAME,
						cell.column.id === SELECT_COLUMN_ID && 'w-9 pr-0',
						cell.column.columnDef.meta?.align === 'right' && 'text-right tabular-nums',
					)}
				>
					{cell.getIsGrouped() ? (
						<span className='flex items-center gap-1.5'>
							{row.getIsExpanded() ? (
								<ChevronDown className='size-3.5' />
							) : (
								<ChevronRight className='size-3.5' />
							)}
							{cell.column.id === 'status'
								? STATUS_LABELS[cell.getValue() as StoryMonitoringStatus]
								: String(cell.getValue())}
						</span>
					) : cell.getIsAggregated() ? (
						flexRender(
							cell.column.columnDef.aggregatedCell ?? cell.column.columnDef.cell,
							cell.getContext(),
						)
					) : cell.getIsPlaceholder() ? null : (
						flexRender(cell.column.columnDef.cell, cell.getContext())
					)}
				</TableCell>
			))}
		</TableRow>
	);
}

const COLUMN_LABELS: Record<string, string> = {
	title: 'Story',
	owner: 'Owner',
	status: 'Status',
	schedule: 'Refresh',
	publicLink: 'Public link',
	views: 'Views',
	lastReadDays: 'Last read',
	failureRate: 'Failures',
	costPerDay: 'Cost per day',
};

const SELECT_COLUMN_ID = 'select';

/** On a group row, the checkbox takes every story of the group. */
function SelectCell({ row }: { row: Row<GridStory> }) {
	const isGroup = row.getIsGrouped();
	return (
		<Checkbox
			aria-label={isGroup ? 'Select the stories of this group' : `Select ${row.original.title}`}
			checked={
				isGroup
					? row.getIsAllSubRowsSelected() || (row.getIsSomeSelected() && 'indeterminate')
					: row.getIsSelected()
			}
			onCheckedChange={(checked) => row.toggleSelected(!!checked)}
			onClick={(event) => event.stopPropagation()}
		/>
	);
}

function buildColumns(thumbnails: Map<string, ThumbnailSource>): ColumnDef<GridStory>[] {
	return [
		{
			id: SELECT_COLUMN_ID,
			enableGrouping: false,
			enableSorting: false,
			cell: SelectCell,
			aggregatedCell: SelectCell,
		},
		{
			accessorKey: 'title',
			enableGrouping: false,
			cell: ({ row }) => (
				<span className='flex items-center gap-2.5'>
					<GridThumbnail source={thumbnails.get(row.original.id)} />
					<span className='block max-w-44 truncate font-medium'>{row.original.title}</span>
				</span>
			),
			aggregationFn: (_columnId, leafRows) => leafRows.length,
			aggregatedCell: ({ row }) => {
				const leaves = row.getLeafRows();
				const live = leaves.filter((leaf) => leaf.original.status === 'live').length;
				return (
					<span className='font-normal text-muted-foreground'>
						{leaves.length} stories · {live} live
					</span>
				);
			},
		},
		{
			accessorKey: 'owner',
			filterFn: valuesIn,
			meta: { filterable: true },
			cell: ({ row }) => (
				<span className='flex items-center gap-2 whitespace-nowrap'>
					<Avatar username={row.original.owner} size='sm' className='size-5 shrink-0 text-[10px]' />
					{row.original.owner}
				</span>
			),
		},
		{
			accessorKey: 'status',
			filterFn: valuesIn,
			meta: { filterable: true },
			cell: ({ row }) => (
				<StatusPill
					tone={row.original.status === 'live' ? 'live' : 'idle'}
					label={STATUS_LABELS[row.original.status]}
				/>
			),
		},
		{
			accessorKey: 'schedule',
			filterFn: valuesIn,
			meta: { filterable: true },
			cell: ({ row }) => <span className='whitespace-nowrap text-muted-foreground'>{row.original.schedule}</span>,
		},
		{
			id: 'publicLink',
			accessorFn: (story) => (story.hasPublicLink ? PUBLIC_LINK_LABELS.on : PUBLIC_LINK_LABELS.off),
			filterFn: valuesIn,
			meta: { filterable: true },
			cell: ({ row }) => <PublicLinkSwitch story={row.original} />,
			aggregatedCell: () => null,
		},
		{
			accessorKey: 'views',
			aggregationFn: 'sum',
			meta: { align: 'right' },
			cell: ({ row }) => <ViewsCell views={row.original.views} readers={row.original.readers} />,
			aggregatedCell: ({ row, getValue }) => (
				<ViewsCell
					views={getValue<number>()}
					readers={row.getLeafRows().reduce((sum, leaf) => sum + (leaf.original?.readers ?? 0), 0)}
				/>
			),
		},
		{
			accessorKey: 'lastReadDays',
			aggregationFn: 'min',
			sortUndefined: 'last',
			cell: ({ row, getValue }) => (
				<LastRead days={getValue<number | null>()} isLive={row.original?.status === 'live'} />
			),
			aggregatedCell: ({ getValue }) => <LastRead days={getValue<number | null>()} isLive={false} />,
		},
		{
			accessorKey: 'failureRate',
			aggregationFn: 'mean',
			meta: { align: 'right' },
			cell: ({ row, getValue }) => <ErrorRate rate={row.original?.refreshes ? getValue<number>() : null} />,
			aggregatedCell: ({ getValue }) => <ErrorRate rate={getValue<number>()} />,
		},
		{
			accessorKey: 'costPerDay',
			aggregationFn: 'sum',
			meta: { align: 'right' },
			cell: ({ row }) => <CostCell story={row.original} />,
			aggregatedCell: ({ getValue, row }) => (
				<span className='inline-flex items-center justify-end gap-2 whitespace-nowrap'>
					<span className='h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted'>
						<span
							className='block h-full rounded-full bg-chart-1'
							style={{ width: `${Math.min(100, (getValue<number>() / 12) * 100)}%` }}
						/>
					</span>
					<span
						className={cn(
							'min-w-11 text-right',
							row.getLeafRows().some((leaf) => leaf.original.costPerDay > leaf.original.limit) &&
								'text-destructive',
						)}
					>
						{formatUsd(getValue<number>())}
					</span>
				</span>
			),
		},
	];
}

interface ThumbnailSource {
	storyId: string;
	version?: number;
	format: string;
	summary: StorySummary;
	kpiPreviewData: QueryDataMap | null;
	canShowThumbnail: boolean;
}

interface ThumbnailFields {
	version: number;
	format: string;
	summary: StorySummary;
	kpiPreviewData: unknown;
}

/** Thumbnails of the stories the admin can open, as on the stories page; the others keep an empty frame. */
function useStoryThumbnails(): Map<string, ThumbnailSource> {
	const project = useQuery(trpc.project.getCurrent.queryOptions());
	const projectId = project.data?.id;
	const enabled = !!projectId;
	const chatStories = useQuery({ ...trpc.story.listAll.queryOptions({ projectId }), enabled }).data;
	const archivedChatStories = useQuery({ ...trpc.story.listArchived.queryOptions({ projectId }), enabled }).data;
	const standaloneStories = useQuery({ ...trpc.story.listStandalone.queryOptions(), enabled }).data;
	const archivedStandaloneStories = useQuery({ ...trpc.story.listStandaloneArchived.queryOptions(), enabled }).data;
	const sharedStories = useQuery({
		...trpc.storyShare.list.queryOptions({ projectId: projectId ?? '' }),
		enabled,
	}).data;
	const archivedSharedStories = useQuery({ ...trpc.story.listSharedArchived.queryOptions(), enabled }).data;
	return useMemo(() => {
		const shared = [...(sharedStories ?? []), ...(archivedSharedStories ?? [])].map((story) =>
			toThumbnailSource(story.storyId, story, story.canShowThumbnail),
		);
		const owned = [
			...(chatStories ?? []),
			...(archivedChatStories ?? []),
			...(standaloneStories ?? []),
			...(archivedStandaloneStories ?? []),
		].map((story) => toThumbnailSource(story.id, story, true));
		return new Map([...shared, ...owned].map((source) => [source.storyId, source]));
	}, [
		chatStories,
		archivedChatStories,
		standaloneStories,
		archivedStandaloneStories,
		sharedStories,
		archivedSharedStories,
	]);
}

function toThumbnailSource(storyId: string, story: ThumbnailFields, canShowThumbnail: boolean): ThumbnailSource {
	return {
		storyId,
		version: story.version,
		format: story.format,
		summary: story.summary,
		kpiPreviewData: story.kpiPreviewData as QueryDataMap | null,
		canShowThumbnail,
	};
}

function toGridStory(story: StoryMonitoringRow): GridStory {
	return {
		...story,
		lastReadDays: story.lastReadAt ? Math.floor((Date.now() - story.lastReadAt.getTime()) / DAY_MS) : null,
	};
}

function GridThumbnail({ source }: { source?: ThumbnailSource }) {
	return (
		<span className='relative h-9 w-14 shrink-0 overflow-hidden rounded-md bg-muted/50'>
			{source &&
				(source.format === 'custom' ? (
					<CustomStoryThumbnail
						key={source.canShowThumbnail ? 'clear' : 'restricted'}
						storyId={source.storyId}
						version={source.version}
						summary={source.canShowThumbnail ? source.summary : undefined}
						queryData={source.canShowThumbnail ? source.kpiPreviewData : undefined}
						isToolPart
					/>
				) : (
					<StoryThumbnail
						summary={source.summary}
						queryData={source.kpiPreviewData}
						isToolPart
						className='overflow-visible'
					/>
				))}
		</span>
	);
}

function ViewsCell({ views, readers }: { views: number; readers: number }) {
	return (
		<span className='flex flex-col items-end leading-tight'>
			<span>{formatInteger(views)}</span>
			<span className='text-xs text-muted-foreground'>{formatInteger(readers)} readers</span>
		</span>
	);
}

function LastRead({ days, isLive }: { days: number | null; isLive: boolean }) {
	if (days === null) {
		return <span className='text-muted-foreground'>never</span>;
	}
	const label = days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
	return (
		<span
			className={cn(
				'whitespace-nowrap',
				isLive && days > 14 ? 'text-amber-600 dark:text-amber-500' : 'text-muted-foreground',
			)}
		>
			{label}
		</span>
	);
}

function CostCell({ story }: { story: GridStory }) {
	if (story.status !== 'live') {
		return <span className='text-muted-foreground'>—</span>;
	}
	const isOver = story.costPerDay > story.limit;
	return (
		<span className='inline-flex items-center justify-end gap-2 whitespace-nowrap'>
			<span className='h-5 w-16 shrink-0'>
				<Bars values={story.dailyCost} threshold={story.limit} />
			</span>
			<span className={cn('min-w-11 text-right', isOver && 'font-medium text-destructive')}>
				{formatUsd(story.costPerDay)}
			</span>
		</span>
	);
}
