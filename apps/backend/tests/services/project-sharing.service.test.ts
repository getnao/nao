import '../../src/env';

import {
	DEFAULT_GROUP_SHARE_TARGETS,
	DEFAULT_TOOL_CALL_DENSITY_POLICY,
	type GroupShareTargets,
	type ProjectSharingPermission,
	serializeUserGroupConfig,
} from '@nao/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { deleteProjectWideAutomationShares } from '../../src/queries/automation-share.queries';
import {
	getSharedStoryGuest,
	getStoryShareAccess,
	replaceSharedStoryGuests,
} from '../../src/queries/shared-story.queries';
import {
	assertCanShareToProject,
	assertCanShareWith,
	getShareAudience,
	listShareableGroups,
	listShareableMembers,
	previewProjectWideShareRevocation,
	revokeUnauthorizedProjectWideShares,
} from '../../src/services/project-sharing.service';

const mocks = vi.hoisted(() => ({ ensureStoryPrivate: vi.fn(), teardownStoryDelivery: vi.fn() }));

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});
vi.mock('../../src/services/license.service', () => ({
	hasFeature: vi.fn(async () => true),
	LICENSE_FEATURES: { userGroups: 'user-groups' },
}));
vi.mock('../../src/queries/story-folder.queries', () => ({ ensureStoryPrivate: mocks.ensureStoryPrivate }));
vi.mock('../../src/services/story-delivery.service', () => ({ teardownStoryDelivery: mocks.teardownStoryDelivery }));

const PROJECT_ID = 'sharing-project';
const ALL_USERS_ID = 'sharing-all-users';
const CLIENT_A_ID = 'sharing-client-a';
const CLIENT_B_ID = 'sharing-client-b';
const ADMIN_ID = 'sharing-admin';
const ALICE_ID = 'sharing-alice';
const BOB_ID = 'sharing-bob';
const CAROL_ID = 'sharing-carol';
const DAVE_ID = 'sharing-dave';
const OUTSIDER_ID = 'sharing-outsider';

const MEMBERS = [
	{ userId: ADMIN_ID, role: 'admin' as const },
	{ userId: ALICE_ID, role: 'user' as const },
	{ userId: BOB_ID, role: 'user' as const },
	{ userId: CAROL_ID, role: 'user' as const },
	{ userId: DAVE_ID, role: 'user' as const },
];

const UNRESTRICTED_AUDIENCE = {
	canShareToProject: true,
	memberIds: new Set(MEMBERS.map(({ userId }) => userId)),
	groupIds: new Set([CLIENT_A_ID, CLIENT_B_ID]),
};

describe('project sharing permission', () => {
	beforeAll(async () => {
		await db.insert(s.user).values(
			[...MEMBERS.map(({ userId }) => userId), OUTSIDER_ID].map((id) => ({
				id,
				name: id,
				email: `${id}@x.io`,
			})),
		);
		await db.insert(s.project).values({ id: PROJECT_ID, name: 'Sharing', type: 'local', path: '/tmp/sharing' });
		await db.insert(s.projectMember).values(MEMBERS.map((member) => ({ projectId: PROJECT_ID, ...member })));
		await db.insert(s.userGroup).values([
			{ id: ALL_USERS_ID, projectId: PROJECT_ID, name: 'All Users', isDefault: true },
			{ id: CLIENT_A_ID, projectId: PROJECT_ID, name: 'Client A' },
			{ id: CLIENT_B_ID, projectId: PROJECT_ID, name: 'Client B' },
		]);
		await db.insert(s.userGroupMember).values([
			{ groupId: CLIENT_A_ID, userId: ALICE_ID },
			{ groupId: CLIENT_A_ID, userId: BOB_ID },
			{ groupId: CLIENT_B_ID, userId: CAROL_ID },
		]);
	});

	beforeEach(async () => {
		vi.clearAllMocks();
		await db.delete(s.sharedChat);
		await db.delete(s.storyPublicLink);
		await db.delete(s.sharedStory);
		await db.delete(s.automation);
		await setProjectSharing(ALL_USERS_ID, 'inherit');
		await setProjectSharing(CLIENT_A_ID, 'inherit');
		await setProjectSharing(CLIENT_B_ID, 'inherit');
	});

	afterAll(() => {
		db.$client.close();
	});

	it('lets everyone share with the entire project by default', async () => {
		for (const { userId } of MEMBERS) {
			expect(await getShareAudience(PROJECT_ID, userId)).toEqual(UNRESTRICTED_AUDIENCE);
		}
	});

	it('only lets unrestricted members share with users who have access to the project', async () => {
		await expect(assertCanShareWith(PROJECT_ID, CAROL_ID, { userIds: [OUTSIDER_ID] })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		expect((await listShareableMembers(PROJECT_ID, CAROL_ID)).map((member) => member.id)).not.toContain(
			OUTSIDER_ID,
		);
	});

	it('limits members of a blocked group to their groups and those groups members', async () => {
		await setProjectSharing(CLIENT_A_ID, 'blocked');

		expect(await getShareAudience(PROJECT_ID, ALICE_ID)).toEqual({
			canShareToProject: false,
			memberIds: new Set([ALICE_ID, BOB_ID]),
			groupIds: new Set([CLIENT_A_ID]),
		});
		expect(await getShareAudience(PROJECT_ID, CAROL_ID)).toEqual(UNRESTRICTED_AUDIENCE);
		expect((await listShareableMembers(PROJECT_ID, ALICE_ID)).map((member) => member.id).sort()).toEqual(
			[ALICE_ID, BOB_ID].sort(),
		);
		expect(await listShareableGroups(PROJECT_ID, ALICE_ID)).toEqual([
			{ id: CLIENT_A_ID, name: 'Client A', memberCount: 2 },
		]);
		await expect(assertCanShareToProject(PROJECT_ID, ALICE_ID)).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(
			assertCanShareWith(PROJECT_ID, ALICE_ID, { userIds: [BOB_ID], groupIds: [CLIENT_A_ID] }),
		).resolves.toBeUndefined();
		await expect(assertCanShareWith(PROJECT_ID, ALICE_ID, { userIds: [CAROL_ID] })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		await expect(assertCanShareWith(PROJECT_ID, ALICE_ID, { groupIds: [CLIENT_B_ID] })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
	});

	it('applies the All Users default unless a group explicitly allows sharing', async () => {
		await setProjectSharing(ALL_USERS_ID, 'blocked');
		await setProjectSharing(CLIENT_B_ID, 'allowed');

		expect(await getShareAudience(PROJECT_ID, CAROL_ID)).toEqual(UNRESTRICTED_AUDIENCE);
		expect(await getShareAudience(PROJECT_ID, ALICE_ID)).toMatchObject({ canShareToProject: false });
		expect(await getShareAudience(PROJECT_ID, DAVE_ID)).toEqual({
			canShareToProject: false,
			memberIds: new Set([DAVE_ID]),
			groupIds: new Set(),
		});
	});

	it('lets members of a restricted group share with the other groups it targets', async () => {
		await setProjectSharing(CLIENT_A_ID, 'blocked', { includeOwnGroup: true, groupIds: [CLIENT_B_ID] });

		expect(await getShareAudience(PROJECT_ID, ALICE_ID)).toEqual({
			canShareToProject: false,
			memberIds: new Set([ALICE_ID, BOB_ID, CAROL_ID]),
			groupIds: new Set([CLIENT_A_ID, CLIENT_B_ID]),
		});
	});

	it('lets members of a restricted group share exclusively with other groups', async () => {
		await setProjectSharing(CLIENT_A_ID, 'blocked', { includeOwnGroup: false, groupIds: [CLIENT_B_ID] });

		expect(await getShareAudience(PROJECT_ID, ALICE_ID)).toEqual({
			canShareToProject: false,
			memberIds: new Set([ALICE_ID, CAROL_ID]),
			groupIds: new Set([CLIENT_B_ID]),
		});
		await expect(assertCanShareWith(PROJECT_ID, ALICE_ID, { groupIds: [CLIENT_A_ID] })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		await expect(assertCanShareWith(PROJECT_ID, ALICE_ID, { userIds: [BOB_ID] })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		await expect(assertCanShareWith(PROJECT_ID, ALICE_ID, { groupIds: [CLIENT_B_ID] })).resolves.toBeUndefined();
	});

	it('ignores share targets that are not custom groups of the project', async () => {
		await setProjectSharing(CLIENT_A_ID, 'blocked', {
			includeOwnGroup: false,
			groupIds: [ALL_USERS_ID, 'deleted-group'],
		});

		expect(await getShareAudience(PROJECT_ID, ALICE_ID)).toEqual({
			canShareToProject: false,
			memberIds: new Set([ALICE_ID]),
			groupIds: new Set(),
		});
	});

	it('always lets admins share with the entire project', async () => {
		await setProjectSharing(ALL_USERS_ID, 'blocked');

		await expect(assertCanShareToProject(PROJECT_ID, ADMIN_ID)).resolves.toBeUndefined();
	});

	it('previews and unshares only project-wide content of members who lost the permission', async () => {
		const aliceProjectChat = await shareChat('alice-project-chat', ALICE_ID, 'project');
		const aliceSpecificChat = await shareChat('alice-specific-chat', ALICE_ID, 'specific');
		const carolProjectChat = await shareChat('carol-project-chat', CAROL_ID, 'project');
		await shareStory('alice-story', ALICE_ID);
		await shareStory('admin-story', ADMIN_ID);
		await shareAutomationWithProject('alice-automation', ALICE_ID);
		await shareAutomationWithProject('admin-automation', ADMIN_ID);
		await turnOnPublicLinks(['alice-story', 'admin-story']);

		expect(await previewProjectWideShareRevocation(PROJECT_ID, CLIENT_A_ID, 'blocked')).toEqual({
			chatCount: 1,
			storyCount: 1,
			automationCount: 1,
		});
		expect(await listSharedChatIds()).toHaveLength(3);

		await setProjectSharing(CLIENT_A_ID, 'blocked');
		await revokeUnauthorizedProjectWideShares(PROJECT_ID);

		expect(await listSharedChatIds()).toEqual(expect.arrayContaining([aliceSpecificChat, carolProjectChat]));
		expect(await listSharedChatIds()).not.toContain(aliceProjectChat);
		expect(await listSharedStoryIds()).toEqual(['admin-story']);
		expect(await listSharedAutomationIds()).toEqual(['admin-automation']);
		expect(mocks.ensureStoryPrivate).toHaveBeenCalledWith('alice-story', {
			storyOwnerId: ALICE_ID,
			projectId: PROJECT_ID,
		});
		expect(mocks.teardownStoryDelivery).toHaveBeenCalledWith('alice-story');
		expect(await listPublicLinkStoryIds()).toEqual(['admin-story']);
	});

	it('keeps the specific shares an automation got after the revocation was planned', async () => {
		await db.insert(s.automation).values({
			id: 'specific-automation',
			projectId: PROJECT_ID,
			userId: ALICE_ID,
			title: 'Specific',
			prompt: 'Run',
		});
		await db
			.insert(s.automationShare)
			.values({ automationId: 'specific-automation', userId: CAROL_ID, role: 'viewer' });

		await deleteProjectWideAutomationShares(['specific-automation']);

		expect(await listSharedAutomationIds()).toContain('specific-automation');
	});

	it('keeps a story share that was limited to specific people after being listed for revocation', async () => {
		await shareStory('alice-story', ALICE_ID);
		await setProjectSharing(CLIENT_A_ID, 'blocked');
		mocks.teardownStoryDelivery.mockImplementationOnce(async () => {
			await db
				.update(s.sharedStory)
				.set({ visibility: 'specific' })
				.where(eq(s.sharedStory.storyId, 'alice-story'));
		});

		await revokeUnauthorizedProjectWideShares(PROJECT_ID);

		expect(await listSharedStoryIds()).toEqual(['alice-story']);
		expect(mocks.ensureStoryPrivate).not.toHaveBeenCalled();
	});

	it('narrows a revoked project-wide story share to the guests it holds', async () => {
		await shareStory('alice-story', ALICE_ID);
		const [share] = await db.select().from(s.sharedStory).where(eq(s.sharedStory.storyId, 'alice-story'));
		const [guest] = await replaceSharedStoryGuests(share.id, ['client@example.com'], ALICE_ID);
		await turnOnPublicLinks(['alice-story']);
		await setProjectSharing(CLIENT_A_ID, 'blocked');

		await revokeUnauthorizedProjectWideShares(PROJECT_ID);

		expect(await getStoryShareAccess('alice-story', PROJECT_ID)).toMatchObject({ visibility: 'specific' });
		expect(await getSharedStoryGuest(guest.id)).toMatchObject({ email: 'client@example.com' });
		expect(mocks.ensureStoryPrivate).toHaveBeenCalledOnce();
		expect(await listPublicLinkStoryIds()).toEqual(['alice-story']);
	});
});

async function setProjectSharing(
	groupId: string,
	projectSharing: ProjectSharingPermission,
	shareTargets: GroupShareTargets = DEFAULT_GROUP_SHARE_TARGETS,
) {
	await db
		.update(s.userGroup)
		.set({
			featureGrants: serializeUserGroupConfig(
				[],
				DEFAULT_TOOL_CALL_DENSITY_POLICY,
				projectSharing,
				false,
				[],
				shareTargets,
			),
		})
		.where(eq(s.userGroup.id, groupId));
}

async function shareChat(chatId: string, userId: string, visibility: 'project' | 'specific') {
	await db.insert(s.chat).values({ id: chatId, userId, projectId: PROJECT_ID }).onConflictDoNothing();
	const [share] = await db.insert(s.sharedChat).values({ chatId, visibility }).returning();
	return share.id;
}

async function shareStory(storyId: string, userId: string) {
	await db
		.insert(s.story)
		.values({ id: storyId, projectId: PROJECT_ID, userId, slug: storyId, title: storyId })
		.onConflictDoNothing();
	await db.insert(s.sharedStory).values({ storyId, projectId: PROJECT_ID, userId, visibility: 'project' });
}

async function listSharedChatIds() {
	return (await db.select({ id: s.sharedChat.id }).from(s.sharedChat)).map((row) => row.id);
}

async function listSharedStoryIds() {
	return (await db.select({ storyId: s.sharedStory.storyId }).from(s.sharedStory)).map((row) => row.storyId);
}

async function turnOnPublicLinks(storyIds: string[]) {
	await db
		.insert(s.storyPublicLink)
		.values(storyIds.map((storyId) => ({ storyId, projectId: PROJECT_ID, token: `${storyId}-token` })));
}

async function listPublicLinkStoryIds() {
	return (await db.select({ storyId: s.storyPublicLink.storyId }).from(s.storyPublicLink)).map((row) => row.storyId);
}

async function shareAutomationWithProject(id: string, ownerId: string): Promise<void> {
	await db.insert(s.automation).values({ id, projectId: PROJECT_ID, userId: ownerId, title: id, prompt: 'Run' });
	await db.insert(s.automationShare).values({ automationId: id, userId: null, groupId: null, role: 'viewer' });
}

async function listSharedAutomationIds(): Promise<string[]> {
	const rows = await db.selectDistinct({ id: s.automationShare.automationId }).from(s.automationShare);
	return rows.map((row) => row.id);
}
