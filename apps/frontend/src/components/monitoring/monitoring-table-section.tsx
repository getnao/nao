import { ArrowDown, ArrowUp, ChevronDown, Group } from 'lucide-react';
import type { Column, Row } from '@tanstack/react-table';
import type { ReactNode } from 'react';

import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatInteger } from '@/lib/monitoring-format';
import { cn } from '@/lib/utils';

export const EDGE_CELL_CLASS_NAME = 'first:pl-4 first:md:pl-8 last:pr-4 last:md:pr-8';
export const STICKY_HEADER_CLASS_NAME =
	'sticky top-0 z-10 bg-background shadow-[inset_0_1px_0_var(--border),inset_0_-1px_0_var(--border)] [&_tr]:border-b-0';

/** The main table of a monitoring tab, like Chats replay: it fills the page, scrolls on its own and keeps its pagination visible. */
export function MonitoringTableSection({
	title,
	shownCount,
	totalCount,
	controls,
	filters,
	pagination,
	children,
}: {
	title: string;
	shownCount: number;
	totalCount: number;
	controls: ReactNode;
	filters?: ReactNode;
	pagination: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className='flex min-h-[400px] min-w-0 flex-1 flex-col overflow-hidden xl:min-h-0'>
			<div className='flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 pb-2 md:px-8'>
				<h2 className='text-sm font-semibold'>
					{title}
					<span className='ml-2 text-xs font-normal text-muted-foreground'>
						{formatInteger(shownCount)} of {formatInteger(totalCount)}
					</span>
				</h2>
				<div className='flex flex-wrap items-center gap-2'>{controls}</div>
			</div>
			{filters && (
				<div className='flex shrink-0 flex-wrap items-center gap-1.5 px-4 pb-2 text-xs md:px-8'>{filters}</div>
			)}
			<div className='min-h-0 flex-1 overflow-auto overscroll-contain'>{children}</div>
			<div className='shrink-0 bg-background'>{pagination}</div>
		</section>
	);
}

export function QuickFilterChip({
	label,
	count,
	isOn,
	onToggle,
}: {
	label: string;
	count: number;
	isOn: boolean;
	onToggle: () => void;
}) {
	return (
		<button
			type='button'
			onClick={onToggle}
			aria-pressed={isOn}
			className={cn(
				'h-8 rounded-full border px-3 text-xs',
				isOn ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
			)}
		>
			{label}
			<span className='ml-1.5 text-muted-foreground'>{count}</span>
		</button>
	);
}

/** Header as a menu, like a spreadsheet: sort, filter on the column's values, group by it. */
export function ColumnMenu<T>({
	column,
	label,
	rows,
	formatValue = (value) => value,
}: {
	column: Column<T>;
	label: string;
	rows: T[];
	formatValue?: (value: string) => string;
}) {
	const sorted = column.getIsSorted();
	const filterValues = (column.getFilterValue() as string[] | undefined) ?? [];
	const canFilter = column.getCanFilter() && column.columnDef.meta?.filterable;
	const facets = canFilter ? countValues(rows, column) : [];

	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				className={cn(
					'inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground',
					(sorted || filterValues.length > 0) && 'text-foreground',
				)}
			>
				{label}
				{sorted === 'asc' && <ArrowUp className='size-3' />}
				{sorted === 'desc' && <ArrowDown className='size-3' />}
				{filterValues.length > 0 && <span className='size-1.5 rounded-full bg-primary' />}
				<ChevronDown className='size-3 opacity-50' />
			</DropdownMenuTrigger>
			<DropdownMenuContent align='start' className='w-56'>
				<DropdownMenuItem onSelect={() => column.toggleSorting(false)}>
					<ArrowUp /> Sort ascending
				</DropdownMenuItem>
				<DropdownMenuItem onSelect={() => column.toggleSorting(true)}>
					<ArrowDown /> Sort descending
				</DropdownMenuItem>
				{column.getCanGroup() && (
					<DropdownMenuItem onSelect={() => column.toggleGrouping()}>
						<Group /> {column.getIsGrouped() ? 'Ungroup' : `Group by ${label.toLowerCase()}`}
					</DropdownMenuItem>
				)}
				{canFilter && (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuLabel className='text-xs text-muted-foreground'>Show only</DropdownMenuLabel>
						{facets.map(([value, count]) => (
							<DropdownMenuCheckboxItem
								key={value}
								checked={filterValues.includes(value)}
								onSelect={(event) => event.preventDefault()}
								onCheckedChange={(checked) => {
									const next = checked
										? [...filterValues, value]
										: filterValues.filter((item) => item !== value);
									column.setFilterValue(next.length ? next : undefined);
								}}
							>
								<span className='flex-1 truncate'>{formatValue(value)}</span>
								<span className='text-xs text-muted-foreground tabular-nums'>{count}</span>
							</DropdownMenuCheckboxItem>
						))}
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** Column filter set by the column menu's "Show only" checkboxes. */
export function valuesIn<T>(row: Row<T>, id: string, filterValue: string[]): boolean {
	return filterValue.includes(String(row.getValue(id)));
}

function countValues<T>(rows: T[], column: Column<T>): [string, number][] {
	const counts = new Map<string, number>();
	rows.forEach((row, index) => {
		const value = String(column.accessorFn?.(row, index));
		counts.set(value, (counts.get(value) ?? 0) + 1);
	});
	return [...counts.entries()].sort((left, right) => right[1] - left[1]);
}

declare module '@tanstack/react-table' {
	// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the augmentation must repeat the library's type parameters
	interface ColumnMeta<TData, TValue> {
		align?: 'right';
		filterable?: boolean;
	}
}
