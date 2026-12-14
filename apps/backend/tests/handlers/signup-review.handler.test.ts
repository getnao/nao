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
const createdAt = new Date('2026-12-01T09:00:00Z');

describe('signupReviewSyncHandler', () => {
	beforeEach(async () => {
		mocks.enqueueVerifiedUserWelcomeEmail.mockReset();
		mocks.fetchSignupReviews.mockReset();
		mocks.isSignupScreeningEnabled.mockReset().mockReturnValue(true);
		await db.delete(s.user);
		await db
			.insert(s.user)
			.values([
				heldUser('approved'),
				heldUser('blocked'),
				heldUser('waiting'),
				{ ...heldUser('deactivated-by-admin'), deactivatedAt: new Date('2026-12-01T10:00:00Z') },
				{ id: 'active', name: 'active', email: 'active@acme.io', createdAt },
			]);
	});

	it('reactivates only the held accounts their review approves', async () => {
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
		expect(await isDeactivated('approved')).toBe(false);
		expect(await isDeactivated('blocked')).toBe(true);
		expect(await isDeactivated('waiting')).toBe(true);
		expect(mocks.enqueueVerifiedUserWelcomeEmail).toHaveBeenCalledExactlyOnceWith('approved');
	});

	it('never reactivates an account an admin deactivated, even once its signup is approved', async () => {
		mocks.fetchSignupReviews.mockResolvedValue([{ email: 'deactivated-by-admin@acme.io', status: 'allow' }]);

		await signupReviewSyncHandler({}, job);

		expect(await isDeactivated('deactivated-by-admin')).toBe(true);
		expect(mocks.enqueueVerifiedUserWelcomeEmail).not.toHaveBeenCalled();
	});

	it('reaches the held accounts beyond a first batch that stays on hold', async () => {
		await db.delete(s.user);
		const ids = Array.from({ length: 501 }, (_, index) => `held-${String(index).padStart(3, '0')}`);
		await db.insert(s.user).values(ids.map(heldUser));
		mocks.fetchSignupReviews.mockImplementation(async (emails: string[]) =>
			emails.map((email) => ({ email, status: email === 'held-500@acme.io' ? 'allow' : 'pending' })),
		);

		await signupReviewSyncHandler({}, job);

		expect(mocks.fetchSignupReviews.mock.calls.map(([emails]) => emails.length)).toEqual([500, 1]);
		expect(await isDeactivated('held-500')).toBe(false);
	});

	it('welcomes an approved account only once when two syncs overlap', async () => {
		mocks.fetchSignupReviews.mockResolvedValue([{ email: 'approved@acme.io', status: 'allow' }]);

		await Promise.all([signupReviewSyncHandler({}, job), signupReviewSyncHandler({}, job)]);

		expect(mocks.enqueueVerifiedUserWelcomeEmail).toHaveBeenCalledTimes(1);
	});

	it('leaves every account alone when screening is not configured', async () => {
		mocks.isSignupScreeningEnabled.mockReturnValue(false);

		await signupReviewSyncHandler({}, job);

		expect(mocks.fetchSignupReviews).not.toHaveBeenCalled();
	});
});

function heldUser(id: string) {
	return { id, name: id, email: `${id}@acme.io`, createdAt, deactivatedAt: createdAt };
}

async function isDeactivated(id: string) {
	const [user] = await db.select({ deactivatedAt: s.user.deactivatedAt }).from(s.user).where(eq(s.user.id, id));
	return Boolean(user?.deactivatedAt);
}
