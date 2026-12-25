import '../../src/env';

import type { UserRole } from '@nao/shared/types';
import { and, eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	cancelChatReviewRequest,
	decideChatReviewRequest,
	listChatReviewsForUser,
	requestChatReview,
} from '../../src/services/chat-review.service';
import {
	notifyChatReviewDecided,
	notifyChatReviewRequested,
	withdrawChatReview,
} from '../../src/services/notification.service';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});
vi.mock('../../src/services/notification.service', () => ({
	notifyChatReviewRequested: vi.fn(async () => undefined),
	notifyChatReviewDecided: vi.fn(async () => undefined),
	withdrawChatReview: vi.fn(async () => undefined),
}));

const PROJECT_ID = 'review-project';
const OWNER = { id: 'owner', name: 'Owner' };
const MEMBER = { id: 'member', name: 'Member' };
const ADMIN = { id: 'admin', name: 'Admin' };
const CONTEXT_ADMIN = { id: 'context-admin', name: 'Context Admin' };
const VIEWER = { id: 'viewer', name: 'Viewer' };
const CHAT_ID = 'owner-chat';
const ADMIN_CHAT_ID = 'admin-chat';
const VIEWER_CHAT_ID = 'viewer-chat';

describe('chat review service', () => {
	beforeAll(async () => {
		await db.insert(s.organization).values({ id: 'review-org', name: 'Review Org', slug: 'review-org' });
		await db
			.insert(s.project)
			.values({ id: PROJECT_ID, orgId: 'review-org', name: 'Review', type: 'local', path: '/tmp' });
		await db.insert(s.user).values(
			[OWNER, MEMBER, ADMIN, CONTEXT_ADMIN, VIEWER].map((user) => ({
				...user,
				email: `${user.id}@example.com`,
			})),
		);
		await db.insert(s.projectMember).values([
			{ projectId: PROJECT_ID, userId: OWNER.id, role: 'user' },
			{ projectId: PROJECT_ID, userId: MEMBER.id, role: 'user' },
			{ projectId: PROJECT_ID, userId: ADMIN.id, role: 'admin' },
			{ projectId: PROJECT_ID, userId: CONTEXT_ADMIN.id, role: 'context_admin' },
			{ projectId: PROJECT_ID, userId: VIEWER.id, role: 'viewer' },
		]);
		await db.insert(s.chat).values([
			{ id: CHAT_ID, projectId: PROJECT_ID, userId: OWNER.id, title: 'Revenue' },
			{ id: ADMIN_CHAT_ID, projectId: PROJECT_ID, userId: ADMIN.id, title: 'Churn' },
			{ id: VIEWER_CHAT_ID, projectId: PROJECT_ID, userId: VIEWER.id, title: 'Leads' },
		]);
		await db.insert(s.chatMessage).values([
			{ id: 'question', chatId: CHAT_ID, role: 'user' },
			{ id: 'answer', chatId: CHAT_ID, role: 'assistant' },
			{ id: 'replaced-answer', chatId: CHAT_ID, role: 'assistant', supersededAt: new Date() },
			{ id: 'admin-answer', chatId: ADMIN_CHAT_ID, role: 'assistant' },
			{ id: 'viewer-answer', chatId: VIEWER_CHAT_ID, role: 'assistant' },
		]);
	});

	beforeEach(async () => {
		await db.delete(s.chatReview);
		vi.clearAllMocks();
	});

	it('lets the owner ask once per answer while the review is pending', async () => {
		const review = await requestChatReview({ requester: OWNER, chatId: CHAT_ID, messageId: 'answer', note: 'Q3?' });

		expect(review).toMatchObject({ status: 'pending', requesterId: OWNER.id, requestNote: 'Q3?' });
		await expect(
			requestChatReview({ requester: OWNER, chatId: CHAT_ID, messageId: 'answer', note: null }),
		).rejects.toMatchObject({ code: 'CONFLICT' });
		expect(notifyChatReviewRequested).toHaveBeenCalledTimes(1);
	});

	it.each([
		{ case: 'someone else asks about the chat', requester: MEMBER, messageId: 'answer', code: 'NOT_FOUND' },
		{ case: 'the message is a question', requester: OWNER, messageId: 'question', code: 'BAD_REQUEST' },
		{ case: 'the answer does not exist', requester: OWNER, messageId: 'missing', code: 'NOT_FOUND' },
		{ case: 'an edit replaced the answer', requester: OWNER, messageId: 'replaced-answer', code: 'NOT_FOUND' },
		{
			case: 'the owner is a viewer',
			requester: VIEWER,
			chatId: VIEWER_CHAT_ID,
			messageId: 'viewer-answer',
			code: 'FORBIDDEN',
		},
	])('refuses the request when $case', async ({ requester, chatId = CHAT_ID, messageId, code }) => {
		await expect(requestChatReview({ requester, chatId, messageId, note: null })).rejects.toMatchObject({ code });
	});

	it('refuses the request when nobody else in the data team can review it', async () => {
		await setProjectRole(CONTEXT_ADMIN.id, 'user');
		onTestFinished(() => setProjectRole(CONTEXT_ADMIN.id, 'context_admin'));

		await expect(
			requestChatReview({ requester: ADMIN, chatId: ADMIN_CHAT_ID, messageId: 'admin-answer', note: null }),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		expect(notifyChatReviewRequested).not.toHaveBeenCalled();
	});

	it('refuses a verdict once an edit replaced the answer', async () => {
		const review = await requestChatReview({ requester: OWNER, chatId: CHAT_ID, messageId: 'answer', note: null });
		await setAnswerSupersededAt(new Date());
		onTestFinished(() => setAnswerSupersededAt(null));

		await expect(
			decideChatReviewRequest({ reviewer: ADMIN, reviewId: review.id, verdict: 'approved', comment: null }),
		).rejects.toMatchObject({ code: 'NOT_FOUND' });
	});

	it('records the first verdict of the data team and refuses a second one', async () => {
		const review = await requestChatReview({ requester: OWNER, chatId: CHAT_ID, messageId: 'answer', note: null });

		const decided = await decideChatReviewRequest({
			reviewer: CONTEXT_ADMIN,
			reviewId: review.id,
			verdict: 'needs_changes',
			comment: 'Use net revenue',
		});

		expect(decided).toMatchObject({
			status: 'needs_changes',
			reviewerId: CONTEXT_ADMIN.id,
			comment: 'Use net revenue',
		});
		await expect(
			decideChatReviewRequest({ reviewer: ADMIN, reviewId: review.id, verdict: 'approved', comment: null }),
		).rejects.toMatchObject({ code: 'CONFLICT' });
		expect(notifyChatReviewDecided).toHaveBeenCalledTimes(1);
		expect([...vi.mocked(notifyChatReviewDecided).mock.calls[0][0].reviewerIds].sort()).toEqual(
			[ADMIN.id, CONTEXT_ADMIN.id].sort(),
		);
	});

	it.each([
		{
			case: 'a member outside the data team',
			chatId: CHAT_ID,
			messageId: 'answer',
			reviewer: MEMBER,
			code: 'NOT_FOUND',
		},
		{ case: 'the requester', chatId: CHAT_ID, messageId: 'answer', reviewer: OWNER, code: 'NOT_FOUND' },
		{
			case: 'an admin on their own answer',
			chatId: ADMIN_CHAT_ID,
			messageId: 'admin-answer',
			reviewer: ADMIN,
			code: 'FORBIDDEN',
		},
	])('refuses a verdict from $case', async ({ chatId, messageId, reviewer, code }) => {
		const requester = chatId === ADMIN_CHAT_ID ? ADMIN : OWNER;
		const review = await requestChatReview({ requester, chatId, messageId, note: null });

		await expect(
			decideChatReviewRequest({ reviewer, reviewId: review.id, verdict: 'approved', comment: null }),
		).rejects.toMatchObject({ code });
	});

	it('lets the requester cancel a pending review and ask again', async () => {
		const review = await requestChatReview({ requester: OWNER, chatId: CHAT_ID, messageId: 'answer', note: null });

		await cancelChatReviewRequest({ requester: OWNER, reviewId: review.id });

		expect(withdrawChatReview).toHaveBeenCalledWith(PROJECT_ID, review.id);
		await expect(listChatReviewsForUser(CHAT_ID, OWNER.id)).resolves.toEqual([]);
		await expect(
			requestChatReview({ requester: OWNER, chatId: CHAT_ID, messageId: 'answer', note: null }),
		).resolves.toMatchObject({ status: 'pending' });
	});

	it('lets a requester who became a viewer still cancel their pending review', async () => {
		const review = await requestChatReview({ requester: OWNER, chatId: CHAT_ID, messageId: 'answer', note: null });
		await setProjectRole(OWNER.id, 'viewer');
		onTestFinished(() => setProjectRole(OWNER.id, 'user'));

		await cancelChatReviewRequest({ requester: OWNER, reviewId: review.id });

		await expect(listChatReviewsForUser(CHAT_ID, OWNER.id)).resolves.toEqual([]);
	});

	it.each([
		{ case: 'someone else than the requester', canceller: ADMIN, isDecided: false, code: 'NOT_FOUND' },
		{ case: 'the requester once the data team decided', canceller: OWNER, isDecided: true, code: 'CONFLICT' },
	])('refuses a cancel from $case', async ({ canceller, isDecided, code }) => {
		const review = await requestChatReview({ requester: OWNER, chatId: CHAT_ID, messageId: 'answer', note: null });
		if (isDecided) {
			await decideChatReviewRequest({ reviewer: ADMIN, reviewId: review.id, verdict: 'approved', comment: null });
		}

		await expect(cancelChatReviewRequest({ requester: canceller, reviewId: review.id })).rejects.toMatchObject({
			code,
		});
		expect(withdrawChatReview).not.toHaveBeenCalled();
		await expect(listChatReviewsForUser(CHAT_ID, OWNER.id)).resolves.toHaveLength(1);
	});

	it.each([
		{ reader: OWNER, canRead: true },
		{ reader: CONTEXT_ADMIN, canRead: true },
		{ reader: MEMBER, canRead: false },
	])('shows the reviews of a chat to $reader.name: $canRead', async ({ reader, canRead }) => {
		await requestChatReview({ requester: OWNER, chatId: CHAT_ID, messageId: 'answer', note: null });

		const reviews = listChatReviewsForUser(CHAT_ID, reader.id);

		if (canRead) {
			await expect(reviews).resolves.toEqual([expect.objectContaining({ requesterName: OWNER.name })]);
		} else {
			await expect(reviews).rejects.toMatchObject({ code: 'NOT_FOUND' });
		}
	});
});

function setProjectRole(userId: string, role: UserRole) {
	return db
		.update(s.projectMember)
		.set({ role })
		.where(and(eq(s.projectMember.projectId, PROJECT_ID), eq(s.projectMember.userId, userId)))
		.execute();
}

function setAnswerSupersededAt(supersededAt: Date | null) {
	return db.update(s.chatMessage).set({ supersededAt }).where(eq(s.chatMessage.id, 'answer')).execute();
}
