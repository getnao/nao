import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { automationRunItem, notificationFeedItem, rowSecurityRequestItem } from '../helpers/notification-feed-item';
import { foldFeedItems, isFeedItemUnread } from '@/lib/inbox-folds';

describe('foldFeedItems', () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: today(15) });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('folds the events of a source with the same result into the newest one of their day', () => {
		const items = [
			automationRunItem('latest-run', {}, today(14)),
			automationRunItem('failed-run', { status: 'failed' }, today(13)),
			automationRunItem('earlier-run', {}, today(12)),
			automationRunItem('other-automation', { automationId: 'automation-2' }, today(11)),
			automationRunItem('running', { status: 'running' }, today(10)),
			{
				...notificationFeedItem('positive', { category: 'feedback', linkUrl: '/stories/1' }),
				startedAt: today(9),
			},
			{
				...notificationFeedItem('chat', { category: 'feedback', linkUrl: '/settings/usage/replay/1' }),
				startedAt: today(9),
			},
			{
				...notificationFeedItem('negative', { category: 'feedback', linkUrl: '/stories/1' }),
				startedAt: today(8),
			},
			{ ...rowSecurityRequestItem('request-1'), startedAt: today(7) },
			{ ...rowSecurityRequestItem('request-2'), startedAt: today(6) },
			automationRunItem('yesterday-run', {}, new Date(2026, 11, 27, 20)),
			automationRunItem('last-week-run', {}, new Date(2026, 11, 25, 20)),
			automationRunItem('day-before-run', {}, new Date(2026, 11, 24, 20)),
		];

		expect(foldFeedItems(items).map((row) => [row.id, row.folded?.map((event) => event.id) ?? []])).toEqual([
			['latest-run', ['earlier-run']],
			['failed-run', []],
			['other-automation', []],
			['running', []],
			['positive', ['negative']],
			['chat', []],
			['request-1', []],
			['request-2', []],
			['yesterday-run', []],
			['last-week-run', []],
			['day-before-run', []],
		]);
	});

	it('keeps a folded row unread while one of its events is', () => {
		const [row] = foldFeedItems([
			automationRunItem('latest-run', { readAt: today(14) }, today(14)),
			automationRunItem('earlier-run', {}, today(12)),
		]);

		expect(isFeedItemUnread(row)).toBe(true);
	});
});

function today(hour: number): Date {
	return new Date(2026, 11, 28, hour);
}
