import { useCallback, useEffect, useMemo, useState } from 'react';
import { isProblemNotification, NOTIFICATION_CATEGORIES, NOTIFICATION_CATEGORY_LABELS } from '@nao/shared/types';
import type {
	FeedbackNotificationPayload,
	NotificationCategory,
	SharedNotificationPayload,
	StoryRefreshNotificationPayload,
	StorySubscriptionNotificationPayload,
	StoryTransferNotificationPayload,
} from '@nao/shared/types';

import type { AutomationFeedItem } from '@/components/automations-feed';
import { FilterMenu, FilterMenuSection, toggleFilterValue } from '@/components/filter-menu';
import { Button } from '@/components/ui/button';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { getActiveProjectId } from '@/lib/active-project';
import { getRowSecurityReview } from '@/lib/inbox-actions';
import { feedEvents, isFeedItemUnread } from '@/lib/inbox-folds';

export type FeedTypeKey = 'automation' | 'my_request' | 'problem' | NotificationCategory;
export type FeedReadStatus = 'all' | 'unread';
export type FeedSort = 'newest' | 'oldest';

export type FeedFilters = {
	types: FeedTypeKey[];
	actors: string[];
	readStatus: FeedReadStatus;
	sort: FeedSort;
};

const DEFAULT_FILTERS: FeedFilters = { types: [], actors: [], readStatus: 'all', sort: 'newest' };

const AUTOMATION_TYPE_LABEL = 'Automations';

const SORT_LABELS: Record<FeedSort, string> = {
	newest: 'Newest first',
	oldest: 'Oldest first',
};

const FEED_FILTERS_KEY_PREFIX = 'nao.feed-filters:';

export function FeedFilterBar({
	filters,
	onChange,
	items,
	showAutomations,
	currentUserName,
}: {
	filters: FeedFilters;
	onChange: (filters: FeedFilters) => void;
	items: AutomationFeedItem[];
	showAutomations: boolean;
	currentUserName?: string | null;
}) {
	const typeOptions = buildTypeOptions(showAutomations);
	const typeCounts = useMemo(() => countByType(items), [items]);
	const actorCounts = useMemo(() => countByActor(items, currentUserName), [items, currentUserName]);
	const actorOptions = useMemo(
		() => sortActors([...actorCounts.keys()], currentUserName),
		[actorCounts, currentUserName],
	);
	const hasActiveFilters = filters.types.length > 0 || filters.actors.length > 0;

	return (
		<div className='flex items-center gap-1'>
			<FilterMenu
				hasActiveFilters={hasActiveFilters}
				onClear={() => onChange({ ...filters, types: [], actors: [] })}
			>
				<FilterMenuSection
					label='Type'
					options={typeOptions
						.map((option) => ({ ...option, count: typeCounts.get(option.key) ?? 0 }))
						.filter((option) => option.count > 0 || filters.types.includes(option.key))}
					selected={filters.types}
					onToggle={(type) => onChange({ ...filters, types: toggleFilterValue(filters.types, type) })}
				/>
				<FilterMenuSection
					separated
					label='People'
					options={actorOptions.map((actor) => ({
						key: actor,
						label: actor,
						count: actorCounts.get(actor) ?? 0,
					}))}
					selected={filters.actors}
					onToggle={(actor) => onChange({ ...filters, actors: toggleFilterValue(filters.actors, actor) })}
				/>
			</FilterMenu>

			<SimpleTooltip content={SORT_LABELS[filters.sort]}>
				<Button
					variant='ghost'
					className='h-8 px-2'
					aria-label={SORT_LABELS[filters.sort]}
					onClick={() => onChange({ ...filters, sort: filters.sort === 'newest' ? 'oldest' : 'newest' })}
				>
					<SortArrows sort={filters.sort} className='size-4' />
				</Button>
			</SimpleTooltip>
		</div>
	);
}

export function useFeedFilters(): [FeedFilters, (filters: FeedFilters) => void] {
	const [filters, setFilters] = useState<FeedFilters>(() => readFilters());

	useEffect(() => {
		setFilters(readFilters());
	}, []);

	const updateFilters = useCallback((next: FeedFilters) => {
		setFilters(next);
		writeFilters(next);
	}, []);

	return [filters, updateFilters];
}

/** `keptItemIds` stay under "Unread" once read, so an item does not vanish while it is open. */
export function applyFeedFilters(
	items: AutomationFeedItem[],
	filters: FeedFilters,
	currentUserName?: string | null,
	keptItemIds: ReadonlySet<string> = new Set(),
): AutomationFeedItem[] {
	const filtered = items.filter((item) => {
		if (!matchesTypeAndActorFilters(item, filters, currentUserName)) {
			return false;
		}
		if (filters.readStatus === 'unread' && !isFeedItemUnread(item) && !keptItemIds.has(item.id)) {
			return false;
		}
		return true;
	});
	return [...filtered].sort((a, b) => {
		const diff = new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime();
		return filters.sort === 'newest' ? -diff : diff;
	});
}

function matchesTypeAndActorFilters(
	item: AutomationFeedItem,
	filters: FeedFilters,
	currentUserName?: string | null,
): boolean {
	if (filters.types.length > 0 && !filters.types.includes(getFeedItemTypeKey(item))) {
		return false;
	}
	if (filters.actors.length > 0) {
		const actors = feedEvents(item).map((event) => getFeedItemActor(event, currentUserName));
		if (!actors.some((actor) => actor && filters.actors.includes(actor))) {
			return false;
		}
	}
	return true;
}

function getFeedItemTypeKey(item: AutomationFeedItem): FeedTypeKey {
	if (item.kind === 'automation') {
		return 'automation';
	}
	const review = getRowSecurityReview(item);
	if (review) {
		return review.role === 'requester' ? 'my_request' : 'request';
	}
	if (isProblemNotification(item.notification)) {
		return 'problem';
	}
	return item.notification.category;
}

export function getFeedItemActor(item: AutomationFeedItem, currentUserName?: string | null): string | null {
	if (item.kind === 'automation') {
		return currentUserName ?? null;
	}
	const { category, payload } = item.notification;
	if (category === 'feedback') {
		return (payload as FeedbackNotificationPayload | null)?.submitterName ?? null;
	}
	const review = getRowSecurityReview(item);
	if (review) {
		const actorName = review.status === 'pending' ? review.requesterName : review.decidedByName;
		return actorName || review.requesterName || null;
	}
	if (category === 'shared') {
		const sharedPayload = payload as SharedNotificationPayload | StoryTransferNotificationPayload | null;
		return sharedPayload?.kind === 'story_transfer'
			? sharedPayload.senderName
			: (sharedPayload?.sharerName ?? null);
	}
	if (category === 'subscription') {
		return (payload as StorySubscriptionNotificationPayload | null)?.ownerName ?? null;
	}
	if (category === 'story_refresh') {
		return (payload as StoryRefreshNotificationPayload | null)?.ownerName ?? null;
	}
	return null;
}

function SortArrows({ sort, className }: { sort: FeedSort; className?: string }) {
	const downActive = sort === 'newest';
	return (
		<svg
			viewBox='0 0 24 24'
			fill='none'
			stroke='currentColor'
			strokeWidth={2}
			strokeLinecap='round'
			strokeLinejoin='round'
			className={className}
			aria-hidden
		>
			<g className={downActive ? 'text-foreground' : 'text-muted-foreground'}>
				<path d='m3 16 4 4 4-4' />
				<path d='M7 20V4' />
			</g>
			<g className={downActive ? 'text-muted-foreground' : 'text-foreground'}>
				<path d='m21 8-4-4-4 4' />
				<path d='M17 4v16' />
			</g>
		</svg>
	);
}

function buildTypeOptions(showAutomations: boolean): { key: FeedTypeKey; label: string }[] {
	const leading: { key: FeedTypeKey; label: string }[] = [
		{ key: 'my_request', label: 'My requests' },
		{ key: 'request', label: 'Requests' },
		{ key: 'problem', label: 'Problems' },
	];
	const notificationOptions = NOTIFICATION_CATEGORIES.filter(
		(category) => category !== 'request' && category !== 'story_health',
	).map((category) => ({
		key: category,
		label: NOTIFICATION_CATEGORY_LABELS[category],
	}));
	const rest = showAutomations
		? [{ key: 'automation' as const, label: AUTOMATION_TYPE_LABEL }, ...notificationOptions]
		: notificationOptions;
	return [...leading, ...rest];
}

function isKnownTypeKey(key: unknown): key is FeedTypeKey {
	return buildTypeOptions(true).some((option) => option.key === key);
}

function countByType(items: AutomationFeedItem[]): Map<FeedTypeKey, number> {
	const counts = new Map<FeedTypeKey, number>();
	for (const item of items) {
		const key = getFeedItemTypeKey(item);
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return counts;
}

function countByActor(items: AutomationFeedItem[], currentUserName?: string | null): Map<string, number> {
	const counts = new Map<string, number>();
	for (const item of items) {
		const actors = new Set(feedEvents(item).map((event) => getFeedItemActor(event, currentUserName)));
		for (const actor of actors) {
			if (actor) {
				counts.set(actor, (counts.get(actor) ?? 0) + 1);
			}
		}
	}
	return counts;
}

/** Keeps the current user pinned to the top of the People list, then sorts the rest alphabetically. */
function sortActors(actors: string[], currentUserName?: string | null): string[] {
	return [...actors].sort((a, b) => {
		if (a === currentUserName) {
			return -1;
		}
		if (b === currentUserName) {
			return 1;
		}
		return a.localeCompare(b);
	});
}

function getFeedFiltersKey(): string | null {
	const projectId = getActiveProjectId();
	return projectId ? `${FEED_FILTERS_KEY_PREFIX}${projectId}` : null;
}

function readFilters(): FeedFilters {
	if (typeof window === 'undefined') {
		return DEFAULT_FILTERS;
	}
	const key = getFeedFiltersKey();
	if (!key) {
		return DEFAULT_FILTERS;
	}
	try {
		const stored = window.localStorage.getItem(key);
		if (!stored) {
			return DEFAULT_FILTERS;
		}
		const parsed = JSON.parse(stored) as Partial<FeedFilters>;
		return {
			types: Array.isArray(parsed.types) ? parsed.types.filter(isKnownTypeKey) : [],
			actors: Array.isArray(parsed.actors) ? parsed.actors : [],
			readStatus: parsed.readStatus === 'unread' ? 'unread' : 'all',
			sort: parsed.sort === 'oldest' ? 'oldest' : 'newest',
		};
	} catch {
		return DEFAULT_FILTERS;
	}
}

function writeFilters(filters: FeedFilters): void {
	if (typeof window === 'undefined') {
		return;
	}
	const key = getFeedFiltersKey();
	if (!key) {
		return;
	}
	try {
		window.localStorage.setItem(key, JSON.stringify(filters));
	} catch {
		// Ignore storage write failures (e.g. quota exceeded, private mode)
	}
}
