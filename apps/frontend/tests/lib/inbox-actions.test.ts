import { describe, expect, it } from 'vitest';

import { automationRunItem, notificationFeedItem, rowSecurityRequestItem } from '../helpers/notification-feed-item';
import { isPendingApproverRequest, waitingActionItems } from '@/lib/inbox-actions';
import { foldFeedItems } from '@/lib/inbox-folds';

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

	it('waits on an automation until a run works again, and on a folded row while one of its events waits', () => {
		const items = foldFeedItems([
			automationRunItem('broken-latest', { automationId: 'broken', status: 'failed' }),
			automationRunItem('broken-earlier', { automationId: 'broken', status: 'failed' }),
			automationRunItem('fixed-latest', { automationId: 'fixed' }),
			automationRunItem('fixed-earlier', { automationId: 'fixed', status: 'failed' }),
			automationRunItem('read-broken', { automationId: 'read', status: 'failed', readAt: new Date() }),
			notificationFeedItem('read-failure', {
				category: 'story_refresh',
				payload: { status: 'failed', storyId: 'story-1' },
				readAt: new Date(),
			}),
			notificationFeedItem('unread-failure', {
				category: 'story_refresh',
				payload: { status: 'failed', storyId: 'story-1' },
			}),
			notificationFeedItem('resolved-failure', {
				category: 'story_refresh',
				payload: { status: 'failed', storyId: 'story-2', resolvedAt: '2026-11-05T11:00:00Z' },
			}),
		]);

		expect(waitingActionItems(items).map((item) => item.id)).toEqual(['broken-latest', 'read-failure']);
	});
});
