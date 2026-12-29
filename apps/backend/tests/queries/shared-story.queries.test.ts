import '../../src/env';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	createSharedStory,
	deleteSharedStoryGuestChallenge,
	getSharedStoryGuest,
	incrementSharedStoryGuestChallengeAttempts,
	listKnownGuestEmailsForUser,
	listSharedStoryGuests,
	replaceSharedStoryGuestChallenge,
	replaceSharedStoryGuests,
} from '../../src/queries/shared-story.queries';
import { failInsertsInto } from '../helpers/in-memory-db';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const PROJECT_ID = 'guest-project';
const STORY_ID = 'guest-story';
const OTHER_STORY_ID = 'guest-other-story';
const OWNER_ID = 'guest-owner';
const OTHER_USER_ID = 'guest-other-user';

describe('shared story guests', () => {
	let shareId = '';

	beforeAll(async () => {
		await db.insert(s.user).values([
			{ id: OWNER_ID, name: 'Owner', email: 'owner@example.com' },
			{ id: OTHER_USER_ID, name: 'Other', email: 'other@example.com' },
		]);
		await db.insert(s.project).values({ id: PROJECT_ID, name: 'Guests', type: 'local', path: '/tmp/guests' });
		await db.insert(s.projectMember).values({ projectId: PROJECT_ID, userId: OWNER_ID, role: 'user' });
		await db
			.insert(s.story)
			.values({ id: STORY_ID, projectId: PROJECT_ID, userId: OWNER_ID, slug: 'board', title: 'Board' });
		await db
			.insert(s.storyVersion)
			.values({ storyId: STORY_ID, version: 1, code: '# Board', action: 'create', source: 'user' });
		await db
			.insert(s.story)
			.values({ id: OTHER_STORY_ID, projectId: PROJECT_ID, userId: OWNER_ID, slug: 'other', title: 'Other' });
		await db
			.insert(s.storyVersion)
			.values({ storyId: OTHER_STORY_ID, version: 1, code: '# Other', action: 'create', source: 'user' });
	});

	beforeEach(async () => {
		await db.delete(s.sharedStory);
		const share = await createSharedStory({
			storyId: STORY_ID,
			projectId: PROJECT_ID,
			userId: OWNER_ID,
			visibility: 'specific',
		});
		shareId = share.id;
	});

	afterAll(() => {
		db.$client.close();
	});

	it('stores one guest per email and keeps the same id when the email stays invited', async () => {
		const [first] = await replaceSharedStoryGuests(shareId, ['Ada@Example.com'], OWNER_ID);
		const added = await replaceSharedStoryGuests(shareId, ['ada@example.com', 'bob@example.com'], OWNER_ID);

		expect(added).toEqual([expect.objectContaining({ email: 'bob@example.com' })]);
		expect(await listSharedStoryGuests(shareId)).toEqual([
			{ id: first.id, email: 'ada@example.com' },
			expect.objectContaining({ email: 'bob@example.com' }),
		]);
	});

	it('keeps a guest listed after they are removed, but their link stops working', async () => {
		const [guest] = await replaceSharedStoryGuests(shareId, ['ada@example.com'], OWNER_ID);
		await replaceSharedStoryGuests(shareId, []);

		expect(await getSharedStoryGuest(guest.id)).toBeNull();
		expect(await listSharedStoryGuests(shareId)).toEqual([]);
		expect(await listKnownGuestEmailsForUser(PROJECT_ID, OWNER_ID)).toEqual(['ada@example.com']);
	});

	it('stops a guest link while its story is archived, and opens it again once restored', async () => {
		const [guest] = await replaceSharedStoryGuests(shareId, ['ada@example.com'], OWNER_ID);
		await setStoryArchivedAt(new Date());
		onTestFinished(() => setStoryArchivedAt(null));

		expect(await getSharedStoryGuest(guest.id)).toBeNull();

		await setStoryArchivedAt(null);
		expect(await getSharedStoryGuest(guest.id)).toMatchObject({ email: 'ada@example.com' });
	});

	it('suggests a guest to whoever invited them last', async () => {
		await replaceSharedStoryGuests(shareId, ['ada@example.com'], OTHER_USER_ID);
		await replaceSharedStoryGuests(shareId, []);
		await replaceSharedStoryGuests(shareId, ['ada@example.com'], OWNER_ID);

		expect(await listKnownGuestEmailsForUser(PROJECT_ID, OWNER_ID)).toEqual(['ada@example.com']);
		expect(await listKnownGuestEmailsForUser(PROJECT_ID, OTHER_USER_ID)).toEqual([]);
	});

	it('suggests a guest I invited when I share another story', async () => {
		await replaceSharedStoryGuests(shareId, ['ada@example.com'], OWNER_ID);

		expect(await listKnownGuestEmailsForUser(PROJECT_ID, OWNER_ID)).toEqual(['ada@example.com']);
	});

	it('does not suggest a guest invited by someone else', async () => {
		await replaceSharedStoryGuests(shareId, ['ada@example.com'], OWNER_ID);

		expect(await listKnownGuestEmailsForUser(PROJECT_ID, OTHER_USER_ID)).toEqual([]);
	});

	it('gives a new guest id when the email is invited again, so an old cookie stops working', async () => {
		const [guest] = await replaceSharedStoryGuests(shareId, ['ada@example.com'], OWNER_ID);
		await replaceSharedStoryGuests(shareId, []);
		const [restored] = await replaceSharedStoryGuests(shareId, ['ada@example.com'], OWNER_ID);

		expect(restored.id).not.toBe(guest.id);
		expect(await getSharedStoryGuest(guest.id)).toBeNull();
		expect(await getSharedStoryGuest(restored.id)).toMatchObject({ email: 'ada@example.com', storyId: STORY_ID });
	});

	it('keeps the previous guests when saving new ones fails', async () => {
		await replaceSharedStoryGuests(shareId, ['ada@example.com'], OWNER_ID);
		const before = await listSharedStoryGuests(shareId);
		onTestFinished(failInsertsInto(db, 'shared_story_guest'));

		await expect(replaceSharedStoryGuests(shareId, ['bob@example.com'], OWNER_ID)).rejects.toThrow('disk full');

		expect(await listSharedStoryGuests(shareId)).toEqual(before);
	});

	it('replaces the one-time code for a guest and starts its attempts over', async () => {
		const [guest] = await replaceSharedStoryGuests(shareId, ['ada@example.com'], OWNER_ID);
		await replaceSharedStoryGuestChallenge(guest.id, challenge('hash-1'));
		await incrementSharedStoryGuestChallengeAttempts(guest.id);
		await replaceSharedStoryGuestChallenge(guest.id, challenge('hash-2'));

		expect(await incrementSharedStoryGuestChallengeAttempts(guest.id)).toMatchObject({
			codeHash: 'hash-2',
			attemptCount: 1,
		});
	});

	it('keeps the current code when a new one is asked for before the resend wait is over', async () => {
		const [guest] = await replaceSharedStoryGuests(shareId, ['ada@example.com'], OWNER_ID);

		expect(await replaceSharedStoryGuestChallenge(guest.id, challenge('hash-1', 60_000))).toBe(true);
		expect(await replaceSharedStoryGuestChallenge(guest.id, challenge('hash-2', 60_000))).toBe(false);
		expect(await incrementSharedStoryGuestChallengeAttempts(guest.id)).toMatchObject({ codeHash: 'hash-1' });
	});

	it('consumes a one-time code once, and never a newer code', async () => {
		const [guest] = await replaceSharedStoryGuests(shareId, ['ada@example.com'], OWNER_ID);
		await replaceSharedStoryGuestChallenge(guest.id, challenge('hash-1'));

		expect(await deleteSharedStoryGuestChallenge(guest.id, 'hash-1')).toBe(true);
		expect(await deleteSharedStoryGuestChallenge(guest.id, 'hash-1')).toBe(false);

		await replaceSharedStoryGuestChallenge(guest.id, challenge('hash-2'));
		expect(await deleteSharedStoryGuestChallenge(guest.id, 'hash-1')).toBe(false);
		expect(await incrementSharedStoryGuestChallengeAttempts(guest.id)).toMatchObject({ codeHash: 'hash-2' });
	});
});

async function setStoryArchivedAt(archivedAt: Date | null) {
	await db.update(s.story).set({ archivedAt }).where(eq(s.story.id, STORY_ID));
}

function challenge(codeHash: string, resendAfterMs = 0) {
	return { codeHash, expiresAt: new Date(Date.now() + 60_000), resendAfterMs };
}
