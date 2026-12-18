import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DBStory } from '../../src/db/abstractSchema';

const mocks = vi.hoisted(() => ({
	getStoryPublicLinkToken: vi.fn(),
	createStoryPublicLink: vi.fn(),
	deleteStoryPublicLinks: vi.fn(),
	projectAllowsStoryGuests: vi.fn(),
	assertProjectAllowsStoryGuests: vi.fn(),
}));

vi.mock('../../src/queries/story-public-link.queries', () => ({
	getStoryPublicLinkToken: mocks.getStoryPublicLinkToken,
	createStoryPublicLink: mocks.createStoryPublicLink,
	deleteStoryPublicLinks: mocks.deleteStoryPublicLinks,
}));
vi.mock('../../src/services/story-guest.service', () => ({
	projectAllowsStoryGuests: mocks.projectAllowsStoryGuests,
	assertProjectAllowsStoryGuests: mocks.assertProjectAllowsStoryGuests,
}));

import { getStoryPublicLinkSettings, setStoryPublicLink } from '../../src/services/story-public-link.service';

const STORY = { id: 'story-1', projectId: 'project-1', archivedAt: null } as DBStory;
const ADMIN = { id: 'admin-1', role: 'admin' as const, projectId: 'project-1' };
const OWNER = { id: 'owner-1', role: 'user' as const, projectId: 'project-1' };

beforeEach(() => {
	vi.resetAllMocks();
	mocks.projectAllowsStoryGuests.mockResolvedValue(true);
	mocks.createStoryPublicLink.mockImplementation(async (link: { token: string }) => link.token);
});

describe('setStoryPublicLink', () => {
	it('lets an admin turn on a link whose token cannot be guessed', async () => {
		const token = await setStoryPublicLink(STORY, ADMIN, true);

		expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(mocks.createStoryPublicLink).toHaveBeenCalledWith({
			storyId: 'story-1',
			projectId: 'project-1',
			token,
			createdByUserId: 'admin-1',
		});
	});

	it.each([
		['the owner is not an admin', STORY, OWNER, 'FORBIDDEN'],
		['the story is archived', { ...STORY, archivedAt: new Date() }, ADMIN, 'PRECONDITION_FAILED'],
	])('refuses to turn on a link when %s', async (_label, story, actor, code) => {
		await expect(setStoryPublicLink(story, actor, true)).rejects.toMatchObject({ code });
		expect(mocks.createStoryPublicLink).not.toHaveBeenCalled();
	});

	it('refuses to turn on a link when the project restricts warehouse rows', async () => {
		mocks.assertProjectAllowsStoryGuests.mockRejectedValue(new TRPCError({ code: 'PRECONDITION_FAILED' }));

		await expect(setStoryPublicLink(STORY, ADMIN, true)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
		expect(mocks.createStoryPublicLink).not.toHaveBeenCalled();
	});

	it('lets an owner who is not an admin turn a link off', async () => {
		await expect(setStoryPublicLink(STORY, OWNER, false)).resolves.toBeNull();
		expect(mocks.deleteStoryPublicLinks).toHaveBeenCalledWith(['story-1']);
	});
});

describe('getStoryPublicLinkSettings', () => {
	it.each([
		['someone who cannot manage the share', ADMIN, false, { publicLinkToken: null, canEnablePublicLink: false }],
		['the owner', OWNER, true, { publicLinkToken: 'token', canEnablePublicLink: false }],
		['an admin', ADMIN, true, { publicLinkToken: 'token', canEnablePublicLink: true }],
	])('shows %s the link it may see', async (_label, actor, canManage, expected) => {
		mocks.getStoryPublicLinkToken.mockResolvedValue('token');

		await expect(getStoryPublicLinkSettings('story-1', actor, canManage)).resolves.toEqual(expected);
		expect(mocks.getStoryPublicLinkToken).toHaveBeenCalledTimes(canManage ? 1 : 0);
	});
});
