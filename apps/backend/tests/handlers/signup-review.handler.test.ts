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
	isSignupScreeningEnabled: vi.fn(),
}));

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});
vi.mock('../../src/auth', () => ({ enqueueVerifiedUserWelcomeEmail: mocks.enqueueVerifiedUserWelcomeEmail }));
vi.mock('../../src/services/signup-screening.service', () => ({
	fetchSignupReviews: mocks.fetchSignupReviews,
	isSignupScreeningEnabled: mocks.isSignupScreeningEnabled,
}));

const job = {} as Parameters<typeof signupReviewSyncHandler>[1];
const heldAt = new Date('2026-12-01T09:00:00Z');
const approvedAt = '2026-12-01T10:00:00.000Z';

describe('signupReviewSyncHandler', () => {
	beforeEach(async () => {
		mocks.enqueueVerifiedUserWelcomeEmail.mockReset();
		mocks.fetchSignupReviews.mockReset();
		mocks.isSignupScreeningEnabled.mockReset().mockReturnValue(true);
		await db.delete(s.user);
		await db.insert(s.user).values([
			{ id: 'approved', name: 'Approved', email: 'approved@acme.io', deactivatedAt: heldAt },
			{ id: 'blocked', name: 'Blocked', email: 'blocked@acme.io', deactivatedAt: heldAt },
			{ id: 'waiting', name: 'Waiting', email: 'waiting@acme.io', deactivatedAt: heldAt },
			{
				id: 'deactivated-later',
				name: 'Deactivated later',
				email: 'later@acme.io',
				deactivatedAt: new Date('2026-12-01T11:00:00Z'),
			},
			{ id: 'active', name: 'Active', email: 'active@acme.io' },
		]);
	});

	it('reactivates only the accounts approved after they were deactivated', async () => {
		mocks.fetchSignupReviews.mockResolvedValue([
			{ email: 'approved@acme.io', status: 'allow', reviewedAt: approvedAt },
			{ email: 'blocked@acme.io', status: 'block', reviewedAt: approvedAt },
			{ email: 'waiting@acme.io', status: 'pending', reviewedAt: null },
			{ email: 'later@acme.io', status: 'allow', reviewedAt: approvedAt },
		] satisfies SignupReview[]);

		await signupReviewSyncHandler({}, job);

		expect(mocks.fetchSignupReviews).toHaveBeenCalledExactlyOnceWith([
			'approved@acme.io',
			'blocked@acme.io',
			'later@acme.io',
			'waiting@acme.io',
		]);
		expect(await isDeactivated('approved')).toBe(false);
		expect(await isDeactivated('blocked')).toBe(true);
		expect(await isDeactivated('waiting')).toBe(true);
		expect(await isDeactivated('deactivated-later')).toBe(true);
		expect(mocks.enqueueVerifiedUserWelcomeEmail).toHaveBeenCalledExactlyOnceWith('approved');
	});

	it('reaches the deactivated accounts beyond a first batch', async () => {
		await db.delete(s.user);
		const emails = Array.from({ length: 501 }, (_, index) => `held-${String(index).padStart(3, '0')}@acme.io`);
		await db
			.insert(s.user)
			.values(emails.map((email) => ({ id: email, name: email, email, deactivatedAt: heldAt })));
		mocks.fetchSignupReviews.mockImplementation(async (batch: string[]) =>
			batch.map((email) =>
				email === 'held-500@acme.io'
					? { email, status: 'allow', reviewedAt: approvedAt }
					: { email, status: 'pending', reviewedAt: null },
			),
		);

		await signupReviewSyncHandler({}, job);

		expect(mocks.fetchSignupReviews.mock.calls.map(([batch]) => batch.length)).toEqual([500, 1]);
		expect(await isDeactivated('held-500@acme.io')).toBe(false);
	});

	it('welcomes an approved account only once when two syncs overlap', async () => {
		mocks.fetchSignupReviews.mockResolvedValue([
			{ email: 'approved@acme.io', status: 'allow', reviewedAt: approvedAt },
		]);

		await Promise.all([signupReviewSyncHandler({}, job), signupReviewSyncHandler({}, job)]);

		expect(mocks.enqueueVerifiedUserWelcomeEmail).toHaveBeenCalledTimes(1);
	});

	it('leaves every account alone when screening is not configured', async () => {
		mocks.isSignupScreeningEnabled.mockReturnValue(false);

		await signupReviewSyncHandler({}, job);

		expect(mocks.fetchSignupReviews).not.toHaveBeenCalled();
	});
});

async function isDeactivated(id: string) {
	const [user] = await db.select({ deactivatedAt: s.user.deactivatedAt }).from(s.user).where(eq(s.user.id, id));
	return Boolean(user?.deactivatedAt);
}
