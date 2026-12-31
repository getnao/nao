import '../../src/env';

import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s, { type NewChatReview } from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { chatReviewStatusExpr } from '../../src/queries/chat-review.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const USER_ID = 'review-status-user';
const CHAT_ID = 'review-status-chat';

describe('chatReviewStatusExpr', () => {
	beforeAll(async () => {
		await db.insert(s.organization).values({ id: 'review-status-org', name: 'Org', slug: 'review-status-org' });
		await db.insert(s.project).values({
			id: 'review-status-project',
			orgId: 'review-status-org',
			name: 'P',
			type: 'local',
			path: '/tmp',
		});
		await db.insert(s.user).values({ id: USER_ID, name: 'Ada', email: 'review-status@example.com' });
		await db.insert(s.chat).values({ id: CHAT_ID, projectId: 'review-status-project', userId: USER_ID });
		await db.insert(s.chatMessage).values([
			{ id: 'first-answer', chatId: CHAT_ID, role: 'assistant' },
			{ id: 'second-answer', chatId: CHAT_ID, role: 'assistant' },
			{ id: 'replaced-answer', chatId: CHAT_ID, role: 'assistant', supersededAt: new Date() },
		]);
	});

	beforeEach(async () => {
		await db.delete(s.chatReview);
	});

	it.each([
		{ case: 'no review', reviews: [], expected: null },
		{
			case: 'a waiting review over an earlier verdict',
			reviews: [verdict('first-answer', 'approved', 1), pending('second-answer')],
			expected: 'pending',
		},
		{
			case: 'the latest verdict',
			reviews: [verdict('first-answer', 'needs_changes', 2), verdict('second-answer', 'approved', 1)],
			expected: 'needs_changes',
		},
		{
			case: 'a verdict, ignoring a review of a replaced answer',
			reviews: [verdict('first-answer', 'approved', 1), pending('replaced-answer')],
			expected: 'approved',
		},
	])('shows $case', async ({ reviews, expected }) => {
		if (reviews.length) {
			await db.insert(s.chatReview).values(reviews);
		}

		const [row] = await db
			.select({ status: chatReviewStatusExpr })
			.from(s.chat)
			.where(eq(s.chat.id, CHAT_ID))
			.execute();

		expect(row.status).toBe(expected);
	});
});

function pending(messageId: string): NewChatReview {
	return { chatId: CHAT_ID, messageId, requesterId: USER_ID };
}

function verdict(messageId: string, status: 'approved' | 'needs_changes', minute: number): NewChatReview {
	return { ...pending(messageId), status, reviewedAt: new Date(Date.UTC(2026, 0, 1, 0, minute)) };
}
