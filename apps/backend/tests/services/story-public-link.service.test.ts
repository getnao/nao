import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DBStory } from '../../src/db/abstractSchema';

const mocks = vi.hoisted(() => ({
	getStoryPublicLinkToken: vi.fn(),
	createStoryPublicLink: vi.fn(),
	turnOffStoryPublicLinks: vi.fn(),
	projectAllowsStoryGuests: vi.fn(),
	assertProjectAllowsStoryGuests: vi.fn(),
	logActivity: vi.fn(),
	tellOwnerOfSharingChange: vi.fn(),
}));

vi.mock('../../src/queries/story-public-link.queries', () => ({
	getStoryPublicLinkToken: mocks.getStoryPublicLinkToken,
	createStoryPublicLink: mocks.createStoryPublicLink,
	turnOffStoryPublicLinks: mocks.turnOffStoryPublicLinks,
}));
vi.mock('../../src/services/story-guest.service', () => ({
	projectAllowsStoryGuests: mocks.projectAllowsStoryGuests,
	assertProjectAllowsStoryGuests: mocks.assertProjectAllowsStoryGuests,
}));
vi.mock('../../src/services/activity', () => ({ logActivity: mocks.logActivity }));
vi.mock('../../src/services/notification.service', () => ({
	tellOwnerOfSharingChange: mocks.tellOwnerOfSharingChange,
}));

import { getStoryPublicLinkSettings, setStoryPublicLink } from '../../src/services/story-public-link.service';

const STORY = { id: 'story-1', projectId: 'project-1', archivedAt: null } as DBStory;
const ADMIN = { id: 'admin-1', role: 'admin' as const, projectId: 'project-1' };
const OWNER = { id: 'owner-1', role: 'user' as const, projectId: 'project-1' };

beforeEach(() => {
	vi.resetAllMocks();
	mocks.projectAllowsStoryGuests.mockResolvedValue(true);
	mocks.createStoryPublicLink.mockImplementation(async (link: { token: string }) => ({
		token: link.token,
		isNew: true,
	}));
});

describe('setStoryPublicLink', () => {
	it('lets an admin turn on a link whose token cannot be guessed, and logs and tells the owner who did', async () => {
		const token = await setStoryPublicLink(STORY, ADMIN, true);

		expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(mocks.createStoryPublicLink).toHaveBeenCalledWith({
			storyId: 'story-1',
			projectId: 'project-1',
			token,
			createdByUserId: 'admin-1',
		});
		expect(mocks.logActivity).toHaveBeenCalledWith({
			projectId: 'project-1',
			userId: 'admin-1',
			type: 'story.public_link_enabled',
			storyId: 'story-1',
		});
		expect(mocks.tellOwnerOfSharingChange).toHaveBeenCalledWith({
			projectId: 'project-1',
			storyId: 'story-1',
			sharerId: 'admin-1',
			change: { kind: 'public_link_on' },
		});
	});

	it('keeps the token of a link already on, without logging it or telling the owner again', async () => {
		mocks.createStoryPublicLink.mockResolvedValue({ token: 'existing-token', isNew: false });

		await expect(setStoryPublicLink(STORY, ADMIN, true)).resolves.toBe('existing-token');
		expect(mocks.logActivity).not.toHaveBeenCalled();
		expect(mocks.tellOwnerOfSharingChange).not.toHaveBeenCalled();
	});

	it.each([
		['the owner is not an admin', STORY, OWNER, 'FORBIDDEN'],
		['the story is archived', { ...STORY, archivedAt: new Date() }, ADMIN, 'PRECONDITION_FAILED'],
	])('refuses to turn on a link when %s', async (_label, story, actor, code) => {
		await expect(setStoryPublicLink(story, actor, true)).rejects.toMatchObject({ code });
		expect(mocks.createStoryPublicLink).not.toHaveBeenCalled();
	});

	it('refuses to turn on a link when the project restricts warehouse rows or columns', async () => {
		mocks.assertProjectAllowsStoryGuests.mockRejectedValue(new TRPCError({ code: 'PRECONDITION_FAILED' }));

		await expect(setStoryPublicLink(STORY, ADMIN, true)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
		expect(mocks.createStoryPublicLink).not.toHaveBeenCalled();
	});

	it('lets an owner who is not an admin turn a link off in their name', async () => {
		mocks.turnOffStoryPublicLinks.mockResolvedValue([]);

		await expect(setStoryPublicLink(STORY, OWNER, false)).resolves.toBeNull();
		expect(mocks.turnOffStoryPublicLinks).toHaveBeenCalledWith(['story-1'], {
			userId: 'owner-1',
			projectId: 'project-1',
		});
	});

	it.each([
		['tells the owner about a link it turned off', ['story-1'], 1],
		['stays silent for a story that had no link', [], 0],
	])('%s', async (_label, turnedOff, calls) => {
		mocks.turnOffStoryPublicLinks.mockResolvedValue(turnedOff);

		await setStoryPublicLink(STORY, ADMIN, false);

		const told = {
			projectId: 'project-1',
			storyId: 'story-1',
			sharerId: 'admin-1',
			change: { kind: 'public_link_off' },
		};
		expect(mocks.tellOwnerOfSharingChange.mock.calls).toEqual(Array.from({ length: calls }, () => [told]));
	});
});

describe('getStoryPublicLinkSettings', () => {
	it.each([
		['someone who cannot manage the share', ADMIN, false, true, [null, false, false]],
		['the owner', OWNER, true, true, ['token', false, false]],
		['an admin', ADMIN, true, true, ['token', true, false]],
		['an admin in a project that restricts rows or columns', ADMIN, true, false, ['token', false, true]],
	] as const)(
		'shows %s the link it may see, and why it cannot turn it on',
		async (_label, actor, canManage, projectAllows, [token, canEnable, isBlocked]) => {
			mocks.getStoryPublicLinkToken.mockResolvedValue('token');
			mocks.projectAllowsStoryGuests.mockResolvedValue(projectAllows);

			await expect(getStoryPublicLinkSettings('story-1', actor, canManage)).resolves.toEqual({
				publicLinkToken: token,
				canEnablePublicLink: canEnable,
				isPublicLinkBlockedByProject: isBlocked,
			});
			expect(mocks.getStoryPublicLinkToken).toHaveBeenCalledTimes(canManage ? 1 : 0);
		},
	);
});
