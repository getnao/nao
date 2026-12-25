import { describe, expect, it } from 'vitest';

import { notificationFeedItem, rowSecurityRequestItem } from '../helpers/notification-feed-item';
import { isPendingApproverRequest, waitingActionItems } from '@/lib/inbox-actions';

describe('waitingActionItems', () => {
	it('keeps pending requests for the approver, and unread problems, and drops everything else', () => {
		const items = [
			rowSecurityRequestItem('pending-admin', { role: 'approver', status: 'pending' }),
			rowSecurityRequestItem(
				'pending-admin-read',
				{ role: 'approver', status: 'pending' },
				{ readAt: new Date() },
			),
			rowSecurityRequestItem('pending-mine', { role: 'requester', status: 'pending' }),
			rowSecurityRequestItem('approved', { role: 'approver', status: 'approved' }),
			notificationFeedItem('pending-chat-review', {
				category: 'request',
				payload: { kind: 'chat_review', role: 'approver', status: 'pending' },
			}),
			notificationFeedItem('problem', { category: 'story_health' }),
			notificationFeedItem('read-problem', { category: 'story_health', readAt: new Date() }),
			notificationFeedItem('failed-refresh', { category: 'story_refresh', payload: { status: 'failed' } }),
			notificationFeedItem('refreshed', { category: 'story_refresh', payload: { status: 'refreshed' } }),
			notificationFeedItem('shared', { category: 'shared' }),
		];

		expect(waitingActionItems(items).map((item) => item.id)).toEqual([
			'pending-admin',
			'pending-admin-read',
			'pending-chat-review',
			'problem',
			'failed-refresh',
		]);
		expect(items.filter(isPendingApproverRequest).map((item) => item.id)).toEqual([
			'pending-admin',
			'pending-admin-read',
			'pending-chat-review',
		]);
	});
});
