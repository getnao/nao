import { Activity, Archive, ChevronDown, Globe, ListFilter, BadgeCheck, Star } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { StoryCreationSource } from '@nao/shared/types';
import type { StoriesFilters, StoriesFormatFilter, StoriesOwnerFilter, StoriesSourceFilter } from '@/lib/stories-page';
import { BOARD_FILE_TYPE, countActiveFilters, DEFAULT_FILTERS } from '@/lib/stories-page';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FilterChip } from '@/components/ui/filter-chip';
import { cn } from '@/lib/utils';

export const TOOLBAR_BUTTON_CLASS = 'h-9 gap-1.5 rounded-full border px-3.5 font-normal';

type ToggleFilterKey = 'certifiedOnly' | 'liveOnly' | 'favoritesOnly' | 'sharedOnly';

const TOGGLE_FILTERS: { key: ToggleFilterKey; label: string; icon: LucideIcon }[] = [
	{ key: 'certifiedOnly', label: 'Certified', icon: BadgeCheck },
	{ key: 'liveOnly', label: 'Live', icon: Activity },
	{ key: 'favoritesOnly', label: 'Favorites', icon: Star },
	{ key: 'sharedOnly', label: 'Shared', icon: Globe },
];

const FORMAT_OPTIONS: { value: StoriesFormatFilter; label: string }[] = [
	{ value: 'any', label: 'Any type' },
	{ value: 'custom', label: 'Custom' },
	{ value: 'classic', label: 'Markdown' },
	{ value: BOARD_FILE_TYPE, label: 'dbt Charts' },
];

const OWNER_OPTIONS: { value: StoriesOwnerFilter; label: string; chipLabel: string }[] = [
	{ value: 'anyone', label: 'Anyone', chipLabel: '' },
	{ value: 'me', label: 'Me', chipLabel: 'Created by me' },
	{ value: 'others', label: 'Others', chipLabel: 'Created by others' },
];

const SOURCE_OPTIONS: { value: StoryCreationSource; label: string }[] = [
	{ value: 'chat', label: 'nao chat' },
	{ value: 'mcp', label: 'MCP client' },
	{ value: 'slack', label: 'Slack' },
	{ value: 'teams', label: 'Teams' },
	{ value: 'whatsapp', label: 'WhatsApp' },
	{ value: 'telegram', label: 'Telegram' },
	{ value: 'mattermost', label: 'Mattermost' },
	{ value: 'discord', label: 'Discord' },
	{ value: 'automation', label: 'Automation' },
	{ value: 'copy', label: 'Duplicate' },
];

type FiltersProps = {
	filters: StoriesFilters;
	onFiltersChange: (filters: StoriesFilters) => void;
	showArchived: boolean;
	onShowArchivedChange: (value: boolean) => void;
	/** False when the project lists no board file, so their type is not offered. */
	hasBoardFiles?: boolean;
	/** Only the sources of the listed stories are offered, so the menu stays short. */
	creationSources?: Set<StoryCreationSource>;
};

export function StoriesFiltersMenu({
	filters,
	onFiltersChange,
	showArchived,
	onShowArchivedChange,
	hasBoardFiles = false,
	creationSources = new Set(),
}: FiltersProps) {
	const activeCount = countActiveFilters(filters) + Number(showArchived);
	const formatOptions = FORMAT_OPTIONS.filter((option) => option.value !== BOARD_FILE_TYPE || hasBoardFiles);
	const sourceOptions = SOURCE_OPTIONS.filter(
		(option) => creationSources.has(option.value) || option.value === filters.source,
	);

	function clearAll() {
		onFiltersChange(DEFAULT_FILTERS);
		onShowArchivedChange(false);
	}

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant='ghost' className={cn(TOOLBAR_BUTTON_CLASS, activeCount > 0 && 'bg-accent')}>
					<ListFilter />
					Filters
					{activeCount > 0 && (
						<span className='rounded-full bg-foreground px-1.5 text-[10px] font-medium leading-4 text-background tabular-nums'>
							{activeCount}
						</span>
					)}
					<ChevronDown className='size-3.5 text-muted-foreground' />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align='end' className='w-56'>
				<DropdownMenuLabel>Show only</DropdownMenuLabel>
				{TOGGLE_FILTERS.map(({ key, label, icon: Icon }) => (
					<DropdownMenuCheckboxItem
						key={key}
						checked={filters[key]}
						onCheckedChange={(checked) => onFiltersChange({ ...filters, [key]: checked })}
						onSelect={(event) => event.preventDefault()}
					>
						<Icon />
						{label}
					</DropdownMenuCheckboxItem>
				))}
				<DropdownMenuCheckboxItem
					checked={showArchived}
					onCheckedChange={onShowArchivedChange}
					onSelect={(event) => event.preventDefault()}
				>
					<Archive />
					Archived
				</DropdownMenuCheckboxItem>
				<DropdownMenuSeparator />
				<DropdownMenuLabel>Type</DropdownMenuLabel>
				<DropdownMenuRadioGroup
					value={filters.format}
					onValueChange={(format) => onFiltersChange({ ...filters, format: format as StoriesFormatFilter })}
				>
					{formatOptions.map((option) => (
						<DropdownMenuRadioItem
							key={option.value}
							value={option.value}
							indicator='check'
							onSelect={(event) => event.preventDefault()}
						>
							{option.label}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
				<DropdownMenuSeparator />
				<DropdownMenuLabel>Created by</DropdownMenuLabel>
				<DropdownMenuRadioGroup
					value={filters.owner}
					onValueChange={(owner) => onFiltersChange({ ...filters, owner: owner as StoriesOwnerFilter })}
				>
					{OWNER_OPTIONS.map((option) => (
						<DropdownMenuRadioItem
							key={option.value}
							value={option.value}
							indicator='check'
							onSelect={(event) => event.preventDefault()}
						>
							{option.label}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
				{sourceOptions.length > 0 && (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuLabel>Source</DropdownMenuLabel>
						<DropdownMenuRadioGroup
							value={filters.source}
							onValueChange={(source) =>
								onFiltersChange({ ...filters, source: source as StoriesSourceFilter })
							}
						>
							{[{ value: 'any', label: 'Any source' }, ...sourceOptions].map((option) => (
								<DropdownMenuRadioItem
									key={option.value}
									value={option.value}
									indicator='check'
									onSelect={(event) => event.preventDefault()}
								>
									{option.label}
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					</>
				)}
				{activeCount > 0 && (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuItem onSelect={clearAll} className='py-1 text-sm font-normal'>
							Clear all filters
						</DropdownMenuItem>
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function StoriesActiveFilters({ filters, onFiltersChange, showArchived, onShowArchivedChange }: FiltersProps) {
	const activeCount = countActiveFilters(filters) + Number(showArchived);

	if (activeCount === 0) {
		return null;
	}

	const formatChipLabel =
		filters.format === 'any' ? null : FORMAT_OPTIONS.find((o) => o.value === filters.format)?.label;
	const ownerChipLabel = OWNER_OPTIONS.find((option) => option.value === filters.owner)?.chipLabel;
	const sourceLabel = SOURCE_OPTIONS.find((option) => option.value === filters.source)?.label;

	function clearAll() {
		onFiltersChange(DEFAULT_FILTERS);
		onShowArchivedChange(false);
	}

	return (
		<div className='flex flex-wrap items-center gap-2'>
			{showArchived && <FilterChip label='Archived' onRemove={() => onShowArchivedChange(false)} />}
			{TOGGLE_FILTERS.filter(({ key }) => filters[key]).map(({ key, label }) => (
				<FilterChip key={key} label={label} onRemove={() => onFiltersChange({ ...filters, [key]: false })} />
			))}
			{formatChipLabel && (
				<FilterChip label={formatChipLabel} onRemove={() => onFiltersChange({ ...filters, format: 'any' })} />
			)}
			{ownerChipLabel && (
				<FilterChip label={ownerChipLabel} onRemove={() => onFiltersChange({ ...filters, owner: 'anyone' })} />
			)}
			{sourceLabel && (
				<FilterChip
					label={`Source: ${sourceLabel}`}
					onRemove={() => onFiltersChange({ ...filters, source: 'any' })}
				/>
			)}
			{activeCount > 1 && (
				<button
					type='button'
					onClick={clearAll}
					className='text-xs text-muted-foreground hover:text-foreground cursor-pointer'
				>
					Clear all
				</button>
			)}
		</div>
	);
}
