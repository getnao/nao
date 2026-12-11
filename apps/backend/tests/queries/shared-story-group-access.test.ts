import '../../src/env';

import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	addSharedStoryAllowedUsers,
	canUserAccessSharedStory,
	createSharedStory,
	getSharedStoryRecipientUserIds,
	getStoryShareAccess,
	listUserSharedStories,
	replaceSharedStoryAccess,
} from '../../src/queries/shared-story.queries';
import { canUserAccessStory, getStorySharingInfo } from '../../src/queries/story.queries';
import { failInsertsInto, failUpdatesOf } from '../helpers/in-memory-db';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const PROJECT_ID = 'group-share-project';
const STORY_ID = 'group-share-story';
const OWNER_ID = 'group-share-owner';
const SHARER_ID = 'group-share-sharer';
const GROUP_MEMBER_ID = 'group-share-member';
const DIRECT_USER_ID = 'group-share-direct';
const OUTSIDER_ID = 'group-share-outsider';
const GROUP_ID = 'group-share-analysts';

const USER_IDS = [OWNER_ID, SHARER_ID, GROUP_MEMBER_ID, DIRECT_USER_ID, OUTSIDER_ID];

describe('sharing a story with user groups', () => {
	beforeAll(async () => {
		await db.insert(s.user).values(USER_IDS.map((id) => ({ id, name: id, email: `${id}@example.com` })));
		await db.insert(s.project).values({ id: PROJECT_ID, name: 'Group Share', type: 'local', path: '/tmp/gs' });
		await db
			.insert(s.projectMember)
			.values(USER_IDS.map((userId) => ({ projectId: PROJECT_ID, userId, role: 'user' as const })));
		await db.insert(s.userGroup).values({ id: GROUP_ID, projectId: PROJECT_ID, name: 'Analysts' });
		await db.insert(s.userGroupMember).values({ groupId: GROUP_ID, userId: GROUP_MEMBER_ID });
		await db
			.insert(s.story)
			.values({ id: STORY_ID, projectId: PROJECT_ID, userId: OWNER_ID, slug: 'revenue', title: 'Revenue' });
		await db
			.insert(s.storyVersion)
			.values({ storyId: STORY_ID, version: 1, code: '# Revenue', action: 'create', source: 'user' });
	});

	beforeEach(async () => {
		await db.delete(s.sharedStory);
	});

	afterAll(() => {
		db.$client.close();
	});

	it('grants access to group members and direct users only', async () => {
		const shared = await shareWithGroupAndDirectUser();

		expect(await canUserAccessSharedStory(shared.id, GROUP_MEMBER_ID)).toBe(true);
		expect(await canUserAccessSharedStory(shared.id, DIRECT_USER_ID)).toBe(true);
		expect(await canUserAccessSharedStory(shared.id, OUTSIDER_ID)).toBe(false);
		expect(await canUserAccessStory(STORY_ID, GROUP_MEMBER_ID)).toBe(true);
		expect(await canUserAccessStory(STORY_ID, OUTSIDER_ID)).toBe(false);
	});

	it('resolves recipients from direct grants and current group membership', async () => {
		const shared = await shareWithGroupAndDirectUser();

		expect((await getSharedStoryRecipientUserIds(shared.id)).sort()).toEqual([DIRECT_USER_ID, GROUP_MEMBER_ID]);
		expect(await getStoryShareAccess(STORY_ID, PROJECT_ID)).toMatchObject({
			shareId: shared.id,
			visibility: 'specific',
			allowedUserIds: [DIRECT_USER_ID],
			allowedGroupIds: [GROUP_ID],
		});
	});

	it('follows group membership changes after the story is shared', async () => {
		const shared = await shareWithGroupAndDirectUser();

		await db.insert(s.userGroupMember).values({ groupId: GROUP_ID, userId: OUTSIDER_ID });
		expect(await canUserAccessSharedStory(shared.id, OUTSIDER_ID)).toBe(true);
		expect(await getSharedStoryRecipientUserIds(shared.id)).toContain(OUTSIDER_ID);

		await db
			.delete(s.userGroupMember)
			.where(and(eq(s.userGroupMember.groupId, GROUP_ID), eq(s.userGroupMember.userId, OUTSIDER_ID)));
		expect(await canUserAccessSharedStory(shared.id, OUTSIDER_ID)).toBe(false);
		expect(await getSharedStoryRecipientUserIds(shared.id)).not.toContain(OUTSIDER_ID);
	});

	it('lists group shares for members with user and group counts', async () => {
		await shareWithGroupAndDirectUser();

		const memberStories = await listUserSharedStories(PROJECT_ID, GROUP_MEMBER_ID);
		const outsiderStories = await listUserSharedStories(PROJECT_ID, OUTSIDER_ID);
		const sharingInfo = await getStorySharingInfo([STORY_ID]);

		expect(memberStories).toHaveLength(1);
		expect(memberStories[0]).toMatchObject({ sharedWithCount: 1, sharedWithGroupCount: 1 });
		expect(outsiderStories).toHaveLength(0);
		expect(sharingInfo.get(STORY_ID)).toMatchObject({ sharedWithCount: 1, sharedWithGroupCount: 1 });
	});

	it('returns the story owner separately from the share initiator', async () => {
		await createSharedStory(
			{ storyId: STORY_ID, projectId: PROJECT_ID, userId: SHARER_ID, visibility: 'specific' },
			{ groupIds: [GROUP_ID] },
		);

		const [story] = await listUserSharedStories(PROJECT_ID, GROUP_MEMBER_ID);

		expect(story).toMatchObject({ userId: SHARER_ID, ownerUserId: OWNER_ID });
	});

	it('clears every grant when the share becomes project-wide', async () => {
		const shared = await shareWithGroupAndDirectUser();

		await createSharedStory({ storyId: STORY_ID, projectId: PROJECT_ID, userId: OWNER_ID, visibility: 'project' });
		expect(await getStoryShareAccess(STORY_ID, PROJECT_ID)).toMatchObject({ allowedGroupIds: [] });
		expect(await getSharedStoryRecipientUserIds(shared.id)).toEqual([]);
	});

	it('keeps the previous access when saving the new one fails', async () => {
		const shared = await shareWithGroupAndDirectUser();
		const before = await getStoryShareAccess(STORY_ID, PROJECT_ID);
		onTestFinished(failInsertsInto(db, 'shared_story_access'));

		await expect(
			replaceSharedStoryAccess(
				shared.id,
				{
					visibility: 'project',
					projectRole: 'editor',
					rowSecurityBypass: null,
					users: [{ id: OUTSIDER_ID, role: 'viewer' }],
					groups: [],
				},
				{ userId: OWNER_ID, rowSecurityBypass: null },
			),
		).rejects.toThrow('disk full');

		expect(await getStoryShareAccess(STORY_ID, PROJECT_ID)).toEqual(before);
	});

	it('keeps new people off an approved share when sending it back for review fails', async () => {
		const shared = await shareWithGroupAndDirectUser();
		await db.update(s.sharedStory).set({ rowSecurityBypass: 'approved' }).where(eq(s.sharedStory.id, shared.id));
		onTestFinished(failUpdatesOf(db, 'shared_story'));

		await expect(
			addSharedStoryAllowedUsers({ id: shared.id, storyId: STORY_ID, projectId: PROJECT_ID }, [OUTSIDER_ID], {
				isAdmin: false,
			}),
		).rejects.toThrow('disk full');

		expect(await canUserAccessSharedStory(shared.id, OUTSIDER_ID)).toBe(false);
	});
});

function shareWithGroupAndDirectUser() {
	return createSharedStory(
		{ storyId: STORY_ID, projectId: PROJECT_ID, userId: OWNER_ID, visibility: 'specific' },
		{ userIds: [DIRECT_USER_ID], groupIds: [GROUP_ID] },
	);
}
