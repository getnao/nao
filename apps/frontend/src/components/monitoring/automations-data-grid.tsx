import {
	flexRender,
	getCoreRowModel,
	getFilteredRowModel,
	getPaginationRowModel,
	getSortedRowModel,
	useReactTable,
} from '@tanstack/react-table';
import { useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import type { ColumnDef, ColumnFiltersState, SortingState } from '@tanstack/react-table';
import type { AutomationMonitoringRow } from '@nao/backend/monitoring';

import type { PillTone } from '@/components/monitoring/status-label';
import { ErrorRate, HIGH_ERROR_RATE } from '@/components/monitoring/error-rate';
import {
	ColumnMenu,
	EDGE_CELL_CLASS_NAME,
	MonitoringTableSection,
	QuickFilterChip,
	STICKY_HEADER_CLASS_NAME,
	valuesIn,
} from '@/components/monitoring/monitoring-table-section';
import { RunStatusLabel, StatusPill } from '@/components/monitoring/status-label';
import { SearchBar } from '@/components/search-bar';
import { Bars } from '@/components/story-monitoring-kpis';
import { Avatar } from '@/components/ui/avatar';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TablePagination } from '@/components/ui/table-pagination';
import { formatDateTime, formatDuration, formatInteger, TRIGGER_LABELS } from '@/lib/monitoring-format';
import { cn } from '@/lib/utils';

export type AutomationHealth = 'active' | 'failing' | 'paused';
export type AutomationQuickFilter = 'failing' | 'paused' | 'never_ran';

interface GridAutomation extends AutomationMonitoringRow {
	health: AutomationHealth;
	ownerName: string;
	triggerLabel: string;
}

const HEALTH_DISPLAY: Record<AutomationHealth, { label: string; tone: PillTone }> = {
	active: { label: 'Active', tone: 'live' },
	failing: { label: 'Failing', tone: 'failing' },
	paused: { label: 'Paused', tone: 'idle' },
};

const QUICK_FILTERS: { id: AutomationQuickFilter; label: string; match: (automation: GridAutomation) => boolean }[] = [
	{ id: 'failing', label: 'Failing', match: (automation) => automation.health === 'failing' },
	{ id: 'paused', label: 'Paused', match: (automation) => automation.health === 'paused' },
	{ id: 'never_ran', label: 'Never ran', match: (automation) => automation.lastRun === null },
];

const COLUMN_LABELS: Record<string, string> = {
	title: 'Automation',
	ownerName: 'Owner',
	health: 'Status',
	triggerLabel: 'Trigger',
	runs: 'Runs',
	failureRate: 'Failures',
	durationP50Ms: 'Median duration',
	lastRunAt: 'Last run',
};

/** Paused wins over failing: a paused automation no longer runs, whatever its past failures. */
export function getAutomationHealth(automation: AutomationMonitoringRow): AutomationHealth {
	if (!automation.isActive) {
		return 'paused';
	}
	return automation.failureRate >= HIGH_ERROR_RATE ? 'failing' : 'active';
}

/** Every automation of the project, sortable and filterable like the stories grid; a row opens the automation when shared with the admin. */
export function AutomationsDataGrid({
	automations: rows,
	quickFilters,
	onQuickFiltersChange: setQuickFilters,
}: {
	automations: AutomationMonitoringRow[];
	quickFilters: AutomationQuickFilter[];
	onQuickFiltersChange: (filters: AutomationQuickFilter[]) => void;
}) {
	const navigate = useNavigate();
	const [search, setSearch] = useState('');
	const [sorting, setSorting] = useState<SortingState>([]);
	const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
	const automations = useMemo(() => rows.map(toGridAutomation), [rows]);

	const data = useMemo(() => {
		const query = search.trim().toLowerCase();
		return automations.filter(
			(automation) =>
				(!query ||
					automation.title.toLowerCase().includes(query) ||
					automation.ownerName.toLowerCase().includes(query)) &&
				quickFilters.every((id) => QUICK_FILTERS.find((filter) => filter.id === id)!.match(automation)),
		);
	}, [automations, search, quickFilters]);

	const table = useReactTable({
		data,
		columns: COLUMNS,
		state: { sorting, columnFilters },
		onSortingChange: setSorting,
		onColumnFiltersChange: setColumnFilters,
		enableGrouping: false,
		getCoreRowModel: getCoreRowModel(),
		getFilteredRowModel: getFilteredRowModel(),
		getSortedRowModel: getSortedRowModel(),
		getPaginationRowModel: getPaginationRowModel(),
		initialState: { pagination: { pageSize: 15 } },
	});

	return (
		<MonitoringTableSection
			title='Automations'
			shownCount={table.getFilteredRowModel().rows.length}
			totalCount={automations.length}
			controls={
				<>
					<SearchBar
						value={search}
						onChange={setSearch}
						placeholder='Search automations or owners...'
						ariaLabel='Search automations or owners'
						className='sm:w-64'
					/>
					{QUICK_FILTERS.map((filter) => {
						const isOn = quickFilters.includes(filter.id);
						return (
							<QuickFilterChip
								key={filter.id}
								label={filter.label}
								count={automations.filter(filter.match).length}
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
				</>
			}
			filters={
				columnFilters.length > 0 &&
				columnFilters.map((filter) => (
					<span key={filter.id} className='flex items-center gap-1 rounded-full bg-muted px-2.5 py-1'>
						<span className='text-muted-foreground'>{COLUMN_LABELS[filter.id]}:</span>
						{(filter.value as string[]).map((value) => formatFilterValue(filter.id, value)).join(', ')}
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
										header.column.columnDef.meta?.align === 'right' && 'text-right',
									)}
								>
									<ColumnMenu
										column={header.column}
										label={COLUMN_LABELS[header.column.id]}
										rows={automations}
										formatValue={(value) => formatFilterValue(header.column.id, value)}
									/>
								</TableHead>
							))}
						</TableRow>
					))}
				</TableHeader>
				<TableBody>
					{table.getRowModel().rows.length === 0 ? (
						<TableRow className='hover:bg-transparent'>
							<TableCell
								colSpan={COLUMNS.length}
								className='py-10 text-center text-sm text-muted-foreground'
							>
								No automation matches your filters.
							</TableCell>
						</TableRow>
					) : (
						table.getRowModel().rows.map((row) => (
							<TableRow
								key={row.id}
								onClick={
									row.original.canOpen
										? () =>
												navigate({
													to: '/automations/$automationId',
													params: { automationId: row.original.id },
												})
										: undefined
								}
								className={cn('!border-0', row.original.canOpen && 'cursor-pointer')}
							>
								{row.getVisibleCells().map((cell) => (
									<TableCell
										key={cell.id}
										className={cn(
											'px-3 py-2',
											EDGE_CELL_CLASS_NAME,
											cell.column.columnDef.meta?.align === 'right' && 'text-right tabular-nums',
										)}
									>
										{flexRender(cell.column.columnDef.cell, cell.getContext())}
									</TableCell>
								))}
							</TableRow>
						))
					)}
				</TableBody>
			</table>
		</MonitoringTableSection>
	);
}

const COLUMNS: ColumnDef<GridAutomation>[] = [
	{
		accessorKey: 'title',
		cell: ({ row }) => <span className='block max-w-56 truncate font-medium'>{row.original.title}</span>,
	},
	{
		accessorKey: 'ownerName',
		filterFn: valuesIn,
		meta: { filterable: true },
		cell: ({ row }) => (
			<span className='flex items-center gap-2 whitespace-nowrap'>
				<Avatar username={row.original.ownerName} size='sm' className='size-5 shrink-0 text-[10px]' />
				{row.original.ownerName}
			</span>
		),
	},
	{
		accessorKey: 'health',
		filterFn: valuesIn,
		meta: { filterable: true },
		cell: ({ row }) => {
			const display = HEALTH_DISPLAY[row.original.health];
			return <StatusPill tone={display.tone} label={display.label} />;
		},
	},
	{
		accessorKey: 'triggerLabel',
		filterFn: valuesIn,
		meta: { filterable: true },
		cell: ({ row }) => <span className='whitespace-nowrap text-muted-foreground'>{row.original.triggerLabel}</span>,
	},
	{
		accessorKey: 'runs',
		meta: { align: 'right' },
		cell: ({ row }) => (
			<span className='inline-flex items-center justify-end gap-2 whitespace-nowrap'>
				<span className='h-5 w-16 shrink-0'>
					<Bars values={row.original.runsPerBucket} failed={row.original.failedPerBucket} />
				</span>
				<span className='min-w-8 text-right'>{formatInteger(row.original.runs)}</span>
			</span>
		),
	},
	{
		accessorKey: 'failureRate',
		meta: { align: 'right' },
		cell: ({ row, getValue }) => <ErrorRate rate={row.original.runs > 0 ? getValue<number>() : null} />,
	},
	{
		id: 'durationP50Ms',
		accessorFn: (automation) => automation.durationP50Ms ?? undefined,
		sortUndefined: 'last',
		meta: { align: 'right' },
		cell: ({ row }) => formatDuration(row.original.durationP50Ms),
	},
	{
		id: 'lastRunAt',
		accessorFn: (automation) => automation.lastRun?.startedAt.getTime(),
		sortUndefined: 'last',
		cell: ({ row }) => {
			const { lastRun } = row.original;
			if (!lastRun) {
				return <span className='text-muted-foreground'>never</span>;
			}
			return (
				<span className='flex items-center gap-2 whitespace-nowrap text-muted-foreground'>
					<RunStatusLabel status={lastRun.status} className='text-foreground' />
					{formatDateTime(lastRun.startedAt)}
				</span>
			);
		},
	},
];

function formatFilterValue(columnId: string, value: string): string {
	return columnId === 'health' ? HEALTH_DISPLAY[value as AutomationHealth].label : value;
}

function toGridAutomation(automation: AutomationMonitoringRow): GridAutomation {
	return {
		...automation,
		health: getAutomationHealth(automation),
		ownerName: automation.owner?.name ?? 'Deleted user',
		triggerLabel:
			automation.triggers.length > 0
				? automation.triggers.map((trigger) => TRIGGER_LABELS[trigger]).join(', ')
				: 'Manual only',
	};
}
