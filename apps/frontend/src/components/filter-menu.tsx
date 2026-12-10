import { ListFilter, X } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

export interface FilterMenuOption<TKey extends string> {
	key: TKey;
	label: ReactNode;
	count?: number;
}

/** The Inbox's filter button: checkable sections, each option with its count. */
export function FilterMenu({
	hasActiveFilters,
	onClear,
	children,
}: {
	hasActiveFilters: boolean;
	onClear: () => void;
	children: ReactNode;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant='ghost'
					className={cn('relative h-8 px-2', hasActiveFilters ? 'text-foreground' : 'text-muted-foreground')}
					aria-label='Filter'
				>
					<span className='relative'>
						<ListFilter className='size-4' />
						{hasActiveFilters && (
							<span className='absolute -right-0.5 top-0 size-1.5 rounded-full bg-primary' />
						)}
					</span>
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align='end' className='w-56'>
				{children}
				{hasActiveFilters && (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuItem onSelect={onClear}>
							<X className='size-3.5' />
							Clear filters
						</DropdownMenuItem>
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function FilterMenuSection<TKey extends string>({
	label,
	options,
	selected,
	onToggle,
	separated,
}: {
	label: string;
	options: FilterMenuOption<TKey>[];
	selected: TKey[];
	onToggle: (key: TKey) => void;
	separated?: boolean;
}) {
	if (options.length === 0) {
		return null;
	}
	return (
		<>
			{separated && <DropdownMenuSeparator />}
			<DropdownMenuLabel>{label}</DropdownMenuLabel>
			{options.map((option) => (
				<DropdownMenuCheckboxItem
					key={option.key}
					checked={selected.includes(option.key)}
					onSelect={(event) => event.preventDefault()}
					onCheckedChange={() => onToggle(option.key)}
					className='justify-between gap-4'
				>
					<span>{option.label}</span>
					{option.count !== undefined && <span className='text-muted-foreground'>{option.count}</span>}
				</DropdownMenuCheckboxItem>
			))}
		</>
	);
}

export function toggleFilterValue<T>(values: T[], value: T): T[] {
	return values.includes(value) ? values.filter((current) => current !== value) : [...values, value];
}
