import '../../src/env';

import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { signupReviewSyncHandler } from '../../src/handlers/signup-review.handler';
import type { SignupReview } from '../../src/services/signup-screening.service';

const mocks = vi.hoisted(() => ({
	enqueueVerifiedUserWelcomeEmail: vi.fn(),
	fetchSignupReviews: vi.fn(),
}));

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});
vi.mock('../../src/auth', () => ({ enqueueVerifiedUserWelcomeEmail: mocks.enqueueVerifiedUserWelcomeEmail }));
vi.mock('../../src/services/signup-screening.service', () => ({ fetchSignupReviews: mocks.fetchSignupReviews }));

const job = {} as Parameters<typeof signupReviewSyncHandler>[1];

describe('signupReviewSyncHandler', () => {
	beforeEach(async () => {
		mocks.enqueueVerifiedUserWelcomeEmail.mockReset();
		mocks.fetchSignupReviews.mockReset();
		await db.delete(s.user);
		await db.insert(s.user).values([
			{ id: 'approved', name: 'Approved', email: 'approved@acme.io', pendingSignupReview: true },
			{ id: 'blocked', name: 'Blocked', email: 'blocked@acme.io', pendingSignupReview: true },
			{ id: 'waiting', name: 'Waiting', email: 'waiting@acme.io', pendingSignupReview: true },
			{ id: 'active', name: 'Active', email: 'active@acme.io' },
		]);
	});

	it('releases approved accounts, deactivates blocked ones and leaves the rest on hold', async () => {
		mocks.fetchSignupReviews.mockResolvedValue([
			{ email: 'approved@acme.io', status: 'allow' },
			{ email: 'blocked@acme.io', status: 'block' },
			{ email: 'waiting@acme.io', status: 'pending' },
		] satisfies SignupReview[]);

		await signupReviewSyncHandler({}, job);

		expect(mocks.fetchSignupReviews).toHaveBeenCalledExactlyOnceWith([
			'approved@acme.io',
			'blocked@acme.io',
			'waiting@acme.io',
		]);
		expect(await readUser('approved')).toEqual({ pendingSignupReview: false, deactivated: false });
		expect(await readUser('blocked')).toEqual({ pendingSignupReview: false, deactivated: true });
		expect(await readUser('waiting')).toEqual({ pendingSignupReview: true, deactivated: false });
		expect(mocks.enqueueVerifiedUserWelcomeEmail).toHaveBeenCalledExactlyOnceWith('approved');
	});

	it('reaches the held accounts beyond a first batch that stays on hold', async () => {
		await db.delete(s.user);
		const heldEmails = Array.from({ length: 501 }, (_, index) => `held-${String(index).padStart(3, '0')}@acme.io`);
		await db
			.insert(s.user)
			.values(heldEmails.map((email) => ({ id: email, name: email, email, pendingSignupReview: true })));
		mocks.fetchSignupReviews.mockImplementation(async (emails: string[]) =>
			emails.map((email) => ({ email, status: email === 'held-500@acme.io' ? 'allow' : 'pending' })),
		);

		await signupReviewSyncHandler({}, job);

		expect(mocks.fetchSignupReviews.mock.calls.map(([emails]) => emails.length)).toEqual([500, 1]);
		expect(await readUser('held-500@acme.io')).toEqual({ pendingSignupReview: false, deactivated: false });
	});

	it('welcomes an approved account only once when two syncs overlap', async () => {
		mocks.fetchSignupReviews.mockResolvedValue([{ email: 'approved@acme.io', status: 'allow' }]);

		await Promise.all([signupReviewSyncHandler({}, job), signupReviewSyncHandler({}, job)]);

		expect(mocks.enqueueVerifiedUserWelcomeEmail).toHaveBeenCalledTimes(1);
	});
});

async function readUser(id: string) {
	const [user] = await db
		.select({ pendingSignupReview: s.user.pendingSignupReview, deactivatedAt: s.user.deactivatedAt })
		.from(s.user)
		.where(eq(s.user.id, id));
	return { pendingSignupReview: user?.pendingSignupReview, deactivated: Boolean(user?.deactivatedAt) };
}
