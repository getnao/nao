import {
	isPendingApproverReview,
	isProblemNotification,
	isReviewPayload,
	isWaitingNotification,
} from '@nao/shared/types';
import type { ReviewNotificationPayload } from '@nao/shared/types';

import type { AutomationFeedItem, NotificationFeedItem } from '@/components/automations-feed';
import { feedEvents, isFeedItemUnread } from '@/lib/inbox-folds';

/** Where someone stands in the inbox: the item open in the list and the one under review. */
export type InboxSearch = { item?: string; review?: string };

export function getReview(item: AutomationFeedItem): ReviewNotificationPayload | null {
	if (item.kind !== 'notification') {
		return null;
	}
	return getReviewFromNotification(item.notification);
}

export function getReviewFromNotification(
	notification: NotificationFeedItem['notification'],
): ReviewNotificationPayload | null {
	return isReviewPayload(notification.payload) ? notification.payload : null;
}

export function getItemStoryId(item: AutomationFeedItem): string | null {
	const storyId = item.kind === 'notification' ? item.notification.payload?.storyId : null;
	return typeof storyId === 'string' ? storyId : null;
}

export function isPendingApproverRequest(item: AutomationFeedItem): item is NotificationFeedItem {
	return item.kind === 'notification' && isPendingApproverReview(item.notification.payload);
}

export function isInboxProblem(item: AutomationFeedItem): item is NotificationFeedItem {
	return item.kind === 'notification' && isProblemNotification(item.notification);
}

export function isWaitingAction(item: AutomationFeedItem): item is NotificationFeedItem {
	return item.kind === 'notification' && isWaitingNotification(item.notification);
}

/**
 * A row waits when one of its events does. An automation waits once its latest run failed, until a run works again,
 * which is why `items` are sorted newest first.
 */
export function waitingActionItems(items: AutomationFeedItem[]): AutomationFeedItem[] {
	const seenAutomationIds = new Set<string>();
	return items.filter((item) => {
		if (item.kind === 'notification') {
			return feedEvents(item).some(isWaitingAction);
		}
		const isLatestRun = !seenAutomationIds.has(item.run.automationId);
		seenAutomationIds.add(item.run.automationId);
		return isLatestRun && item.run.status === 'failed' && isFeedItemUnread(item);
	});
}
