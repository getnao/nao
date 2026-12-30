import '../../src/env';

import { inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import s, { NewNotification } from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	deletePendingNotifications,
	findStoryProblem,
	listNotifications,
	listOpenStoryProblems,
} from '../../src/queries/notification.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const USER_ID = 'inbox-user';
const PROJECT_ID = 'inbox-project';
const OLDER_NOTIFICATIONS: Array<Pick<NewNotification, 'id' | 'category' | 'payload' | 'readAt'>> = [
	{ id: 'pending-review', category: 'request', payload: review('approver', 'pending') },
	{ id: 'read-pending-review', category: 'request', payload: review('approver', 'pending'), readAt: new Date() },
	{ id: 'decided-review', category: 'request', payload: review('approver', 'approved') },
	{ id: 'own-pending-request', category: 'request', payload: review('requester', 'pending') },
	{
		id: 'deleted-story-review',
		category: 'request',
		payload: { ...review('approver', 'pending'), storyId: 'deleted-story' },
	},
	{ id: 'unread-problem', category: 'story_health' },
	{ id: 'read-problem', category: 'story_health', readAt: new Date() },
	{ id: 'failed-refresh', category: 'story_refresh', payload: { status: 'failed', storyId: 'story-1' } },
	{
		id: 'deleted-story-failed-refresh',
		category: 'story_refresh',
		payload: { status: 'failed', storyId: 'deleted-story' },
	},
	{
		id: 'resolved-failed-refresh',
		category: 'story_refresh',
		payload: { status: 'failed', storyId: 'story-1', resolvedAt: '2026-01-01T00:00:00.000Z' },
	},
	{ id: 'refreshed', category: 'story_refresh', payload: { status: 'refreshed' } },
	{ id: 'shared', category: 'shared' },
	{ id: 'pending-chat-review', category: 'request', payload: chatReview('answer') },
	{ id: 'replaced-answer-review', category: 'request', payload: chatReview('replaced-answer') },
	{ id: 'deleted-chat-review', category: 'request', payload: chatReview('deleted-chat-answer') },
];

describe('listNotifications', () => {
	beforeAll(async () => {
		await db.insert(s.organization).values({ id: 'inbox-org', name: 'Inbox Org', slug: 'inbox-org' });
		await db
			.insert(s.project)
			.values({ id: PROJECT_ID, orgId: 'inbox-org', name: 'Inbox Project', type: 'local', path: '/tmp' });
		await db.insert(s.user).values({ id: USER_ID, name: 'Admin', email: 'inbox@example.com' });
		await db
			.insert(s.story)
			.values({ id: 'story-1', projectId: PROJECT_ID, userId: USER_ID, slug: 'sales', title: 'Sales' });
		await db.insert(s.chat).values([
			{ id: 'chat-1', projectId: PROJECT_ID, userId: USER_ID },
			{ id: 'deleted-chat', projectId: PROJECT_ID, userId: USER_ID, deletedAt: new Date() },
		]);
		await db.insert(s.chatMessage).values([
			{ id: 'answer', chatId: 'chat-1', role: 'assistant' },
			{ id: 'replaced-answer', chatId: 'chat-1', role: 'assistant', supersededAt: new Date() },
			{ id: 'deleted-chat-answer', chatId: 'deleted-chat', role: 'assistant' },
		]);
		await db
			.insert(s.notification)
			.values([
				...OLDER_NOTIFICATIONS.map((notification, index) => notificationAt(index, notification)),
				notificationAt(100, { id: 'newest', category: 'shared' }),
				notificationAt(101, { id: 'newer', category: 'shared' }),
			]);
	});

	it('returns the newest notifications, then older ones still waiting for the user, except items whose story or answer is gone', async () => {
		const notifications = await listNotifications(USER_ID, PROJECT_ID, 2);

		expect(notifications.map((notification) => notification.id)).toEqual([
			'newer',
			'newest',
			'pending-chat-review',
			'failed-refresh',
			'unread-problem',
			'read-pending-review',
			'pending-review',
		]);
	});

	it("finds the user's latest problem with a story, and every open one to resolve", async () => {
		expect((await findStoryProblem(USER_ID, 'story-1', 'refresh'))?.id).toBe('resolved-failed-refresh');
		expect(await findStoryProblem(USER_ID, 'story-1', 'delivery')).toBeNull();
		expect((await listOpenStoryProblems('story-1', 'refresh')).map((notification) => notification.id)).toEqual([
			'failed-refresh',
		]);
	});

	it('keeps an item a decision turned into its verdict after it was listed for withdrawal', async () => {
		const ids = ['withdrawn-review', 'just-decided-review'];
		await db
			.insert(s.notification)
			.values([
				notificationAt(200, { id: ids[0], category: 'request', payload: review('approver', 'pending') }),
				notificationAt(201, { id: ids[1], category: 'request', payload: review('approver', 'approved') }),
			]);

		await deletePendingNotifications(ids);

		const remaining = await db
			.select({ id: s.notification.id })
			.from(s.notification)
			.where(inArray(s.notification.id, ids));
		expect(remaining.map((notification) => notification.id)).toEqual(['just-decided-review']);
	});
});

function notificationAt(
	minute: number,
	notification: Pick<NewNotification, 'id' | 'category'> & Partial<NewNotification>,
) {
	return {
		userId: USER_ID,
		projectId: PROJECT_ID,
		title: notification.id ?? '',
		createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
		...notification,
	};
}

function review(role: 'approver' | 'requester', status: 'pending' | 'approved') {
	return { kind: 'row_security_review', storyId: 'story-1', role, status };
}

function chatReview(messageId: string) {
	return { kind: 'chat_review', messageId, role: 'approver', status: 'pending' };
}
