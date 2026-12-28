import type { RowSecurityReviewNotificationPayload } from '@nao/shared/types';

import type { NotificationFeedItem } from '@/components/automations-feed';

export function notificationFeedItem(
	id: string,
	notification: Partial<NotificationFeedItem['notification']> = {},
): NotificationFeedItem {
	return {
		kind: 'notification',
		id,
		startedAt: '2026-11-05T10:00:00Z',
		notification: {
			id,
			category: 'request',
			title: id,
			body: null,
			linkUrl: null,
			payload: null,
			readAt: null,
			...notification,
		},
	};
}

export function rowSecurityRequestItem(
	id: string,
	review: Partial<RowSecurityReviewNotificationPayload> = {},
	notification: Partial<NotificationFeedItem['notification']> = {},
): NotificationFeedItem {
	const payload: RowSecurityReviewNotificationPayload = {
		kind: 'row_security_review',
		storyId: 'story-1',
		storyTitle: 'Pricing',
		requesterId: 'marc',
		requesterName: 'Marc',
		ownerName: 'Marc',
		audienceLabel: null,
		status: 'pending',
		role: 'approver',
		...review,
	};
	return notificationFeedItem(id, { ...notification, payload });
}
