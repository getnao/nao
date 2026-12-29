import {
	isPendingApproverReview,
	isProblemNotification,
	isRowSecurityReviewPayload,
	isWaitingNotification,
} from '@nao/shared/types';
import type { RowSecurityReviewNotificationPayload } from '@nao/shared/types';

import type { AutomationFeedItem, NotificationFeedItem } from '@/components/automations-feed';

export function getRowSecurityReview(item: AutomationFeedItem): RowSecurityReviewNotificationPayload | null {
	if (item.kind !== 'notification') {
		return null;
	}
	return getRowSecurityReviewFromNotification(item.notification);
}

export function getRowSecurityReviewFromNotification(
	notification: NotificationFeedItem['notification'],
): RowSecurityReviewNotificationPayload | null {
	return isRowSecurityReviewPayload(notification.payload) ? notification.payload : null;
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
