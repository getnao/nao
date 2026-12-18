import { isProblemNotification, isRowSecurityReviewPayload } from '@nao/shared/types';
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
	const review = getRowSecurityReview(item);
	return Boolean(review && review.role === 'approver' && review.status === 'pending');
}

export function isInboxProblem(item: AutomationFeedItem): item is NotificationFeedItem {
	return item.kind === 'notification' && isProblemNotification(item.notification);
}

export function isWaitingAction(item: AutomationFeedItem): item is NotificationFeedItem {
	return (isInboxProblem(item) && !item.notification.readAt) || isPendingApproverRequest(item);
}

export function waitingActionItems(items: AutomationFeedItem[]): NotificationFeedItem[] {
	return items.filter(isWaitingAction);
}
