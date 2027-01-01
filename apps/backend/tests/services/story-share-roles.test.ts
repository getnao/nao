import '../../src/env';

import { TRPCError } from '@trpc/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	getSharedStoryByStoryId,
	getSharedStoryGuest,
	getSharedStoryInfo,
	getStoryShareRole,
	updateSharedStoryGeneralAccess,
} from '../../src/queries/shared-story.queries';
import { getStoryById } from '../../src/queries/story.queries';
import { getByStoryId } from '../../src/queries/story-delivery.queries';
import { setStoryFolder } from '../../src/queries/story-folder.queries';
import { getStoryPublicLinkToken } from '../../src/queries/story-public-link.queries';
import { getReferenceableStory } from '../../src/queries/story-reference.queries';
import { ensureStoryChat } from '../../src/services/editable-story';
import {
	askAdminsToReviewRowSecurity,
	describeStoryAudience,
	notifyRowSecurityBypassDecided,
	notifyRowSecurityBypassRequested,
	notifySharedItem,
	tellOwnerOfSharingChange,
	withdrawRowSecurityReviews,
} from '../../src/services/notification.service';
import { assertCanShareWith } from '../../src/services/project-sharing.service';
import { teardownStoryDelivery } from '../../src/services/story-delivery.service';
import {
	assertCanManageStoryShare,
	getStoryShareSettings,
	reviewRowSecurityBypass,
	saveStoryShareSettings,
	type ShareActor,
	type StoryShareChange,
} from '../../src/services/story-share-settings.service';
import { hasProjectRowPolicies } from '../../src/services/user-group-context-access.service';
import type { StorySharingChange } from '../../src/types/notification';

const mocks = vi.hoisted(() => ({
	attachChatToStandaloneStory: vi.fn(),
	storyFolderId: null as string | null,
	assertStoryNotBeingEdited: vi.fn(),
	assertCanInviteStoryGuests: vi.fn(),
	assertProjectAllowsStoryGuests: vi.fn(),
	canInviteStoryGuests: vi.fn(async () => true),
	projectAllowsStoryGuests: vi.fn(async () => true),
	sendStoryGuestInvites: vi.fn(async () => []),
}));

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});
vi.mock('../../src/services/activity', () => ({ logActivity: vi.fn() }));
vi.mock('../../src/services/notification.service', () => ({
	notifySharedItem: vi.fn(async () => undefined),
	askAdminsToReviewRowSecurity: vi.fn(),
	describeStoryAudience: vi.fn(async () => '1 person'),
	notifyRowSecurityBypassDecided: vi.fn(async () => undefined),
	notifyRowSecurityBypassRequested: vi.fn(async () => undefined),
	tellOwnerOfSharingChange: vi.fn(),
	withdrawRowSecurityReviews: vi.fn(async () => undefined),
}));
vi.mock('../../src/services/user-group-context-access.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/user-group-context-access.service')>()),
	hasProjectRowPolicies: vi.fn(async () => true),
}));
vi.mock('../../src/services/project-sharing.service', () => ({
	assertCanShareToProject: vi.fn(),
	assertCanShareWith: vi.fn(),
}));
vi.mock('../../src/services/shareable-user-groups.service', () => ({ assertShareableUserGroupIds: vi.fn() }));
vi.mock('../../src/queries/story-folder.queries', async (importOriginal) => ({
	keepDeliveryRecipientsWithinShare: (await importOriginal<typeof import('../../src/queries/story-folder.queries')>())
		.keepDeliveryRecipientsWithinShare,
	ensurePrivateRoot: vi.fn(async () => PRIVATE_FOLDER_ID),
	ensureStoryPrivate: vi.fn(),
	getLastUsedFolderId: vi.fn(async () => null),
	getStoryFolderItem: vi.fn(async () => (mocks.storyFolderId ? { folderId: mocks.storyFolderId } : null)),
	resolveFolderAudience: vi.fn(async (folderId: string | null) => {
		if (folderId === PRIVATE_FOLDER_ID) {
			return { kind: 'private' };
		}
		return folderId === TEAM_FOLDER_ID ? { kind: 'groups', groupIds: [GROUP_ID] } : { kind: 'project' };
	}),
	setStoryFolder: vi.fn(async (_storyId: string, folderId: string | null) => {
		mocks.storyFolderId = folderId;
	}),
	withProjectFolderLock: (_projectId: string, work: () => Promise<unknown>) => work(),
}));
vi.mock('../../src/services/story-folder-access.service', () => ({
	assertStoryNotBeingEdited: mocks.assertStoryNotBeingEdited,
}));
vi.mock('../../src/services/story-delivery.service', () => ({ teardownStoryDelivery: vi.fn() }));
vi.mock('../../src/services/story-guest.service', () => ({
	sendStoryGuestInvites: mocks.sendStoryGuestInvites,
	assertCanInviteStoryGuests: mocks.assertCanInviteStoryGuests,
	assertProjectAllowsStoryGuests: mocks.assertProjectAllowsStoryGuests,
	canInviteStoryGuests: mocks.canInviteStoryGuests,
	projectAllowsStoryGuests: mocks.projectAllowsStoryGuests,
}));
vi.mock('../../src/services/standalone-story', () => ({
	attachChatToStandaloneStory: mocks.attachChatToStandaloneStory,
}));

const PROJECT_ID = 'roles-project';
const OWNER_ID = 'roles-owner';
const EDITOR_ID = 'roles-editor';
const VIEWER_ID = 'roles-viewer';
const GROUP_MEMBER_ID = 'roles-group-member';
const OUTSIDER_ID = 'roles-outsider';
const PROJECT_VIEWER_ID = 'roles-project-viewer';
const GROUP_ID = 'roles-group';
const STORY_ID = 'roles-story';
const OTHER_STORY_ID = 'roles-other-story';
const PRIVATE_FOLDER_ID = 'roles-private-folder';
const TEAM_FOLDER_ID = 'roles-team-folder';

const OWNER: ShareActor = { id: OWNER_ID, name: 'Owner', role: 'user', projectId: PROJECT_ID };
const ADMIN: ShareActor = { id: OUTSIDER_ID, name: 'Admin', role: 'admin', projectId: PROJECT_ID };

describe('story edit rights shared through roles', () => {
	beforeAll(seed);

	beforeEach(async () => {
		await db.delete(s.sharedStory);
		await db.delete(s.storyDelivery);
		await db.delete(s.storyPublicLink);
		vi.clearAllMocks();
		mocks.assertStoryNotBeingEdited.mockReset();
		mocks.assertCanInviteStoryGuests.mockReset();
		mocks.assertProjectAllowsStoryGuests.mockReset();
		mocks.sendStoryGuestInvites.mockReset();
		mocks.sendStoryGuestInvites.mockResolvedValue([]);
		mocks.canInviteStoryGuests.mockResolvedValue(true);
		mocks.storyFolderId = PRIVATE_FOLDER_ID;
	});

	afterAll(() => {
		db.$client.close();
	});

	it('lets only the owner edit a story that is not shared', async () => {
		expect(await canEdit(OWNER_ID)).toBe(true);
		expect(await getReferenceableStory(EDITOR_ID, PROJECT_ID, STORY_ID)).toBeNull();
	});

	it('shares with the people chosen and lets editors, not viewers, edit', async () => {
		await save({ users: [editor(EDITOR_ID), viewer(VIEWER_ID)] });

		expect((await getSharedStoryInfo(STORY_ID, PROJECT_ID))?.visibility).toBe('specific');
		expect(await canEdit(EDITOR_ID)).toBe(true);
		expect(await canEdit(VIEWER_ID)).toBe(false);
		expect(await getStoryShareRole(STORY_ID, EDITOR_ID)).toBe('editor');
		expect(await getStoryShareRole(STORY_ID, VIEWER_ID)).toBe('viewer');
		expect(await getStoryShareRole(STORY_ID, OUTSIDER_ID)).toBeNull();
	});

	it('gives the members of an editor group the right to edit', async () => {
		await save({ groups: [editor(GROUP_ID)] });

		expect(await canEdit(GROUP_MEMBER_ID)).toBe(true);
	});

	it("lets a person's own role win over their group's role", async () => {
		await save({ users: [viewer(GROUP_MEMBER_ID)], groups: [editor(GROUP_ID)] });

		expect(await canEdit(GROUP_MEMBER_ID)).toBe(false);
	});

	it('lets every project member edit when the whole project is an editor', async () => {
		await save({ visibility: 'project', projectRole: 'viewer' });
		expect(await canEdit(OUTSIDER_ID)).toBe(false);

		await save({ visibility: 'project', projectRole: 'editor' });
		expect(await canEdit(OUTSIDER_ID)).toBe(true);
	});

	it('lets a person keep a different role than the rest of the project, both ways', async () => {
		await save({ visibility: 'project', projectRole: 'editor', users: [viewer(VIEWER_ID)] });
		expect(await canEdit(VIEWER_ID)).toBe(false);
		expect(await canEdit(OUTSIDER_ID)).toBe(true);

		await save({ visibility: 'project', projectRole: 'viewer', users: [editor(EDITOR_ID)] });
		expect(await canEdit(EDITOR_ID)).toBe(true);
		expect(await canEdit(OUTSIDER_ID)).toBe(false);
	});

	it('keeps a project-wide share free of group roles, which its settings do not show', async () => {
		await save({ visibility: 'project', projectRole: 'viewer', groups: [editor(GROUP_ID)] });

		expect(await canEdit(GROUP_MEMBER_ID)).toBe(false);
		expect((await getStoryShareSettings(await story(), OWNER)).groups).toEqual([]);
	});

	it('ignores a group role left on a project-wide share by an earlier save', async () => {
		await save({ groups: [editor(GROUP_ID)] });
		await updateSharedStoryGeneralAccess(await shareId(), { visibility: 'project', projectRole: 'viewer' });

		expect(await canEdit(GROUP_MEMBER_ID)).toBe(false);
	});

	it('replaces the people and roles with the saved ones', async () => {
		await save({ users: [editor(EDITOR_ID), viewer(VIEWER_ID)] });

		await save({ users: [editor(VIEWER_ID)] });

		expect(await canEdit(VIEWER_ID)).toBe(true);
		expect(await getStoryShareRole(STORY_ID, EDITOR_ID)).toBeNull();
	});

	it.each([
		{
			name: 'takes the people and groups a save removes off the delivery',
			shareBefore: { users: [viewer(VIEWER_ID), viewer(EDITOR_ID)], groups: [viewer(GROUP_ID)] },
			shareAfter: { users: [viewer(EDITOR_ID)] },
			keptOnDelivery: { recipientUserIds: [EDITOR_ID], recipientGroupIds: [] },
		},
		{
			name: 'keeps on the delivery only the people a project-wide share is narrowed to',
			shareBefore: { visibility: 'project' as const },
			shareAfter: { users: [viewer(EDITOR_ID)] },
			keptOnDelivery: { recipientUserIds: [EDITOR_ID], recipientGroupIds: [] },
		},
		{
			name: 'leaves the delivery alone when the story opens to the whole project',
			shareBefore: { users: [viewer(VIEWER_ID)] },
			shareAfter: { visibility: 'project' as const },
			keptOnDelivery: {
				recipientUserIds: [VIEWER_ID, EDITOR_ID, GROUP_MEMBER_ID],
				recipientGroupIds: [GROUP_ID],
			},
		},
	])('$name', async ({ shareBefore, shareAfter, keptOnDelivery }) => {
		await save(shareBefore);
		await db.delete(s.storyDelivery);
		await db.insert(s.storyDelivery).values({
			storyId: STORY_ID,
			enabled: true,
			channels: ['email'],
			recipientMode: 'specific',
			recipientUserIds: [VIEWER_ID, EDITOR_ID, GROUP_MEMBER_ID],
			recipientGroupIds: [GROUP_ID],
		});

		await save(shareAfter);

		const [delivery] = await db.select().from(s.storyDelivery);
		expect(delivery).toMatchObject({ ...keptOnDelivery, enabled: true });
	});

	it('tells new recipients what they can do with the story', async () => {
		await save({ users: [editor(EDITOR_ID), viewer(VIEWER_ID)] });

		expect(notifySharedItem).toHaveBeenCalledWith(
			expect.objectContaining({ allowedUserIds: [EDITOR_ID], role: 'editor' }),
		);
		expect(notifySharedItem).toHaveBeenCalledWith(
			expect.objectContaining({ allowedUserIds: [VIEWER_ID], role: 'viewer' }),
		);
	});

	it('tells the owner once an admin has saved the sharing, unsharing included', async () => {
		vi.mocked(describeStoryAudience).mockResolvedValueOnce('Everyone in the project').mockResolvedValueOnce(null);

		await save({ visibility: 'project' }, ADMIN);
		await save({}, ADMIN);

		expect(vi.mocked(tellOwnerOfSharingChange).mock.calls).toEqual([
			[ownerNotice({ kind: 'access', audience: 'Everyone in the project' })],
			[ownerNotice({ kind: 'access', audience: null })],
		]);
	});

	it('still tells the owner about the access an admin saved when a guest invite fails', async () => {
		mocks.sendStoryGuestInvites.mockImplementation(async (guests) => guests);

		await expect(save({ users: [viewer(VIEWER_ID)], guests: ['client@example.com'] }, ADMIN)).rejects.toThrow(
			"Couldn't email client@example.com",
		);

		expect(await getStoryShareRole(STORY_ID, VIEWER_ID)).toBe('viewer');
		expect(tellOwnerOfSharingChange).toHaveBeenCalledExactlyOnceWith(
			ownerNotice({ kind: 'access', audience: '1 person' }),
		);
	});

	it('tells someone who could only read the story that they can now edit it', async () => {
		await save({ users: [viewer(VIEWER_ID), viewer(EDITOR_ID)] });
		vi.mocked(notifySharedItem).mockClear();

		await save({ users: [editor(VIEWER_ID), viewer(EDITOR_ID)] });

		expect(notifySharedItem).toHaveBeenCalledOnce();
		expect(notifySharedItem).toHaveBeenCalledWith(
			expect.objectContaining({ allowedUserIds: [VIEWER_ID], role: 'editor', isRoleChange: true }),
		);
	});

	it('tells the project, except people kept as viewers, that everyone can now edit the story', async () => {
		await save({ visibility: 'project', projectRole: 'viewer', users: [viewer(VIEWER_ID)] });
		vi.mocked(notifySharedItem).mockClear();

		await save({ visibility: 'project', projectRole: 'editor', users: [viewer(VIEWER_ID)] });

		expect(notifySharedItem).toHaveBeenCalledOnce();
		const [notification] = vi.mocked(notifySharedItem).mock.calls[0];
		expect(notification).toMatchObject({ role: 'editor', isRoleChange: true });
		expect([...(notification.allowedUserIds ?? [])].sort()).toEqual(
			[EDITOR_ID, GROUP_MEMBER_ID, OUTSIDER_ID].sort(),
		);
	});

	it('never lets a project viewer edit, whatever role the share gives them', async () => {
		await save({ users: [editor(PROJECT_VIEWER_ID)] });
		expect(await canEdit(PROJECT_VIEWER_ID)).toBe(false);
		expect(await getStoryShareRole(STORY_ID, PROJECT_VIEWER_ID)).toBe('viewer');

		await save({ visibility: 'project', projectRole: 'editor' });
		expect(await canEdit(PROJECT_VIEWER_ID)).toBe(false);
		expect(await canEdit(OUTSIDER_ID)).toBe(true);
	});

	it('tells someone who reads the story through the project that they can now edit it', async () => {
		await save({ visibility: 'project', projectRole: 'viewer', users: [] });
		vi.mocked(notifySharedItem).mockClear();

		await save({ visibility: 'project', projectRole: 'viewer', users: [editor(VIEWER_ID)] });

		expect(notifySharedItem).toHaveBeenCalledOnce();
		expect(notifySharedItem).toHaveBeenCalledWith(
			expect.objectContaining({ allowedUserIds: [VIEWER_ID], role: 'editor', isRoleChange: true }),
		);
	});

	it('never adds the owner as a recipient', async () => {
		await save({ users: [editor(OWNER_ID), editor(EDITOR_ID)] });

		const settings = await getStoryShareSettings(await story(), OWNER);
		expect(settings.owner?.id).toBe(OWNER_ID);
		expect(settings.users.map((user) => user.id)).toEqual([EDITOR_ID]);
	});

	it('lists who has access with their role', async () => {
		await save({ users: [editor(EDITOR_ID)], groups: [viewer(GROUP_ID)] });

		const settings = await getStoryShareSettings(await story(), OWNER);

		expect(settings).toMatchObject({
			canManage: true,
			isShared: true,
			visibility: 'specific',
			users: [{ id: EDITOR_ID, role: 'editor' }],
			groups: [{ id: GROUP_ID, name: 'Analysts', memberCount: 1, role: 'viewer' }],
		});
		expect((await getStoryShareSettings(await story(), { ...OWNER, id: EDITOR_ID })).canManage).toBe(false);
	});

	it('shows who has access only to people who can open the story', async () => {
		await expect(getStoryShareSettings(await story(), { ...OWNER, id: VIEWER_ID })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});

		await save({ users: [editor(EDITOR_ID)] });

		await expect(getStoryShareSettings(await story(), { ...OWNER, id: OUTSIDER_ID })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		expect((await getStoryShareSettings(await story(), { ...OWNER, id: EDITOR_ID })).users).toHaveLength(1);
		expect(
			(await getStoryShareSettings(await story(), { ...OWNER, id: OUTSIDER_ID, role: 'admin' })).canManage,
		).toBe(true);
	});

	it('only checks the people a save adds, not those already on the share', async () => {
		await save({ users: [editor(EDITOR_ID)] });
		vi.mocked(assertCanShareWith).mockClear();

		await save({ users: [editor(EDITOR_ID), viewer(VIEWER_ID)] });

		expect(assertCanShareWith).toHaveBeenCalledWith(PROJECT_ID, OWNER_ID, { userIds: [VIEWER_ID], groupIds: [] });
	});

	it('moves the story only when its folder stops matching who it is shared with', async () => {
		await save({ visibility: 'project' });
		expect(mocks.storyFolderId).toBeNull();

		await save({ visibility: 'project', projectRole: 'editor' });
		expect(setStoryFolder).toHaveBeenCalledOnce();

		await save({ users: [editor(EDITOR_ID)] });
		expect(mocks.storyFolderId).toBe(PRIVATE_FOLDER_ID);
	});

	it('keeps the people chosen when a story leaves a team folder it no longer fits', async () => {
		mocks.storyFolderId = TEAM_FOLDER_ID;
		await save({ users: [viewer(VIEWER_ID)], groups: [viewer(GROUP_ID)] });
		expect(mocks.storyFolderId).toBe(TEAM_FOLDER_ID);

		await save({ users: [viewer(VIEWER_ID)] });

		expect(mocks.storyFolderId).toBe(PRIVATE_FOLDER_ID);
		expect(await getStoryShareRole(STORY_ID, VIEWER_ID)).toBe('viewer');
		expect(await getStoryShareRole(STORY_ID, GROUP_MEMBER_ID)).toBeNull();
	});

	it('refuses to move the story from the share dialog while the agent edits it', async () => {
		mocks.assertStoryNotBeingEdited.mockRejectedValue(new Error('The agent is working on this story.'));

		await expect(save({ visibility: 'project', folderId: null })).rejects.toThrow('The agent is working');
		expect(mocks.storyFolderId).toBe(PRIVATE_FOLDER_ID);

		mocks.storyFolderId = null;
		await save({ visibility: 'project', folderId: null });
		expect(mocks.assertStoryNotBeingEdited).toHaveBeenCalledOnce();
	});

	it('lets only the owner or an admin change who has access, never an editor', async () => {
		await save({ users: [editor(EDITOR_ID)] });

		await expect(assertCanManageStoryShare(await story(), { ...OWNER, id: EDITOR_ID })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		await expect(assertCanManageStoryShare(await story(), OWNER)).resolves.toBeUndefined();
	});

	it('keeps the owner as the author and sharer when an admin shares their story', async () => {
		await save({ visibility: 'project' }, { ...OWNER, id: OUTSIDER_ID, role: 'admin' });

		expect(await getSharedStoryByStoryId(STORY_ID)).toMatchObject({ userId: OWNER_ID, authorName: OWNER_ID });
	});

	it('stops delivering the story to the people a narrower share no longer reaches', async () => {
		await save({ visibility: 'project' });
		await db.insert(s.storyDelivery).values({
			storyId: STORY_ID,
			projectId: PROJECT_ID,
			enabled: true,
			channels: ['email'],
			recipientMode: 'specific',
			recipientUserIds: [OUTSIDER_ID, GROUP_MEMBER_ID],
		});

		await save({ groups: [viewer(GROUP_ID)] });

		expect(await getByStoryId(STORY_ID)).toMatchObject({ enabled: true, recipientUserIds: [GROUP_MEMBER_ID] });
	});

	it.each([
		['the whole project', { visibility: 'project' as const }],
		['guests', { guests: ['client@example.com'] }],
	])('unshares the story and turns off its public link when it goes from %s to nobody', async (_label, shared) => {
		await save(shared);
		await db
			.insert(s.storyPublicLink)
			.values({ storyId: STORY_ID, projectId: PROJECT_ID, token: 'public-token', createdByUserId: OUTSIDER_ID });

		await save({});

		expect(await getSharedStoryInfo(STORY_ID, PROJECT_ID)).toBeNull();
		expect(await getStoryPublicLinkToken(STORY_ID)).toBeNull();
		expect(teardownStoryDelivery).toHaveBeenCalledWith(STORY_ID);
	});

	it("waits for an admin's review before viewers get the owner's row-level data rights", async () => {
		await save({ users: [viewer(VIEWER_ID)], bypassRowSecurity: true });

		expect(await rowSecurityBypass()).toBe('pending');
		expect(askAdminsToReviewRowSecurity).toHaveBeenCalledWith({
			projectId: PROJECT_ID,
			requesterId: OWNER_ID,
			storyIds: [STORY_ID],
		});

		await save({ users: [viewer(VIEWER_ID), viewer(EDITOR_ID)], bypassRowSecurity: true }, ADMIN);
		expect(await rowSecurityBypass()).toBe('pending');
		expect(askAdminsToReviewRowSecurity).toHaveBeenLastCalledWith({
			projectId: PROJECT_ID,
			requesterId: ADMIN.id,
			storyIds: [STORY_ID],
		});
	});

	it('refuses an approval made on an audience that changed since, and shows the request again', async () => {
		await save({ users: [viewer(VIEWER_ID)], bypassRowSecurity: true });

		await expect(
			reviewRowSecurityBypass(await story(), ADMIN, true, null, 'Everyone in the project'),
		).rejects.toMatchObject({ code: 'CONFLICT' });

		expect(await rowSecurityBypass()).toBe('pending');
		expect(notifyRowSecurityBypassRequested).toHaveBeenCalledWith({
			projectId: PROJECT_ID,
			requesterId: OWNER_ID,
			storyIds: [STORY_ID],
		});
		await reviewRowSecurityBypass(await story(), ADMIN, true, null, '1 person');
		expect(await rowSecurityBypass()).toBe('approved');
	});

	it("approves the owner's row-level data rights at once when an admin turns them on, and tells the owner", async () => {
		await save({ users: [viewer(VIEWER_ID)], bypassRowSecurity: true }, ADMIN);

		expect(await rowSecurityBypass()).toBe('approved');
		expect(askAdminsToReviewRowSecurity).not.toHaveBeenCalled();
		expect(notifyRowSecurityBypassDecided).toHaveBeenCalledWith(
			expect.objectContaining({ ownerId: OWNER_ID, isApproved: true }),
		);
	});

	it.each([
		{
			name: 'keeps a pending request when an admin saves without deciding',
			bypassRowSecurity: true,
			expected: 'pending',
			decisions: [],
		},
		{
			name: 'declines a pending request an admin turns off, and tells the owner',
			bypassRowSecurity: false,
			expected: null,
			decisions: [false],
		},
	])('$name', async ({ bypassRowSecurity, expected, decisions }) => {
		await save({ users: [viewer(VIEWER_ID)], bypassRowSecurity: true });

		await save({ users: [viewer(VIEWER_ID), viewer(EDITOR_ID)], bypassRowSecurity }, ADMIN);

		expect(await rowSecurityBypass()).toBe(expected);
		expect(vi.mocked(notifyRowSecurityBypassDecided).mock.calls.map(([decision]) => decision.isApproved)).toEqual(
			decisions,
		);
	});

	it.each([
		{ name: 'turns the option off', change: { users: [viewer(VIEWER_ID)], bypassRowSecurity: false } },
		{ name: 'makes the story private', change: {} },
	])("withdraws a pending request from admins' inboxes when the owner $name", async ({ change }) => {
		await save({ users: [viewer(VIEWER_ID)], bypassRowSecurity: true });
		expect(withdrawRowSecurityReviews).not.toHaveBeenCalled();

		await save(change);

		expect(withdrawRowSecurityReviews).toHaveBeenCalledWith(PROJECT_ID, [STORY_ID]);
		expect(notifyRowSecurityBypassDecided).not.toHaveBeenCalled();
	});

	it.each([
		{ name: 'keeps it when the save leaves the option out', change: {}, expected: 'approved' },
		{ name: 'keeps it for the same people', change: { bypassRowSecurity: true }, expected: 'approved' },
		{
			name: 'asks again for new people',
			change: { users: [viewer(VIEWER_ID), viewer(EDITOR_ID)], bypassRowSecurity: true },
			expected: 'pending',
		},
		{
			name: 'asks again for the whole project',
			change: { visibility: 'project' as const, bypassRowSecurity: true },
			expected: 'pending',
		},
		{
			name: 'keeps it when an admin shares with new people',
			change: { users: [viewer(VIEWER_ID), viewer(EDITOR_ID)], bypassRowSecurity: true },
			actor: ADMIN,
			expected: 'approved',
		},
		{
			name: 'keeps it when the owner narrows a project-wide share to members who already had it',
			approvedShare: { visibility: 'project' as const },
			change: { users: [viewer(VIEWER_ID), viewer(EDITOR_ID)], bypassRowSecurity: true },
			expected: 'approved',
		},
		{ name: 'drops it once turned off', change: { bypassRowSecurity: false }, expected: null },
	])(
		"$name after an admin approved the owner's row-level data rights",
		async ({ approvedShare, change, actor, expected }) => {
			await save({ users: [viewer(VIEWER_ID)], bypassRowSecurity: true, ...approvedShare }, ADMIN);

			await save({ users: [viewer(VIEWER_ID)], ...change }, actor);

			expect(await rowSecurityBypass()).toBe(expected);
		},
	);

	it('lets an admin review a pending request only once, and tells the owner', async () => {
		await save({ users: [viewer(VIEWER_ID)], bypassRowSecurity: true });

		await reviewRowSecurityBypass(await story(), ADMIN, true);

		expect(await rowSecurityBypass()).toBe('approved');
		expect(notifyRowSecurityBypassDecided).toHaveBeenCalledWith(
			expect.objectContaining({ ownerId: OWNER_ID, isApproved: true }),
		);
		await expect(reviewRowSecurityBypass(await story(), ADMIN, false)).rejects.toMatchObject({ code: 'CONFLICT' });
		await expect(reviewRowSecurityBypass(await story(), OWNER, true)).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(await rowSecurityBypass()).toBe('approved');
	});

	it('refuses a save made over a review an admin made meanwhile, without undoing it', async () => {
		await save({ users: [viewer(VIEWER_ID)], bypassRowSecurity: true });
		vi.mocked(assertCanShareWith).mockImplementationOnce(async () => {
			await db.update(s.sharedStory).set({ rowSecurityBypass: null });
		});

		await expect(
			save({ users: [viewer(VIEWER_ID), viewer(EDITOR_ID)], bypassRowSecurity: true }),
		).rejects.toMatchObject({ code: 'CONFLICT' });

		expect(await rowSecurityBypass()).toBeNull();
		expect(await getStoryShareRole(STORY_ID, EDITOR_ID)).toBeNull();
	});

	it('refuses to approve a pending request once the project has no row-level security policies', async () => {
		await save({ users: [viewer(VIEWER_ID)], bypassRowSecurity: true });
		vi.mocked(hasProjectRowPolicies).mockResolvedValueOnce(false);

		await expect(reviewRowSecurityBypass(await story(), ADMIN, true)).rejects.toMatchObject({
			code: 'BAD_REQUEST',
		});

		expect(await rowSecurityBypass()).toBe('pending');
	});

	it("refuses the owner's row-level data rights in a project without row-level security policies", async () => {
		vi.mocked(hasProjectRowPolicies).mockResolvedValueOnce(false);

		await expect(save({ users: [viewer(VIEWER_ID)], bypassRowSecurity: true })).rejects.toMatchObject({
			code: 'BAD_REQUEST',
		});
	});

	it('keeps an invited email after they are removed so they can be invited again', async () => {
		await save({ guests: ['client@example.com', 'partner@example.com'] });
		const { guests } = await getStoryShareSettings(await story(), OWNER);
		const removed = guests.find((guest) => guest.email === 'client@example.com');

		await save({ guests: ['partner@example.com'] });

		expect(await getStoryShareSettings(await story(), OWNER)).toMatchObject({
			guests: [expect.objectContaining({ email: 'partner@example.com' })],
			knownGuestEmails: ['client@example.com', 'partner@example.com'],
		});
		expect(await getSharedStoryGuest(removed!.id)).toBeNull();
	});

	it('keeps a guest off the share when the invite email fails, so saving again can retry', async () => {
		mocks.sendStoryGuestInvites.mockImplementationOnce(
			async (guests: Array<{ id: string; email: string }>) => guests,
		);

		await expect(save({ guests: ['client@example.com'] })).rejects.toMatchObject({
			code: 'INTERNAL_SERVER_ERROR',
		});
		expect(await getStoryShareSettings(await story(), OWNER)).toMatchObject({
			guests: [],
			knownGuestEmails: ['client@example.com'],
		});
	});

	it('does not persist a guest when the project restricts warehouse rows', async () => {
		mocks.assertProjectAllowsStoryGuests.mockRejectedValueOnce(
			new TRPCError({
				code: 'PRECONDITION_FAILED',
				message: 'This project restricts warehouse rows, so stories cannot be shared with people outside nao.',
			}),
		);

		await expect(save({ guests: ['client@example.com'] })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
		expect(await getSharedStoryInfo(STORY_ID, PROJECT_ID)).toBeNull();
	});

	it('suggests guests I invited on my other stories, not guests other people invited', async () => {
		await save({ users: [editor(EDITOR_ID)], guests: ['client@example.com'] });

		const other = await getStoryById(OTHER_STORY_ID);
		if (!other) {
			throw new Error('The other seeded story is missing.');
		}
		expect((await getStoryShareSettings(other, OWNER)).knownGuestEmails).toEqual(['client@example.com']);
		expect(
			(
				await getStoryShareSettings(await story(), {
					id: EDITOR_ID,
					name: 'Editor',
					role: 'user',
					projectId: PROJECT_ID,
				})
			).knownGuestEmails,
		).toEqual([]);
	});

	it('neither offers guest invites nor suggests past guests when the project cannot invite them', async () => {
		await save({ guests: ['client@example.com'] });
		mocks.canInviteStoryGuests.mockResolvedValue(false);

		expect(await getStoryShareSettings(await story(), OWNER)).toMatchObject({
			canInviteGuests: false,
			knownGuestEmails: [],
			guests: [expect.objectContaining({ email: 'client@example.com' })],
		});
	});

	it('keeps the share when only an external email is invited', async () => {
		await save({ guests: ['client@example.com'] });

		const settings = await getStoryShareSettings(await story(), OWNER);
		expect(settings.guests).toEqual([expect.objectContaining({ email: 'client@example.com' })]);
		expect(await getSharedStoryInfo(STORY_ID, PROJECT_ID)).not.toBeNull();
		expect(mocks.assertCanInviteStoryGuests).toHaveBeenCalledWith(
			expect.objectContaining({ id: OWNER_ID, projectId: PROJECT_ID }),
		);
	});

	it('lets the owner keep or remove invited guests after their group loses guest sharing', async () => {
		await save({ guests: ['client@example.com', 'other@example.com'] });
		mocks.assertCanInviteStoryGuests.mockRejectedValue(new TRPCError({ code: 'FORBIDDEN', message: 'Blocked.' }));

		await save({ guests: ['client@example.com'] });

		expect((await getStoryShareSettings(await story(), OWNER)).guests).toEqual([
			expect.objectContaining({ email: 'client@example.com' }),
		]);
		await expect(save({ guests: ['client@example.com', 'new@example.com'] })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
	});

	it('keeps external invites when the story is shared with the whole project', async () => {
		await save({ visibility: 'project', guests: ['client@example.com'] });

		const settings = await getStoryShareSettings(await story(), OWNER);
		expect(settings.visibility).toBe('project');
		expect(settings.guests).toEqual([expect.objectContaining({ email: 'client@example.com' })]);
	});

	it('does not persist a guest when email is not set up', async () => {
		mocks.assertCanInviteStoryGuests.mockImplementation(() => {
			throw new TRPCError({
				code: 'PRECONDITION_FAILED',
				message: 'Set up email before sharing a story with people outside nao.',
			});
		});

		await expect(save({ guests: ['client@example.com'] })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
		expect(await getSharedStoryInfo(STORY_ID, PROJECT_ID)).toBeNull();
	});

	it('attaches the chat of a standalone story to its owner when an editor edits it first', async () => {
		mocks.attachChatToStandaloneStory.mockResolvedValue({ chatId: 'attached-chat' });

		await ensureStoryChat(await story(), { userId: EDITOR_ID, projectId: PROJECT_ID, chatId: 'editor-chat' });

		expect(mocks.attachChatToStandaloneStory).toHaveBeenCalledWith(expect.objectContaining({ id: STORY_ID }), {
			userId: OWNER_ID,
			projectId: PROJECT_ID,
		});
	});
});

async function canEdit(userId: string): Promise<boolean | undefined> {
	return (await getReferenceableStory(userId, PROJECT_ID, STORY_ID))?.canEdit;
}

async function save(change: Partial<StoryShareChange>, actor: ShareActor = OWNER) {
	await saveStoryShareSettings(await story(), actor, {
		visibility: 'specific',
		projectRole: 'viewer',
		users: [],
		groups: [],
		notify: false,
		...change,
	});
}

function ownerNotice(change: StorySharingChange) {
	return { projectId: PROJECT_ID, storyId: STORY_ID, sharerId: ADMIN.id, change };
}

function editor(id: string) {
	return { id, role: 'editor' as const };
}

function viewer(id: string) {
	return { id, role: 'viewer' as const };
}

async function rowSecurityBypass() {
	return (await getSharedStoryInfo(STORY_ID, PROJECT_ID))?.rowSecurityBypass;
}

async function shareId(): Promise<string> {
	const share = await getSharedStoryInfo(STORY_ID, PROJECT_ID);
	if (!share) {
		throw new Error('The story is not shared.');
	}
	return share.id;
}

async function story() {
	const row = await getStoryById(STORY_ID);
	if (!row) {
		throw new Error('The seeded story is missing.');
	}
	return row;
}

async function seed() {
	await db.insert(s.user).values(
		[OWNER_ID, EDITOR_ID, VIEWER_ID, GROUP_MEMBER_ID, OUTSIDER_ID, PROJECT_VIEWER_ID].map((id) => ({
			id,
			name: id,
			email: `${id}@example.com`,
		})),
	);
	await db.insert(s.project).values({ id: PROJECT_ID, name: 'Roles', type: 'local', path: '/tmp/roles' });
	await db.insert(s.projectMember).values([
		...[OWNER_ID, EDITOR_ID, VIEWER_ID, GROUP_MEMBER_ID, OUTSIDER_ID].map((userId) => ({
			projectId: PROJECT_ID,
			userId,
			role: 'user' as const,
		})),
		{ projectId: PROJECT_ID, userId: PROJECT_VIEWER_ID, role: 'viewer' as const },
	]);
	await db.insert(s.userGroup).values({ id: GROUP_ID, projectId: PROJECT_ID, name: 'Analysts' });
	await db.insert(s.userGroupMember).values({ groupId: GROUP_ID, userId: GROUP_MEMBER_ID });
	await db.insert(s.story).values({
		id: STORY_ID,
		slug: STORY_ID,
		projectId: PROJECT_ID,
		userId: OWNER_ID,
		title: 'Quarterly revenue',
	});
	await db
		.insert(s.storyVersion)
		.values({ storyId: STORY_ID, version: 1, code: '# Revenue', action: 'create', source: 'assistant' });
	await db.insert(s.story).values({
		id: OTHER_STORY_ID,
		slug: OTHER_STORY_ID,
		projectId: PROJECT_ID,
		userId: OWNER_ID,
		title: 'Other board',
	});
	await db
		.insert(s.storyVersion)
		.values({ storyId: OTHER_STORY_ID, version: 1, code: '# Other', action: 'create', source: 'assistant' });
}
