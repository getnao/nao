import type { AutomationFeedItem } from '@/components/automations-feed';

/**
 * Events from the same source with the same result fold into the newest one of their day section, so an hourly
 * automation or a stream of feedback on a story is one row that opens where all its events do. `items` are sorted
 * newest first.
 */
export function foldFeedItems(items: AutomationFeedItem[]): AutomationFeedItem[] {
	const today = new Date();
	const rows: AutomationFeedItem[] = [];
	const rowIndexByKey = new Map<string, number>();
	for (const item of items) {
		const sourceKey = getFoldKey(item);
		const key = sourceKey && `${getDayLabel(new Date(item.startedAt), today)}:${sourceKey}`;
		const index = key ? rowIndexByKey.get(key) : undefined;
		if (index === undefined) {
			if (key) {
				rowIndexByKey.set(key, rows.length);
			}
			rows.push(item);
			continue;
		}
		const lead = rows[index];
		rows[index] = { ...lead, folded: [...(lead.folded ?? []), item] };
	}
	return rows;
}

/** The events a row stands for: itself, then the earlier ones folded into it. */
export function feedEvents(item: AutomationFeedItem): AutomationFeedItem[] {
	return [item, ...(item.folded ?? [])];
}

export function unreadFeedEvents(item: AutomationFeedItem): AutomationFeedItem[] {
	return feedEvents(item).filter((event) =>
		event.kind === 'automation' ? !event.run.readAt : !event.notification.readAt,
	);
}

export function isFeedItemUnread(item: AutomationFeedItem): boolean {
	return unreadFeedEvents(item).length > 0;
}

export function getDayLabel(date: Date, today: Date): string {
	const daysAgo = Math.round((startOfDay(today) - startOfDay(date)) / 86_400_000);
	if (daysAgo <= 0) {
		return 'Today';
	}
	if (daysAgo === 1) {
		return 'Yesterday';
	}
	if (daysAgo < 7) {
		return 'Last 7 days';
	}
	const isSameYear = date.getFullYear() === today.getFullYear();
	return date.toLocaleDateString(undefined, { month: 'long', year: isSameYear ? undefined : 'numeric' });
}

/** Running and cancelled runs, requests and one-off updates never fold. */
function getFoldKey(item: AutomationFeedItem): string | null {
	if (item.kind === 'automation') {
		const { run } = item;
		if (run.status !== 'completed' && run.status !== 'failed') {
			return null;
		}
		const hasErrors = run.integrationResults.some((result) => !result.ok);
		return `run:${run.automationId}:${run.status}:${hasErrors}`;
	}
	const { category, payload } = item.notification;
	if (category === 'feedback') {
		return `${category}:${item.notification.linkUrl}`;
	}
	if (category !== 'story_refresh' && category !== 'story_health') {
		return null;
	}
	return [category, payload?.storyId, payload?.status ?? payload?.reason].map(String).join(':');
}

function startOfDay(date: Date): number {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}
