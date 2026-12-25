import {
	isPendingApproverReview,
	isProblemNotification,
	isReviewPayload,
	isWaitingNotification,
} from '@nao/shared/types';
import type { ReviewNotificationPayload } from '@nao/shared/types';

import type { AutomationFeedItem, NotificationFeedItem } from '@/components/automations-feed';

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

export function isPendingApproverRequest(item: AutomationFeedItem): item is NotificationFeedItem {
	return item.kind === 'notification' && isPendingApproverReview(item.notification.payload);
}

export function isInboxProblem(item: AutomationFeedItem): item is NotificationFeedItem {
	return item.kind === 'notification' && isProblemNotification(item.notification);
}

export function isWaitingAction(item: AutomationFeedItem): item is NotificationFeedItem {
	return item.kind === 'notification' && isWaitingNotification(item.notification);
}

export function waitingActionItems(items: AutomationFeedItem[]): NotificationFeedItem[] {
	return items.filter(isWaitingAction);
}
