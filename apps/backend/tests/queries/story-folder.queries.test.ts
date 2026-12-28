import '../../src/env';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	getSharedStoryGuest,
	getSharedStoryInfo,
	getStoryShareAccess,
	listUserSharedStories,
	replaceSharedStoryGuests,
} from '../../src/queries/shared-story.queries';
import { canUserAccessStory } from '../../src/queries/story.queries';
import { getByStoryId } from '../../src/queries/story-delivery.queries';
import type { FolderAudience, FolderViewer } from '../../src/queries/story-folder.queries';
import {
	ArchivedFolderError,
	archiveFolders,
	createFolder,
	deleteFolderMovingContentsToParent,
	ensurePrivateRoot,
	getStoryFolderItem,
	listFolderTree,
	listGroupFolderIds,
	moveFolder,
	moveStoryToFolder,
	resolveFolderAudience,
	setGroupTeamFolders,
	TeamFolderError,
	unarchiveFolders,
	withProjectFolderLock,
} from '../../src/queries/story-folder.queries';
import { getStoryPublicLinkToken } from '../../src/queries/story-public-link.queries';
import { failInsertsInto } from '../helpers/in-memory-db';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const PROJECT_ID = 'team-folder-project';
const STORY_ID = 'team-folder-story';
const OWNER_ID = 'team-folder-owner';
const MEMBER_ID = 'team-folder-member';
const OUTSIDER_ID = 'team-folder-outsider';
const ADMIN_ID = 'team-folder-admin';
const GROUP_ID = 'team-folder-sales';

const USER_IDS = [OWNER_ID, MEMBER_ID, OUTSIDER_ID, ADMIN_ID];
const OWNER_PLACEMENT = { storyOwnerId: OWNER_ID, projectId: PROJECT_ID };

describe('team folders', () => {
	beforeAll(async () => {
		await db.insert(s.user).values(USER_IDS.map((id) => ({ id, name: id, email: `${id}@example.com` })));
		await db.insert(s.project).values({ id: PROJECT_ID, name: 'Team folders', type: 'local', path: '/tmp/tf' });
		await db.insert(s.projectMember).values(
			USER_IDS.map((userId) => ({
				projectId: PROJECT_ID,
				userId,
				role: userId === ADMIN_ID ? ('admin' as const) : ('user' as const),
			})),
		);
		await db.insert(s.userGroup).values({ id: GROUP_ID, projectId: PROJECT_ID, name: 'Sales' });
		await db.insert(s.userGroupMember).values({ groupId: GROUP_ID, userId: MEMBER_ID });
		await db
			.insert(s.story)
			.values({ id: STORY_ID, projectId: PROJECT_ID, userId: OWNER_ID, slug: 'pipeline', title: 'Pipeline' });
		await db
			.insert(s.storyVersion)
			.values({ storyId: STORY_ID, version: 1, code: '# Pipeline', action: 'create', source: 'user' });
	});

	beforeEach(async () => {
		await db.delete(s.storyDelivery);
		await db.delete(s.storyPublicLink);
		await db.delete(s.activity);
		await db.delete(s.sharedStory);
		await db.delete(s.storyFolderItem);
		await db.delete(s.storyFolder);
		await db.update(s.story).set({ archivedAt: null });
	});

	afterAll(() => {
		db.$client.close();
	});

	it('shows a team folder and its subfolders only to its groups and admins, like its stories', async () => {
		const sales = await createFolder({
			ownerId: OWNER_ID,
			projectId: PROJECT_ID,
			name: 'Sales',
			groupIds: [GROUP_ID],
		});
		await createFolder({ ownerId: MEMBER_ID, projectId: PROJECT_ID, name: 'EMEA', parentId: sales.id });

		expect(await visibleFolderNames(viewerOf(MEMBER_ID, [GROUP_ID]))).toEqual(['EMEA', 'Sales']);
		expect(await visibleFolderNames(viewerOf(ADMIN_ID, [], true))).toEqual(['EMEA', 'Sales']);
		expect(await visibleFolderNames(viewerOf(OWNER_ID))).toEqual([]);
		expect(await visibleFolderNames(viewerOf(OUTSIDER_ID))).toEqual([]);
	});

	it('gives the stories of a deleted team folder back to their owners and keeps its subfolders for its groups', async () => {
		const sales = await createFolder({
			ownerId: OWNER_ID,
			projectId: PROJECT_ID,
			name: 'Sales',
			groupIds: [GROUP_ID],
		});
		await createFolder({ ownerId: OWNER_ID, projectId: PROJECT_ID, name: 'EMEA', parentId: sales.id });
		const privateRoot = await ensurePrivateRoot(OWNER_ID, PROJECT_ID);
		await moveStoryToFolder(STORY_ID, sales.id, { storyOwnerId: OWNER_ID, projectId: PROJECT_ID });
		await db.insert(s.storyDelivery).values({
			storyId: STORY_ID,
			projectId: PROJECT_ID,
			enabled: true,
			channels: ['email'],
			recipientMode: 'all',
			recipientUserIds: [],
		});

		await deleteFolderMovingContentsToParent(sales.id);

		expect(await getStoryFolderItem(STORY_ID)).toEqual({ folderId: privateRoot });
		expect(await getStoryShareAccess(STORY_ID, PROJECT_ID)).toBeNull();
		expect(await getByStoryId(STORY_ID)).toMatchObject({ enabled: false, recipientMode: 'specific' });
		expect(await visibleFolderNames(viewerOf(MEMBER_ID, [GROUP_ID]))).toEqual(['EMEA']);
		expect(await visibleFolderNames(viewerOf(OUTSIDER_ID))).toEqual([]);
	});

	it.each([
		{ isAdmin: false, before: 'approved', pendingReviewStoryIds: [STORY_ID], afterWiderMove: 'pending' },
		{ isAdmin: true, before: 'approved', pendingReviewStoryIds: [], afterWiderMove: 'approved' },
		{ isAdmin: true, before: 'pending', pendingReviewStoryIds: [STORY_ID], afterWiderMove: 'pending' },
	] as const)(
		"asks an admin again for the owner's row-level data rights only when a move reaches new people (admin: $isAdmin, $before)",
		async ({ isAdmin, before, pendingReviewStoryIds, afterWiderMove }) => {
			const open = await createFolder({ ownerId: OWNER_ID, projectId: PROJECT_ID, name: 'Open' });
			const sales = await createFolder({
				ownerId: OWNER_ID,
				projectId: PROJECT_ID,
				name: 'Sales',
				groupIds: [GROUP_ID],
			});
			const options = { storyOwnerId: OWNER_ID, projectId: PROJECT_ID, actor: { id: OWNER_ID, isAdmin } };
			await moveStoryToFolder(STORY_ID, open.id, options);
			await db.update(s.sharedStory).set({ rowSecurityBypass: before });

			expect(await moveStoryToFolder(STORY_ID, sales.id, options)).toEqual([]);
			expect(await rowSecurityBypass()).toBe(before);

			expect(await moveStoryToFolder(STORY_ID, open.id, options)).toEqual(pendingReviewStoryIds);
			expect(await rowSecurityBypass()).toBe(afterWiderMove);
		},
	);

	it('keeps an archived team folder with its group when the group saves its folders', async () => {
		const sales = await createFolder({
			ownerId: OWNER_ID,
			projectId: PROJECT_ID,
			name: 'Sales',
			groupIds: [GROUP_ID],
		});
		await archiveFolders(PROJECT_ID, [sales.id]);

		await setGroupTeamFolders(PROJECT_ID, GROUP_ID, [], { id: ADMIN_ID, isAdmin: true });
		await unarchiveFolders(OWNER_ID, PROJECT_ID, [sales.id]);

		expect(await visibleFolderNames(viewerOf(OUTSIDER_ID))).toEqual([]);
	});

	it('keeps the groups of an archived team folder on a subfolder restored on its own', async () => {
		const sales = await createFolder({
			ownerId: OWNER_ID,
			projectId: PROJECT_ID,
			name: 'Sales',
			groupIds: [GROUP_ID],
		});
		const emea = await createFolder({ ownerId: OWNER_ID, projectId: PROJECT_ID, name: 'EMEA', parentId: sales.id });
		await archiveFolders(PROJECT_ID, [sales.id]);

		await unarchiveFolders(OWNER_ID, PROJECT_ID, [emea.id]);

		expect(await visibleFolderNames(viewerOf(MEMBER_ID, [GROUP_ID]))).toEqual(['EMEA']);
		expect(await visibleFolderNames(viewerOf(OUTSIDER_ID))).toEqual([]);
	});

	it("shares a story with the folder's groups while it is filed there", async () => {
		const sales = await createFolder({
			ownerId: OWNER_ID,
			projectId: PROJECT_ID,
			name: 'Sales',
			groupIds: [GROUP_ID],
		});
		const privateRoot = await ensurePrivateRoot(OWNER_ID, PROJECT_ID);
		const placement = { storyOwnerId: OWNER_ID, projectId: PROJECT_ID };

		await moveStoryToFolder(STORY_ID, sales.id, placement);
		expect(await getStoryShareAccess(STORY_ID, PROJECT_ID)).toMatchObject({
			visibility: 'specific',
			allowedGroupIds: [GROUP_ID],
		});

		await moveStoryToFolder(STORY_ID, null, placement);
		expect(await getStoryShareAccess(STORY_ID, PROJECT_ID)).toMatchObject({ visibility: 'project' });

		await moveStoryToFolder(STORY_ID, privateRoot, placement);
		expect(await getStoryShareAccess(STORY_ID, PROJECT_ID)).toBeNull();
	});

	it.each([
		{ from: 'the open folders', groupIds: undefined },
		{ from: 'a team folder', groupIds: [GROUP_ID] },
	])('keeps the guests of a story moved from $from into a private folder', async ({ groupIds }) => {
		const source = groupIds
			? (await createFolder({ ownerId: OWNER_ID, projectId: PROJECT_ID, name: 'Sales', groupIds })).id
			: null;
		const placement = { storyOwnerId: OWNER_ID, projectId: PROJECT_ID };
		await moveStoryToFolder(STORY_ID, source, placement);
		const [share] = await db.select().from(s.sharedStory).where(eq(s.sharedStory.storyId, STORY_ID));
		const [guest] = await replaceSharedStoryGuests(share.id, ['ada@example.com'], OWNER_ID);
		await turnOnPublicLink();

		await moveStoryToFolder(STORY_ID, await ensurePrivateRoot(OWNER_ID, PROJECT_ID), placement);

		expect(await getStoryShareAccess(STORY_ID, PROJECT_ID)).toMatchObject({
			visibility: 'specific',
			allowedUserIds: [],
			allowedGroupIds: [],
		});
		expect(await getSharedStoryGuest(guest.id)).toMatchObject({ email: 'ada@example.com' });
		expect(await canUserAccessStory(STORY_ID, MEMBER_ID)).toBe(false);
		expect(await getStoryPublicLinkToken(STORY_ID)).toBe('public-token');
	});

	it.each([
		{ from: 'the open folders', groupIds: undefined },
		{ from: 'a team folder', groupIds: [GROUP_ID] },
	])('turns off the public link of a story moved from $from into a private folder', async ({ groupIds }) => {
		const source = groupIds
			? (await createFolder({ ownerId: OWNER_ID, projectId: PROJECT_ID, name: 'Sales', groupIds })).id
			: null;
		const placement = { storyOwnerId: OWNER_ID, projectId: PROJECT_ID };
		await moveStoryToFolder(STORY_ID, source, placement);
		await turnOnPublicLink();

		await moveStoryToFolder(STORY_ID, await ensurePrivateRoot(OWNER_ID, PROJECT_ID), placement);

		expect(await getStoryPublicLinkToken(STORY_ID)).toBeNull();
		expect(
			await db
				.select({ userId: s.activity.userId, storyId: s.activity.storyId })
				.from(s.activity)
				.where(eq(s.activity.type, 'story.public_link_disabled')),
		).toEqual([{ userId: OWNER_ID, storyId: STORY_ID }]);
	});

	it('lists the stories of an archived team folder only to its groups and admins', async () => {
		const sales = await createFolder({
			ownerId: OWNER_ID,
			projectId: PROJECT_ID,
			name: 'Sales',
			groupIds: [GROUP_ID],
		});
		await moveStoryToFolder(STORY_ID, sales.id, { storyOwnerId: OWNER_ID, projectId: PROJECT_ID });

		await archiveFolders(PROJECT_ID, [sales.id]);

		expect(await archivedSharedStoryIds(MEMBER_ID)).toEqual([STORY_ID]);
		expect(await archivedSharedStoryIds(ADMIN_ID)).toEqual([STORY_ID]);
		expect(await archivedSharedStoryIds(OUTSIDER_ID)).toEqual([]);
	});

	it.each([
		{
			change: 'a move',
			run: (folderId: string, assertAllowed: () => Promise<void>) =>
				moveStoryToFolder(STORY_ID, folderId, { storyOwnerId: OWNER_ID, projectId: PROJECT_ID, assertAllowed }),
		},
		{
			change: 'an archive',
			run: (folderId: string, assertAllowed: () => Promise<void>) =>
				archiveFolders(PROJECT_ID, [folderId], assertAllowed),
		},
	])(
		"checks $change against the folder's audience left by a change still running when it started",
		async ({ run }) => {
			const sales = await createFolder({
				ownerId: OWNER_ID,
				projectId: PROJECT_ID,
				name: 'Sales',
				groupIds: [GROUP_ID],
			});
			const checkedAudiences: FolderAudience[] = [];
			let removeGroup!: () => void;
			const adminChange = withProjectFolderLock(PROJECT_ID, async () => {
				await new Promise<void>((resolve) => {
					removeGroup = resolve;
				});
				await db.delete(s.storyFolderGroup).where(eq(s.storyFolderGroup.folderId, sales.id));
			});

			const change = run(sales.id, async () => {
				checkedAudiences.push(await resolveFolderAudience(sales.id));
			});
			await new Promise((resolve) => setTimeout(resolve, 0));
			removeGroup();
			await Promise.all([adminChange, change]);

			expect(checkedAudiences).toEqual([{ kind: 'project' }]);
		},
	);

	it.each([
		{
			case: 'keeps the recipients still reached, admins included',
			recipientUserIds: [MEMBER_ID, ADMIN_ID, OUTSIDER_ID],
			expected: { enabled: true, recipientUserIds: [MEMBER_ID, ADMIN_ID] },
		},
		{
			case: 'turns off when none is left',
			recipientUserIds: [OUTSIDER_ID],
			expected: { enabled: false, recipientUserIds: [] },
		},
	])('delivery of a story entering a team folder $case', async ({ recipientUserIds, expected }) => {
		const sales = await createFolder({
			ownerId: OWNER_ID,
			projectId: PROJECT_ID,
			name: 'Sales',
			groupIds: [GROUP_ID],
		});
		const placement = { storyOwnerId: OWNER_ID, projectId: PROJECT_ID };
		await moveStoryToFolder(STORY_ID, null, placement);
		await db.insert(s.storyDelivery).values({
			storyId: STORY_ID,
			projectId: PROJECT_ID,
			enabled: true,
			channels: ['email'],
			recipientMode: 'specific',
			recipientUserIds,
		});

		await moveStoryToFolder(STORY_ID, sales.id, placement);

		expect(await getByStoryId(STORY_ID)).toMatchObject(expected);
	});

	it('lets admins outside its groups open the stories of a team folder, and only while they are filed there', async () => {
		const sales = await createFolder({
			ownerId: OWNER_ID,
			projectId: PROJECT_ID,
			name: 'Sales',
			groupIds: [GROUP_ID],
		});
		const emea = await createFolder({ ownerId: OWNER_ID, projectId: PROJECT_ID, name: 'EMEA', parentId: sales.id });
		const privateRoot = await ensurePrivateRoot(OWNER_ID, PROJECT_ID);
		const placement = { storyOwnerId: OWNER_ID, projectId: PROJECT_ID };

		await moveStoryToFolder(STORY_ID, emea.id, placement);
		expect(await canUserAccessStory(STORY_ID, ADMIN_ID)).toBe(true);
		expect(await canUserAccessStory(STORY_ID, OUTSIDER_ID)).toBe(false);

		await moveStoryToFolder(STORY_ID, privateRoot, placement);
		expect(await canUserAccessStory(STORY_ID, ADMIN_ID)).toBe(false);
	});

	it.each([
		{
			change: 'create',
			run: (parentId: string) =>
				createFolder({ ownerId: OWNER_ID, projectId: PROJECT_ID, name: 'EMEA', parentId }),
		},
		{
			change: 'move',
			run: async (parentId: string) => {
				const emea = await createFolder({ ownerId: OWNER_ID, projectId: PROJECT_ID, name: 'EMEA' });
				await moveFolder({ id: OWNER_ID, isAdmin: false }, PROJECT_ID, emea.id, parentId);
			},
		},
	])('refuses to $change a folder into a team folder archived while waiting', async ({ run }) => {
		const sales = await createFolder({
			ownerId: OWNER_ID,
			projectId: PROJECT_ID,
			name: 'Sales',
			groupIds: [GROUP_ID],
		});
		let archive!: () => void;
		const adminArchive = withProjectFolderLock(PROJECT_ID, async () => {
			await new Promise<void>((resolve) => {
				archive = resolve;
			});
			await db.update(s.storyFolder).set({ archivedAt: new Date() }).where(eq(s.storyFolder.id, sales.id));
		});

		const change = expect(run(sales.id)).rejects.toThrow(ArchivedFolderError);
		await new Promise((resolve) => setTimeout(resolve, 0));
		archive();

		await Promise.all([adminArchive, change]);
	});

	it('refuses to nest team folders, even when both are added at once', async () => {
		const parent = await createFolder({ ownerId: OWNER_ID, projectId: PROJECT_ID, name: 'Parent' });
		const child = await createFolder({
			ownerId: OWNER_ID,
			projectId: PROJECT_ID,
			name: 'Child',
			parentId: parent.id,
		});

		await expect(
			setGroupTeamFolders(PROJECT_ID, GROUP_ID, [parent.id, child.id], { id: ADMIN_ID, isAdmin: true }),
		).rejects.toThrow(TeamFolderError);
	});

	it('refuses to move a folder holding a team folder out of the open folders, and the team folder keeps its groups', async () => {
		const parent = await createFolder({ ownerId: OWNER_ID, projectId: PROJECT_ID, name: 'Parent' });
		await createFolder({
			ownerId: OWNER_ID,
			projectId: PROJECT_ID,
			name: 'Sales',
			parentId: parent.id,
			groupIds: [GROUP_ID],
		});
		const privateRoot = await ensurePrivateRoot(MEMBER_ID, PROJECT_ID);

		await expect(moveFolder({ id: MEMBER_ID, isAdmin: false }, PROJECT_ID, parent.id, privateRoot)).rejects.toThrow(
			'contains a team folder',
		);
		expect(await visibleFolderNames(viewerOf(OUTSIDER_ID))).toEqual(['Parent']);
	});

	it.each([
		{
			action: 'filing a story in a team folder',
			arrange: async () => {
				const sales = await createFolder({
					ownerId: OWNER_ID,
					projectId: PROJECT_ID,
					name: 'Sales',
					groupIds: [GROUP_ID],
				});
				await moveStoryToFolder(STORY_ID, await ensurePrivateRoot(OWNER_ID, PROJECT_ID), OWNER_PLACEMENT);
				return () => moveStoryToFolder(STORY_ID, sales.id, OWNER_PLACEMENT);
			},
		},
		{
			action: "making a story's folder a team folder",
			arrange: async () => {
				const pipeline = await createFolder({ ownerId: OWNER_ID, projectId: PROJECT_ID, name: 'Pipeline' });
				await moveStoryToFolder(STORY_ID, pipeline.id, OWNER_PLACEMENT);
				return () => setGroupTeamFolders(PROJECT_ID, GROUP_ID, [pipeline.id], ADMIN_ID);
			},
		},
	])('leaves folders and shares as they were when $action fails partway', async ({ arrange }) => {
		const act = await arrange();
		const before = await folderAndShareState();
		onTestFinished(failInsertsInto(db, 'shared_story_group_access'));

		await expect(act()).rejects.toThrow('disk full');

		expect(await folderAndShareState()).toEqual(before);
	});
});

async function visibleFolderNames(viewer: FolderViewer): Promise<string[]> {
	return (await listFolderTree(viewer, PROJECT_ID))
		.filter((folder) => !folder.systemType)
		.map((folder) => folder.name);
}

async function folderAndShareState() {
	return {
		folderItem: await getStoryFolderItem(STORY_ID),
		share: await getStoryShareAccess(STORY_ID, PROJECT_ID),
		teamFolderIds: await listGroupFolderIds(GROUP_ID),
	};
}

async function rowSecurityBypass() {
	return (await getSharedStoryInfo(STORY_ID, PROJECT_ID))?.rowSecurityBypass;
}

async function turnOnPublicLink(): Promise<void> {
	await db
		.insert(s.storyPublicLink)
		.values({ storyId: STORY_ID, projectId: PROJECT_ID, token: 'public-token', createdByUserId: ADMIN_ID });
}

async function archivedSharedStoryIds(userId: string): Promise<string[]> {
	return (await listUserSharedStories(PROJECT_ID, userId, { archived: true })).map((story) => story.storyId);
}

function viewerOf(userId: string, groupIds: string[] = [], isAdmin = false): FolderViewer {
	return { userId, isAdmin, isViewer: false, groupIds: new Set(groupIds) };
}
