import { extractQueryIds } from '@nao/shared/story-segments';
import { SHARE_ROLES, type ShareRole, type StoryFormat } from '@nao/shared/types';
import {
	aliasedTable,
	and,
	type AnyColumn,
	count,
	countDistinct,
	desc,
	eq,
	inArray,
	isNotNull,
	isNull,
	max,
	notInArray,
	or,
	type SQL,
	sql,
} from 'drizzle-orm';

import s, { type DBSharedStory } from '../db/abstractSchema';
import { db, type DBExecutor, type DBTransaction } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';
import { lockForNoKeyUpdate } from '../db/lock-for-update';
import { rows, runStepsInTransaction, type Steps, write } from '../db/query-steps';
import { databaseNow, databaseTimeIn } from './database-time';
import * as executeSqlQueries from './execute-sql.queries';
import { listLockedUserGroupIds, listLockedUserGroupIdsOfMember } from './locked-user-groups';
import { turnOffStoryPublicLinksSteps } from './story-public-link.queries';

const storyCertifier = aliasedTable(s.user, 'story_certifier');

export type SharedStoryWithLatest = DBSharedStory & {
	updatedAt: Date;
	authorName: string;
	ownerUserId: string;
	chatId: string | null;
	slug: string;
	title: string;
	format: StoryFormat;
	code: string;
	storyVersionId: string;
	version: number;
	isLive: boolean;
	certifiedAt: Date | null;
	certifiedByName: string | null;
	sharedWithCount: number;
	sharedWithGroupCount: number;
};

export type ShareRecipients = {
	userIds: string[];
	groupIds: string[];
};

export async function createSharedStory(
	data: Pick<DBSharedStory, 'storyId' | 'projectId' | 'userId' | 'visibility'>,
	recipients?: Partial<ShareRecipients>,
	options?: { pinned?: boolean },
): Promise<DBSharedStory> {
	const pinned = options?.pinned === true;

	const [existing] = await db
		.select()
		.from(s.sharedStory)
		.where(and(eq(s.sharedStory.projectId, data.projectId), eq(s.sharedStory.storyId, data.storyId)))
		.limit(1)
		.execute();

	let saved: DBSharedStory;
	if (existing) {
		const [updated] = await db
			.update(s.sharedStory)
			.set({ visibility: data.visibility, ...(options?.pinned !== undefined ? { isPinned: pinned } : {}) })
			.where(eq(s.sharedStory.id, existing.id))
			.returning()
			.execute();
		saved = updated;
		await deleteSharedStoryRecipients(existing.id);
	} else {
		const [created] = await db
			.insert(s.sharedStory)
			.values({
				...data,
				isPinned: pinned,
			})
			.returning()
			.execute();
		saved = created;
	}

	if (data.visibility === 'specific') {
		await insertSharedStoryRecipients(saved.id, recipients);
	}

	return saved;
}

export async function getSharedStory(id: string): Promise<SharedStoryWithLatest | null> {
	const [row] = await querySharedStories(eq(s.sharedStory.id, id));
	return row ?? null;
}

export async function getSharedStoryByStoryId(storyId: string): Promise<SharedStoryWithLatest | null> {
	const [row] = await querySharedStories(eq(s.sharedStory.storyId, storyId));
	return row ?? null;
}

export async function canUserAccessSharedStory(sharedStoryId: string, userId: string): Promise<boolean> {
	const lockedGroupIds = await listLockedUserGroupIdsOfMember(userId);
	const [row] = await db
		.select({ id: s.sharedStory.id })
		.from(s.sharedStory)
		.where(and(eq(s.sharedStory.id, sharedStoryId), sharedStoryGrantsUser(userId, lockedGroupIds)))
		.limit(1)
		.execute();
	return !!row;
}

/** Matches `shared_story` rows granted to the user directly, through one of their active user groups, or as admin. */
export function sharedStoryGrantsUser(userId: string, lockedGroupIds: readonly string[]): SQL {
	return sql`(${directlyGrantsUser(userId, SHARE_ROLES)} or ${groupGrantsUser(userId, SHARE_ROLES, lockedGroupIds)} or ${grantsTeamFolderStoryToAdmin(userId)})`;
}

/**
 * Matches `shared_story` rows that let the user edit. A role given to the user directly wins;
 * otherwise their groups' roles apply to a share with specific people, and the project-wide role to a project share.
 * Project viewers never edit, whatever role the share grants them.
 */
export function sharedStoryGrantsEditor(userId: string, lockedGroupIds: readonly string[]): SQL {
	const isProjectEditor = and(eq(s.sharedStory.visibility, 'project'), eq(s.sharedStory.projectRole, 'editor'));
	const isGroupEditor = and(
		eq(s.sharedStory.visibility, 'specific'),
		groupGrantsUser(userId, ['editor'], lockedGroupIds),
	);
	const grantsEditorRole = sql`(${directlyGrantsUser(userId, ['editor'])} or (not ${directlyGrantsUser(userId, SHARE_ROLES)} and (${isGroupEditor} or ${isProjectEditor})))`;
	return sql`(${grantsEditorRole} and ${canWriteInStoryProject(userId)})`;
}

export async function getStoryShareRole(
	storyId: string,
	userId: string,
	projectId?: string,
): Promise<ShareRole | null> {
	const lockedGroupIds = await listLockedUserGroupIdsOfMember(userId);
	const [row] = await db
		.select({
			isEditor: sql<unknown>`case when ${sharedStoryGrantsEditor(userId, lockedGroupIds)} then 1 else 0 end`,
		})
		.from(s.sharedStory)
		.where(
			and(
				eq(s.sharedStory.storyId, storyId),
				projectId ? eq(s.sharedStory.projectId, projectId) : undefined,
				or(eq(s.sharedStory.visibility, 'project'), sharedStoryGrantsUser(userId, lockedGroupIds)),
			),
		)
		.limit(1)
		.execute();
	if (!row) {
		return null;
	}
	return Number(row.isEditor) === 1 ? 'editor' : 'viewer';
}

export async function listUserSharedStories(
	projectId: string,
	userId: string,
	options: { archived?: boolean } = {},
): Promise<SharedStoryWithLatest[]> {
	const lockedGroupIds = await listLockedUserGroupIds(projectId);
	return querySharedStories(userSharedStoriesCondition(projectId, userId, lockedGroupIds, options));
}

/** Ids of the stories shared with `userId` that someone else owns, without reading their content. */
export async function listStoryIdsSharedWithUser(
	projectId: string,
	userId: string,
	options: { archived?: boolean } = {},
): Promise<string[]> {
	const lockedGroupIds = await listLockedUserGroupIds(projectId);
	const rows = await db
		.select({ storyId: s.sharedStory.storyId })
		.from(s.sharedStory)
		.innerJoin(s.story, eq(s.sharedStory.storyId, s.story.id))
		.leftJoin(s.chat, eq(s.story.chatId, s.chat.id))
		.where(
			and(
				userSharedStoriesCondition(projectId, userId, lockedGroupIds, options),
				sql`coalesce(${s.chat.userId}, ${s.story.userId}) <> ${userId}`,
			),
		)
		.execute();
	return rows.map((row) => row.storyId);
}

function userSharedStoriesCondition(
	projectId: string,
	userId: string,
	lockedGroupIds: readonly string[],
	options: { archived?: boolean },
): SQL {
	return and(
		eq(s.sharedStory.projectId, projectId),
		options.archived ? isNotNull(s.story.archivedAt) : isNull(s.story.archivedAt),
		or(
			eq(s.sharedStory.visibility, 'project'),
			eq(s.sharedStory.userId, userId),
			sharedStoryGrantsUser(userId, lockedGroupIds),
		),
	)!;
}

/**
 * A story without a share gets a private one.
 * Sharing with the owner's row-level data rights is dropped: an admin approved the previous owner's rows, not the new owner's.
 */
export async function setSharedStorySharer(
	storyId: string,
	projectId: string,
	userId: string,
	executor: DBExecutor = db,
): Promise<string> {
	const [row] = await upsertSharer(storyId, projectId, userId, executor).execute();
	return row.id;
}

export function setSharedStorySharerSqlite(
	storyId: string,
	projectId: string,
	userId: string,
	transaction: DBTransaction,
): string {
	return upsertSharer(storyId, projectId, userId, transaction).get()!.id;
}

function upsertSharer(storyId: string, projectId: string, userId: string, executor: DBExecutor) {
	return executor
		.insert(s.sharedStory)
		.values({ storyId, projectId, userId, visibility: 'specific' })
		.onConflictDoUpdate({
			target: [s.sharedStory.projectId, s.sharedStory.storyId],
			set: { userId, rowSecurityBypass: null },
		})
		.returning({ id: s.sharedStory.id });
}

export async function pinSharedStory(storyId: string): Promise<void> {
	await db.update(s.sharedStory).set({ isPinned: true }).where(eq(s.sharedStory.storyId, storyId)).execute();
}

export async function toggleSharedStoryPin(sharedStoryId: string): Promise<void> {
	const [existing] = await db
		.select({ isPinned: s.sharedStory.isPinned })
		.from(s.sharedStory)
		.where(eq(s.sharedStory.id, sharedStoryId))
		.limit(1)
		.execute();

	if (!existing) {
		return;
	}

	const newPinned = !existing.isPinned;
	await db.update(s.sharedStory).set({ isPinned: newPinned }).where(eq(s.sharedStory.id, sharedStoryId)).execute();
}

export async function getQueryDataFromCode(
	chatId: string,
	code: string,
): Promise<Record<string, { data: unknown[]; columns: string[] }> | null> {
	const queryIds = extractQueryIds(code);
	if (queryIds.size === 0) {
		return null;
	}

	const data = await executeSqlQueries.getLatestSqlQueryDataByIds(chatId, queryIds);
	return Object.keys(data).length > 0 ? data : null;
}

export async function getSharedStoryInfo(
	storyId: string,
	projectId: string,
	executor: DBExecutor = db,
): Promise<Pick<DBSharedStory, 'id' | 'userId' | 'visibility' | 'projectRole' | 'rowSecurityBypass'> | null> {
	const [row] = await selectSharedStoryInfo(storyId, projectId, executor).execute();

	return row ?? null;
}

export function getSharedStoryInfoSqlite(
	storyId: string,
	projectId: string,
	transaction: DBTransaction,
): Pick<DBSharedStory, 'id' | 'visibility' | 'projectRole'> | null {
	return selectSharedStoryInfo(storyId, projectId, transaction).get() ?? null;
}

function selectSharedStoryInfo(storyId: string, projectId: string, executor: DBExecutor) {
	return executor
		.select({
			id: s.sharedStory.id,
			userId: s.sharedStory.userId,
			visibility: s.sharedStory.visibility,
			projectRole: s.sharedStory.projectRole,
			rowSecurityBypass: s.sharedStory.rowSecurityBypass,
		})
		.from(s.sharedStory)
		.where(and(eq(s.sharedStory.storyId, storyId), eq(s.sharedStory.projectId, projectId)))
		.limit(1);
}

export type StoryShareAccess = {
	shareId: string;
	visibility: string;
	allowedUserIds: string[];
	allowedGroupIds: string[];
	recipientUserIds: string[];
};

export async function getStoryShareAccess(storyId: string, projectId: string): Promise<StoryShareAccess | null> {
	const info = await getSharedStoryInfo(storyId, projectId);
	if (!info) {
		return null;
	}
	if (info.visibility !== 'specific') {
		return {
			shareId: info.id,
			visibility: info.visibility,
			allowedUserIds: [],
			allowedGroupIds: [],
			recipientUserIds: [],
		};
	}
	const [allowedUserIds, allowedGroupIds, recipientUserIds] = await Promise.all([
		getSharedStoryAllowedUserIds(info.id),
		getSharedStoryAllowedGroupIds(info.id),
		getSharedStoryRecipientUserIds(info.id),
	]);
	return { shareId: info.id, visibility: info.visibility, allowedUserIds, allowedGroupIds, recipientUserIds };
}

export async function getSharedStoryAllowedUserIds(
	sharedStoryId: string,
	executor: DBExecutor = db,
): Promise<string[]> {
	const rows = await selectAllowedUserIds(sharedStoryId, executor).execute();

	return rows.map((r) => r.userId);
}

export function getSharedStoryAllowedUserIdsSqlite(sharedStoryId: string, transaction: DBTransaction): string[] {
	return selectAllowedUserIds(sharedStoryId, transaction)
		.all()
		.map((r) => r.userId);
}

function selectAllowedUserIds(sharedStoryId: string, executor: DBExecutor) {
	return executor
		.select({ userId: s.sharedStoryAccess.userId })
		.from(s.sharedStoryAccess)
		.where(eq(s.sharedStoryAccess.sharedStoryId, sharedStoryId));
}

export async function getSharedStoryAllowedGroupIds(
	sharedStoryId: string,
	executor: DBExecutor = db,
): Promise<string[]> {
	const rows = await selectAllowedGroupIds(sharedStoryId, executor).execute();

	return rows.map((r) => r.groupId);
}

export function getSharedStoryAllowedGroupIdsSqlite(sharedStoryId: string, transaction: DBTransaction): string[] {
	return selectAllowedGroupIds(sharedStoryId, transaction)
		.all()
		.map((r) => r.groupId);
}

function selectAllowedGroupIds(sharedStoryId: string, executor: DBExecutor) {
	return executor
		.select({ groupId: s.sharedStoryGroupAccess.groupId })
		.from(s.sharedStoryGroupAccess)
		.where(eq(s.sharedStoryGroupAccess.sharedStoryId, sharedStoryId));
}

export async function listAdminsSeeingSharedStory(
	sharedStoryId: string,
	userIds: string[],
	executor: DBExecutor = db,
): Promise<string[]> {
	const adminIds: string[] = [];
	for (const userId of userIds) {
		const [row] = await selectShareSeenByAdmin(sharedStoryId, userId, executor).execute();
		if (row) {
			adminIds.push(userId);
		}
	}
	return adminIds;
}

export function listAdminsSeeingSharedStorySqlite(
	sharedStoryId: string,
	userIds: string[],
	transaction: DBTransaction,
): string[] {
	return userIds.filter((userId) => selectShareSeenByAdmin(sharedStoryId, userId, transaction).get());
}

function selectShareSeenByAdmin(sharedStoryId: string, userId: string, executor: DBExecutor) {
	return executor
		.select({ id: s.sharedStory.id })
		.from(s.sharedStory)
		.where(and(eq(s.sharedStory.id, sharedStoryId), grantsTeamFolderStoryToAdmin(userId)))
		.limit(1);
}

/** Users granted directly plus the current members of every granted user group the plan keeps active. */
export async function getSharedStoryRecipientUserIds(sharedStoryId: string): Promise<string[]> {
	const lockedGroupIds = await listLockedGroupIdsOfSharedStory(sharedStoryId);
	const [directUserIds, groupMembers] = await Promise.all([
		getSharedStoryAllowedUserIds(sharedStoryId),
		db
			.selectDistinct({ userId: s.userGroupMember.userId })
			.from(s.sharedStoryGroupAccess)
			.innerJoin(s.userGroupMember, eq(s.userGroupMember.groupId, s.sharedStoryGroupAccess.groupId))
			.where(
				and(
					eq(s.sharedStoryGroupAccess.sharedStoryId, sharedStoryId),
					excludeLockedGroups(s.sharedStoryGroupAccess.groupId, lockedGroupIds),
				),
			)
			.execute(),
	]);

	return [...new Set([...directUserIds, ...groupMembers.map((member) => member.userId)])];
}

/** Who changes a share: an admin's own change keeps an approval of the owner's row-level data rights. */
export type ShareChangeActor = { id: string; isAdmin: boolean };

type ShareReference = Pick<DBSharedStory, 'id' | 'storyId' | 'projectId'>;

/** New people on a share wait for an admin before they see the owner's rows, like in the share dialog. */
export async function addSharedStoryAllowedUsers(
	share: ShareReference,
	userIds: string[],
	actor: Pick<ShareChangeActor, 'isAdmin'>,
): Promise<boolean> {
	if (userIds.length === 0) {
		return false;
	}
	if (dbConfig.dialect === Dialect.Sqlite) {
		return db.transaction((transaction) => addSharedStoryAllowedUsersSqlite(share, userIds, actor, transaction), {
			behavior: 'immediate',
		});
	}
	return db.transaction(async (transaction) => {
		const added = await insertSharedStoryAllowedUsers(share.id, userIds, transaction).execute();
		if (added.length === 0) {
			return false;
		}
		const reset = await resetApprovedRowSecurityBypass([share.storyId], share.projectId, actor, transaction);
		return reset.length > 0;
	});
}

function addSharedStoryAllowedUsersSqlite(
	share: ShareReference,
	userIds: string[],
	actor: Pick<ShareChangeActor, 'isAdmin'>,
	transaction: DBTransaction,
): boolean {
	if (insertSharedStoryAllowedUsers(share.id, userIds, transaction).all().length === 0) {
		return false;
	}
	return resetApprovedRowSecurityBypassSqlite([share.storyId], share.projectId, actor, transaction).length > 0;
}

function insertSharedStoryAllowedUsers(sharedStoryId: string, userIds: string[], executor: DBExecutor) {
	return executor
		.insert(s.sharedStoryAccess)
		.values(userIds.map((userId) => ({ sharedStoryId, userId })))
		.onConflictDoNothing()
		.returning({ userId: s.sharedStoryAccess.userId });
}

/**
 * A share reaching new people outside the share dialog asks an admin again before they see the owner's rows, unless
 * an admin made the change. Pending shares are locked too, so an admin cannot approve one until the new audience
 * commits. Returns every story left waiting for review, so its request shows the new audience.
 */
export async function resetApprovedRowSecurityBypass(
	storyIds: string[],
	projectId: string,
	actor: Pick<ShareChangeActor, 'isAdmin'>,
	executor: DBExecutor = db,
): Promise<string[]> {
	if (storyIds.length === 0) {
		return [];
	}
	await lockForNoKeyUpdate(selectSharesOfStories(storyIds, projectId, executor)).execute();
	if (!actor.isAdmin) {
		await resetApprovedRowSecurityBypassQuery(storyIds, projectId, executor).execute();
	}
	const pending = await selectPendingSharesOfStories(storyIds, projectId, executor).execute();
	return pending.map((row) => row.storyId);
}

export function resetApprovedRowSecurityBypassSqlite(
	storyIds: string[],
	projectId: string,
	actor: Pick<ShareChangeActor, 'isAdmin'>,
	transaction: DBTransaction,
): string[] {
	if (storyIds.length === 0) {
		return [];
	}
	if (!actor.isAdmin) {
		resetApprovedRowSecurityBypassQuery(storyIds, projectId, transaction).run();
	}
	return selectPendingSharesOfStories(storyIds, projectId, transaction)
		.all()
		.map((row) => row.storyId);
}

function selectPendingSharesOfStories(storyIds: string[], projectId: string, executor: DBExecutor) {
	return executor
		.select({ storyId: s.sharedStory.storyId })
		.from(s.sharedStory)
		.where(
			and(
				inArray(s.sharedStory.storyId, storyIds),
				eq(s.sharedStory.projectId, projectId),
				eq(s.sharedStory.rowSecurityBypass, 'pending'),
			),
		);
}

function selectSharesOfStories(storyIds: string[], projectId: string, executor: DBExecutor) {
	return executor
		.select({ id: s.sharedStory.id })
		.from(s.sharedStory)
		.where(and(inArray(s.sharedStory.storyId, storyIds), eq(s.sharedStory.projectId, projectId)))
		.orderBy(s.sharedStory.id);
}

function resetApprovedRowSecurityBypassQuery(storyIds: string[], projectId: string, executor: DBExecutor) {
	return executor
		.update(s.sharedStory)
		.set({ rowSecurityBypass: 'pending' })
		.where(
			and(
				inArray(s.sharedStory.storyId, storyIds),
				eq(s.sharedStory.projectId, projectId),
				eq(s.sharedStory.rowSecurityBypass, 'approved'),
			),
		)
		.returning({ storyId: s.sharedStory.storyId });
}

export type SharedStoryUserGrant = { id: string; name: string; email: string; role: ShareRole };
export type SharedStoryGroupGrant = { id: string; name: string; memberCount: number; role: ShareRole };
export type SharedStoryGuestGrant = { id: string; email: string };

export async function listSharedStoryUserGrants(sharedStoryId: string): Promise<SharedStoryUserGrant[]> {
	return db
		.select({ id: s.user.id, name: s.user.name, email: s.user.email, role: s.sharedStoryAccess.role })
		.from(s.sharedStoryAccess)
		.innerJoin(s.user, eq(s.user.id, s.sharedStoryAccess.userId))
		.where(eq(s.sharedStoryAccess.sharedStoryId, sharedStoryId))
		.orderBy(s.user.name)
		.execute();
}

export async function listSharedStoryGroupGrants(sharedStoryId: string): Promise<SharedStoryGroupGrant[]> {
	const rows = await db
		.select({
			id: s.userGroup.id,
			name: s.userGroup.name,
			role: s.sharedStoryGroupAccess.role,
			memberCount: countDistinct(s.userGroupMember.userId),
		})
		.from(s.sharedStoryGroupAccess)
		.innerJoin(s.userGroup, eq(s.userGroup.id, s.sharedStoryGroupAccess.groupId))
		.leftJoin(s.userGroupMember, eq(s.userGroupMember.groupId, s.userGroup.id))
		.where(eq(s.sharedStoryGroupAccess.sharedStoryId, sharedStoryId))
		.groupBy(s.userGroup.id, s.userGroup.name, s.sharedStoryGroupAccess.role)
		.orderBy(s.userGroup.name)
		.execute();
	return rows.map((row) => ({ ...row, memberCount: Number(row.memberCount) }));
}

export async function upsertSharedStoryRecipients(
	sharedStoryId: string,
	recipients: ShareRecipients,
	role: ShareRole,
	executor: DBExecutor = db,
): Promise<void> {
	const userIds = [...new Set(recipients.userIds)];
	const groupIds = [...new Set(recipients.groupIds)];
	if (userIds.length > 0) {
		await upsertUserRecipients(sharedStoryId, userIds, role, executor).execute();
	}
	if (groupIds.length > 0) {
		await upsertGroupRecipients(sharedStoryId, groupIds, role, executor).execute();
	}
}

function upsertSharedStoryRecipientsSqlite(
	sharedStoryId: string,
	recipients: ShareRecipients,
	role: ShareRole,
	transaction: DBTransaction,
): void {
	const userIds = [...new Set(recipients.userIds)];
	const groupIds = [...new Set(recipients.groupIds)];
	if (userIds.length > 0) {
		upsertUserRecipients(sharedStoryId, userIds, role, transaction).run();
	}
	if (groupIds.length > 0) {
		upsertGroupRecipients(sharedStoryId, groupIds, role, transaction).run();
	}
}

function upsertUserRecipients(sharedStoryId: string, userIds: string[], role: ShareRole, executor: DBExecutor) {
	return executor
		.insert(s.sharedStoryAccess)
		.values(userIds.map((userId) => ({ sharedStoryId, userId, role })))
		.onConflictDoUpdate({
			target: [s.sharedStoryAccess.sharedStoryId, s.sharedStoryAccess.userId],
			set: { role },
		});
}

function upsertGroupRecipients(sharedStoryId: string, groupIds: string[], role: ShareRole, executor: DBExecutor) {
	return executor
		.insert(s.sharedStoryGroupAccess)
		.values(groupIds.map((groupId) => ({ sharedStoryId, groupId, role })))
		.onConflictDoUpdate({
			target: [s.sharedStoryGroupAccess.sharedStoryId, s.sharedStoryGroupAccess.groupId],
			set: { role },
		});
}

export async function removeSharedStoryRecipients(
	sharedStoryId: string,
	recipients: ShareRecipients,
	executor: DBExecutor = db,
): Promise<void> {
	if (recipients.userIds.length > 0) {
		await deleteUserRecipients(sharedStoryId, recipients.userIds, executor).execute();
	}
	if (recipients.groupIds.length > 0) {
		await deleteGroupRecipients(sharedStoryId, recipients.groupIds, executor).execute();
	}
}

export function removeSharedStoryRecipientsSqlite(
	sharedStoryId: string,
	recipients: ShareRecipients,
	transaction: DBTransaction,
): void {
	if (recipients.userIds.length > 0) {
		deleteUserRecipients(sharedStoryId, recipients.userIds, transaction).run();
	}
	if (recipients.groupIds.length > 0) {
		deleteGroupRecipients(sharedStoryId, recipients.groupIds, transaction).run();
	}
}

function deleteUserRecipients(sharedStoryId: string, userIds: string[], executor: DBExecutor) {
	return executor
		.delete(s.sharedStoryAccess)
		.where(and(eq(s.sharedStoryAccess.sharedStoryId, sharedStoryId), inArray(s.sharedStoryAccess.userId, userIds)));
}

function deleteGroupRecipients(sharedStoryId: string, groupIds: string[], executor: DBExecutor) {
	return executor
		.delete(s.sharedStoryGroupAccess)
		.where(
			and(
				eq(s.sharedStoryGroupAccess.sharedStoryId, sharedStoryId),
				inArray(s.sharedStoryGroupAccess.groupId, groupIds),
			),
		);
}

export type SharedStoryRoleGrant = { id: string; role: ShareRole };

type SharedStoryAccess = Pick<DBSharedStory, 'visibility' | 'projectRole' | 'rowSecurityBypass'> & {
	users: SharedStoryRoleGrant[];
	groups: SharedStoryRoleGrant[];
};

type ExpectedShareState = Pick<DBSharedStory, 'userId' | 'rowSecurityBypass'>;

/**
 * Replaces who the share names, with their roles, and its general access, all at once.
 * Updating the share row first locks it, so concurrent saves read the access they replace one after the other.
 * Nothing is written once the sharer or the row-level data rights status differ from `expected`: a transfer or a
 * review made since they were read would otherwise be undone. Returns whether the change was written.
 */
export async function replaceSharedStoryAccess(
	sharedStoryId: string,
	access: SharedStoryAccess,
	expected: ExpectedShareState,
): Promise<boolean> {
	if (dbConfig.dialect === Dialect.Sqlite) {
		return db.transaction(
			(transaction) => replaceSharedStoryAccessSqlite(sharedStoryId, access, expected, transaction),
			{ behavior: 'immediate' },
		);
	}
	return db.transaction(async (transaction) => {
		const updated = await updateUnchangedShareAccess(sharedStoryId, access, expected, transaction).execute();
		if (updated.length === 0) {
			return false;
		}
		const revoked = revokedRecipients(access, {
			userIds: await getSharedStoryAllowedUserIds(sharedStoryId, transaction),
			groupIds: await getSharedStoryAllowedGroupIds(sharedStoryId, transaction),
		});
		await removeSharedStoryRecipients(sharedStoryId, revoked, transaction);
		for (const role of SHARE_ROLES) {
			await upsertSharedStoryRecipients(sharedStoryId, recipientsWithRole(access, role), role, transaction);
		}
		return true;
	});
}

function replaceSharedStoryAccessSqlite(
	sharedStoryId: string,
	access: SharedStoryAccess,
	expected: ExpectedShareState,
	transaction: DBTransaction,
): boolean {
	if (!updateUnchangedShareAccess(sharedStoryId, access, expected, transaction).get()) {
		return false;
	}
	const revoked = revokedRecipients(access, {
		userIds: getSharedStoryAllowedUserIdsSqlite(sharedStoryId, transaction),
		groupIds: getSharedStoryAllowedGroupIdsSqlite(sharedStoryId, transaction),
	});
	removeSharedStoryRecipientsSqlite(sharedStoryId, revoked, transaction);
	for (const role of SHARE_ROLES) {
		upsertSharedStoryRecipientsSqlite(sharedStoryId, recipientsWithRole(access, role), role, transaction);
	}
	return true;
}

function updateUnchangedShareAccess(
	sharedStoryId: string,
	access: SharedStoryAccess,
	expected: ExpectedShareState,
	executor: DBExecutor,
) {
	return executor
		.update(s.sharedStory)
		.set({
			visibility: access.visibility,
			projectRole: access.projectRole,
			rowSecurityBypass: access.rowSecurityBypass,
		})
		.where(
			and(
				eq(s.sharedStory.id, sharedStoryId),
				eq(s.sharedStory.userId, expected.userId),
				expected.rowSecurityBypass
					? eq(s.sharedStory.rowSecurityBypass, expected.rowSecurityBypass)
					: isNull(s.sharedStory.rowSecurityBypass),
			),
		)
		.returning({ id: s.sharedStory.id });
}

function revokedRecipients(access: SharedStoryAccess, current: ShareRecipients): ShareRecipients {
	return {
		userIds: current.userIds.filter((id) => !access.users.some((user) => user.id === id)),
		groupIds: current.groupIds.filter((id) => !access.groups.some((group) => group.id === id)),
	};
}

function recipientsWithRole(access: SharedStoryAccess, role: ShareRole): ShareRecipients {
	return {
		userIds: access.users.filter((user) => user.role === role).map((user) => user.id),
		groupIds: access.groups.filter((group) => group.role === role).map((group) => group.id),
	};
}

export async function updateSharedStoryGeneralAccess(
	sharedStoryId: string,
	access: Pick<DBSharedStory, 'visibility' | 'projectRole'>,
	executor: DBExecutor = db,
): Promise<void> {
	await updateGeneralAccess(sharedStoryId, access, executor).execute();
}

function updateGeneralAccess(
	sharedStoryId: string,
	access: Pick<DBSharedStory, 'visibility' | 'projectRole'>,
	executor: DBExecutor,
) {
	return executor.update(s.sharedStory).set(access).where(eq(s.sharedStory.id, sharedStoryId));
}

/** Only a pending request is decided, so a request changed or withdrawn meanwhile is never approved by mistake. */
export async function decidePendingRowSecurityBypass(sharedStoryId: string, isApproved: boolean): Promise<boolean> {
	const updated = await db
		.update(s.sharedStory)
		.set({ rowSecurityBypass: isApproved ? 'approved' : null })
		.where(and(eq(s.sharedStory.id, sharedStoryId), eq(s.sharedStory.rowSecurityBypass, 'pending')))
		.returning({ id: s.sharedStory.id })
		.execute();
	return updated.length > 0;
}

export async function hasApprovedRowSecurityBypass(storyId: string): Promise<boolean> {
	const [row] = await db
		.select({ id: s.sharedStory.id })
		.from(s.sharedStory)
		.where(and(eq(s.sharedStory.storyId, storyId), eq(s.sharedStory.rowSecurityBypass, 'approved')))
		.limit(1)
		.execute();
	return row !== undefined;
}

export async function deleteSharedStoryRecipients(sharedStoryId: string): Promise<void> {
	await db.delete(s.sharedStoryAccess).where(eq(s.sharedStoryAccess.sharedStoryId, sharedStoryId)).execute();
	await db
		.delete(s.sharedStoryGroupAccess)
		.where(eq(s.sharedStoryGroupAccess.sharedStoryId, sharedStoryId))
		.execute();
}

/** A story its owner stops sharing must not stay readable by anyone holding its public link. */
export async function deleteSharedStory(
	share: Pick<DBSharedStory, 'id' | 'storyId' | 'projectId'>,
	actorId: string,
): Promise<void> {
	await runStepsInTransaction(function* () {
		yield* turnOffStoryPublicLinksSteps([share.storyId], { userId: actorId, projectId: share.projectId });
		yield* write((executor) => executor.delete(s.sharedStory).where(eq(s.sharedStory.id, share.id)));
	});
}

export async function listSharedStoryGuests(sharedStoryId: string): Promise<SharedStoryGuestGrant[]> {
	return db
		.select({ id: s.sharedStoryGuest.id, email: s.sharedStoryGuest.email })
		.from(s.sharedStoryGuest)
		.where(and(eq(s.sharedStoryGuest.sharedStoryId, sharedStoryId), isNull(s.sharedStoryGuest.revokedAt)))
		.orderBy(s.sharedStoryGuest.email)
		.execute();
}

/** Guests are invited one by one, so a share still holding an active guest invite is never deleted as empty. */
export const sharedStoryHasActiveGuests = sql`exists (select 1 from ${s.sharedStoryGuest} where ${s.sharedStoryGuest.sharedStoryId} = ${s.sharedStory.id} and ${s.sharedStoryGuest.revokedAt} is null)`;

/** The project-wide shares guests hold stop reaching the project instead of being deleted, with their invites kept. */
export function* narrowProjectWideSharesWithGuests(where: SQL): Steps<string[]> {
	const narrowed = yield* rows((executor) =>
		executor
			.update(s.sharedStory)
			.set({ visibility: 'specific' })
			.where(and(where, eq(s.sharedStory.visibility, 'project'), sharedStoryHasActiveGuests))
			.returning({ id: s.sharedStory.id, storyId: s.sharedStory.storyId }),
	);
	const shareIds = narrowed.map((share) => share.id);
	if (shareIds.length > 0) {
		yield* write((executor) =>
			executor.delete(s.sharedStoryAccess).where(inArray(s.sharedStoryAccess.sharedStoryId, shareIds)),
		);
		yield* write((executor) =>
			executor.delete(s.sharedStoryGroupAccess).where(inArray(s.sharedStoryGroupAccess.sharedStoryId, shareIds)),
		);
	}
	return narrowed.map((share) => share.storyId);
}

export async function listKnownGuestEmailsForUser(projectId: string, userId: string): Promise<string[]> {
	const rows = await db
		.selectDistinct({ email: s.sharedStoryGuest.email })
		.from(s.sharedStoryGuest)
		.innerJoin(s.sharedStory, eq(s.sharedStory.id, s.sharedStoryGuest.sharedStoryId))
		.where(and(eq(s.sharedStory.projectId, projectId), eq(s.sharedStoryGuest.invitedByUserId, userId)))
		.orderBy(s.sharedStoryGuest.email)
		.execute();
	return rows.map((row) => row.email);
}

export async function getSharedStoryGuest(guestId: string) {
	const [row] = await db
		.select({
			id: s.sharedStoryGuest.id,
			email: s.sharedStoryGuest.email,
			sharedStoryId: s.sharedStoryGuest.sharedStoryId,
			storyId: s.sharedStory.storyId,
			projectId: s.sharedStory.projectId,
		})
		.from(s.sharedStoryGuest)
		.innerJoin(s.sharedStory, eq(s.sharedStory.id, s.sharedStoryGuest.sharedStoryId))
		.innerJoin(s.story, eq(s.story.id, s.sharedStory.storyId))
		.where(
			and(eq(s.sharedStoryGuest.id, guestId), isNull(s.sharedStoryGuest.revokedAt), isNull(s.story.archivedAt)),
		)
		.limit(1)
		.execute();
	return row ?? null;
}

/** Keeps guest rows so they can be invited again, and returns who was added or restored so they can be emailed. */
export async function replaceSharedStoryGuests(
	sharedStoryId: string,
	emails: string[],
	invitedByUserId?: string,
): Promise<{ id: string; email: string }[]> {
	const wanted = [...new Set(emails.map((email) => email.trim().toLowerCase()).filter(Boolean))];
	return runStepsInTransaction(function* () {
		const current = yield* rows((executor) =>
			executor
				.select({
					id: s.sharedStoryGuest.id,
					email: s.sharedStoryGuest.email,
					revokedAt: s.sharedStoryGuest.revokedAt,
					invitedByUserId: s.sharedStoryGuest.invitedByUserId,
				})
				.from(s.sharedStoryGuest)
				.where(eq(s.sharedStoryGuest.sharedStoryId, sharedStoryId)),
		);
		const wantedSet = new Set(wanted);
		const currentByEmail = new Map(current.map((guest) => [guest.email, guest]));
		const revokedIds = current
			.filter((guest) => !wantedSet.has(guest.email) && guest.revokedAt === null)
			.map((guest) => guest.id);
		yield* revokeGuests(revokedIds);
		const added: { id: string; email: string }[] = [];
		for (const email of wanted) {
			const existing = currentByEmail.get(email);
			if (existing && existing.revokedAt === null) {
				continue;
			}
			if (existing) {
				yield* write((executor) =>
					executor.delete(s.sharedStoryGuest).where(eq(s.sharedStoryGuest.id, existing.id)),
				);
			}
			const [created] = yield* rows((executor) =>
				executor
					.insert(s.sharedStoryGuest)
					.values({
						sharedStoryId,
						email,
						invitedByUserId: invitedByUserId ?? existing?.invitedByUserId,
					})
					.returning({ id: s.sharedStoryGuest.id, email: s.sharedStoryGuest.email }),
			);
			added.push(created);
		}
		return added;
	});
}

export async function revokeSharedStoryGuests(ids: string[]): Promise<void> {
	await runStepsInTransaction(() => revokeGuests(ids));
}

function* revokeGuests(ids: string[]): Steps<void> {
	if (ids.length === 0) {
		return;
	}
	yield* write((executor) =>
		executor.delete(s.sharedStoryGuestChallenge).where(inArray(s.sharedStoryGuestChallenge.guestId, ids)),
	);
	yield* write((executor) =>
		executor.update(s.sharedStoryGuest).set({ revokedAt: new Date() }).where(inArray(s.sharedStoryGuest.id, ids)),
	);
}

/**
 * Replaces the guest's code unless the current one is younger than `resendAfterMs`, judged on the database clock so
 * every backend instance shares the wait. Tells whether a new code was stored.
 */
export async function replaceSharedStoryGuestChallenge(
	guestId: string,
	challenge: { codeHash: string; expiresAt: Date; resendAfterMs: number },
): Promise<boolean> {
	const stored = await db
		.insert(s.sharedStoryGuestChallenge)
		.values({
			guestId,
			codeHash: challenge.codeHash,
			expiresAt: challenge.expiresAt,
			attemptCount: 0,
		})
		.onConflictDoUpdate({
			target: s.sharedStoryGuestChallenge.guestId,
			set: {
				codeHash: challenge.codeHash,
				expiresAt: challenge.expiresAt,
				attemptCount: 0,
				createdAt: databaseNow,
			},
			setWhere: sql`${s.sharedStoryGuestChallenge.createdAt} <= ${databaseTimeIn(-challenge.resendAfterMs)}`,
		})
		.returning({ guestId: s.sharedStoryGuestChallenge.guestId })
		.execute();
	return stored.length > 0;
}

/** Counts the attempt and reads the code it is checked against in one write, so two attempts never see the same count. */
export async function incrementSharedStoryGuestChallengeAttempts(guestId: string) {
	const [row] = await db
		.update(s.sharedStoryGuestChallenge)
		.set({ attemptCount: sql`${s.sharedStoryGuestChallenge.attemptCount} + 1` })
		.where(eq(s.sharedStoryGuestChallenge.guestId, guestId))
		.returning({
			codeHash: s.sharedStoryGuestChallenge.codeHash,
			expiresAt: s.sharedStoryGuestChallenge.expiresAt,
			attemptCount: s.sharedStoryGuestChallenge.attemptCount,
		})
		.execute();
	return row ?? null;
}

/** Only deletes the code that was read, never a newer one, and tells whether this call is the one that consumed it. */
export async function deleteSharedStoryGuestChallenge(guestId: string, codeHash: string): Promise<boolean> {
	const deleted = await db
		.delete(s.sharedStoryGuestChallenge)
		.where(
			and(eq(s.sharedStoryGuestChallenge.guestId, guestId), eq(s.sharedStoryGuestChallenge.codeHash, codeHash)),
		)
		.returning({ guestId: s.sharedStoryGuestChallenge.guestId })
		.execute();
	return deleted.length > 0;
}

/**
 * Tells whether the share stopped reaching the whole project, deleted or narrowed to the guests it holds. A deleted
 * share takes its public link with it, like one its owner stopped sharing.
 */
export async function revokeProjectWideSharedStory(id: string): Promise<boolean> {
	return runStepsInTransaction(function* () {
		if ((yield* narrowProjectWideSharesWithGuests(eq(s.sharedStory.id, id))).length > 0) {
			return true;
		}
		const deleted = yield* rows((executor) =>
			executor
				.delete(s.sharedStory)
				.where(and(eq(s.sharedStory.id, id), eq(s.sharedStory.visibility, 'project')))
				.returning({ storyId: s.sharedStory.storyId, projectId: s.sharedStory.projectId }),
		);
		for (const share of deleted) {
			yield* turnOffStoryPublicLinksSteps([share.storyId], { userId: null, projectId: share.projectId });
		}
		return deleted.length > 0;
	});
}

export async function listProjectWideSharedStories(
	projectId: string,
	sharerIds: string[],
): Promise<Array<Pick<DBSharedStory, 'id' | 'storyId' | 'projectId' | 'userId'>>> {
	if (sharerIds.length === 0) {
		return [];
	}
	return db
		.select({
			id: s.sharedStory.id,
			storyId: s.sharedStory.storyId,
			projectId: s.sharedStory.projectId,
			userId: s.sharedStory.userId,
		})
		.from(s.sharedStory)
		.where(
			and(
				eq(s.sharedStory.projectId, projectId),
				eq(s.sharedStory.visibility, 'project'),
				inArray(s.sharedStory.userId, sharerIds),
			),
		)
		.execute();
}

async function insertSharedStoryRecipients(
	sharedStoryId: string,
	recipients: Partial<ShareRecipients> | undefined,
): Promise<void> {
	const userIds = [...new Set(recipients?.userIds ?? [])];
	const groupIds = [...new Set(recipients?.groupIds ?? [])];

	if (userIds.length > 0) {
		await db
			.insert(s.sharedStoryAccess)
			.values(userIds.map((userId) => ({ sharedStoryId, userId })))
			.execute();
	}
	if (groupIds.length > 0) {
		await db
			.insert(s.sharedStoryGroupAccess)
			.values(groupIds.map((groupId) => ({ sharedStoryId, groupId })))
			.execute();
	}
}

function directlyGrantsUser(userId: string, roles: readonly ShareRole[]): SQL {
	return sql`exists (
		select 1 from ${s.sharedStoryAccess}
		where ${s.sharedStoryAccess.sharedStoryId} = ${s.sharedStory.id}
		  and ${s.sharedStoryAccess.userId} = ${userId}
		  and ${inArray(s.sharedStoryAccess.role, [...roles])}
	)`;
}

function canWriteInStoryProject(userId: string): SQL {
	return storyProjectRoleMatches(userId, (role) => sql`${role} <> 'viewer'`);
}

/** Admins see every team folder, so they also see the stories filed there. */
function grantsTeamFolderStoryToAdmin(userId: string): SQL {
	return sql`(${isFiledInTeamFolder()} and ${storyProjectRoleMatches(userId, (role) => sql`${role} = 'admin'`)})`;
}

/** Stories of an open folder are shared with the entire project, so a share with specific people there means a team folder. */
function isFiledInTeamFolder(): SQL {
	return sql`(${s.sharedStory.visibility} = 'specific' and exists (
		select 1 from ${s.storyFolderItem}
		inner join ${s.storyFolder} on ${s.storyFolder.id} = ${s.storyFolderItem.folderId}
		where ${s.storyFolderItem.storyId} = ${s.sharedStory.storyId}
		  and ${s.storyFolder.visibility} = 'public'
	))`;
}

/** Mirrors `getUserRoleInProject`: a project role wins, otherwise the organization role applies. */
function storyProjectRoleMatches(userId: string, matchesRole: (role: AnyColumn) => SQL): SQL {
	const isProjectMember = sql`exists (
		select 1 from ${s.projectMember}
		where ${s.projectMember.projectId} = ${s.sharedStory.projectId}
		  and ${s.projectMember.userId} = ${userId}
	)`;
	const hasProjectRole = sql`exists (
		select 1 from ${s.projectMember}
		where ${s.projectMember.projectId} = ${s.sharedStory.projectId}
		  and ${s.projectMember.userId} = ${userId}
		  and ${matchesRole(s.projectMember.role)}
	)`;
	const hasOrganizationRole = sql`exists (
		select 1 from ${s.project}
		inner join ${s.orgMember} on ${s.orgMember.orgId} = ${s.project.orgId}
		where ${s.project.id} = ${s.sharedStory.projectId}
		  and ${s.orgMember.userId} = ${userId}
		  and ${matchesRole(s.orgMember.role)}
	)`;
	return sql`(${hasProjectRole} or (not ${isProjectMember} and ${hasOrganizationRole}))`;
}

function groupGrantsUser(userId: string, roles: readonly ShareRole[], lockedGroupIds: readonly string[]): SQL {
	return sql`exists (
		select 1 from ${s.sharedStoryGroupAccess}
		inner join ${s.userGroupMember} on ${s.userGroupMember.groupId} = ${s.sharedStoryGroupAccess.groupId}
		where ${s.sharedStoryGroupAccess.sharedStoryId} = ${s.sharedStory.id}
		  and ${s.userGroupMember.userId} = ${userId}
		  and ${inArray(s.sharedStoryGroupAccess.role, [...roles])}
		  and ${excludeLockedGroups(s.sharedStoryGroupAccess.groupId, lockedGroupIds)}
	)`;
}

/** Always-true when nothing is locked, so the common case adds no `not in` to the query. */
export function excludeLockedGroups(groupIdColumn: AnyColumn, lockedGroupIds: readonly string[]): SQL {
	return lockedGroupIds.length > 0 ? notInArray(groupIdColumn, [...lockedGroupIds]) : sql`1 = 1`;
}

async function listLockedGroupIdsOfSharedStory(sharedStoryId: string): Promise<string[]> {
	const [share] = await db
		.select({ projectId: s.sharedStory.projectId })
		.from(s.sharedStory)
		.where(eq(s.sharedStory.id, sharedStoryId))
		.execute();
	return share ? listLockedUserGroupIds(share.projectId) : [];
}

function querySharedStories(whereCondition: SQL): Promise<SharedStoryWithLatest[]> {
	const latestVersions = latestVersionsSubquery();
	const accessCounts = accessCountsSubquery();
	const groupAccessCounts = groupAccessCountsSubquery();

	return db
		.select({
			id: s.sharedStory.id,
			storyId: s.sharedStory.storyId,
			projectId: s.sharedStory.projectId,
			userId: s.sharedStory.userId,
			visibility: s.sharedStory.visibility,
			projectRole: s.sharedStory.projectRole,
			rowSecurityBypass: s.sharedStory.rowSecurityBypass,
			isPinned: s.sharedStory.isPinned,
			createdAt: s.sharedStory.createdAt,
			updatedAt: s.story.updatedAt,
			authorName: s.user.name,
			ownerUserId: sql<string>`coalesce(${s.chat.userId}, ${s.story.userId})`,
			chatId: s.story.chatId,
			slug: s.story.slug,
			title: s.story.title,
			format: s.story.format,
			code: s.storyVersion.code,
			storyVersionId: s.storyVersion.id,
			version: s.storyVersion.version,
			isLive: s.story.isLive,
			certifiedAt: s.story.certifiedAt,
			certifiedByName: storyCertifier.name,
			sharedWithCount: sql<number>`coalesce(${accessCounts.cnt}, 0)`,
			sharedWithGroupCount: sql<number>`coalesce(${groupAccessCounts.cnt}, 0)`,
		})
		.from(s.sharedStory)
		.innerJoin(s.story, eq(s.sharedStory.storyId, s.story.id))
		.leftJoin(s.chat, eq(s.story.chatId, s.chat.id))
		.innerJoin(s.user, eq(s.user.id, sql`coalesce(${s.chat.userId}, ${s.story.userId})`))
		.leftJoin(storyCertifier, eq(s.story.certifiedBy, storyCertifier.id))
		.innerJoin(latestVersions, eq(s.story.id, latestVersions.storyId))
		.innerJoin(
			s.storyVersion,
			and(eq(s.storyVersion.storyId, s.story.id), eq(s.storyVersion.version, latestVersions.maxVersion)),
		)
		.leftJoin(accessCounts, eq(accessCounts.sharedStoryId, s.sharedStory.id))
		.leftJoin(groupAccessCounts, eq(groupAccessCounts.sharedStoryId, s.sharedStory.id))
		.where(whereCondition)
		.orderBy(desc(s.sharedStory.createdAt))
		.execute();
}

function latestVersionsSubquery() {
	return db
		.select({
			storyId: s.storyVersion.storyId,
			maxVersion: max(s.storyVersion.version).as('max_version'),
		})
		.from(s.storyVersion)
		.groupBy(s.storyVersion.storyId)
		.as('latest');
}

function accessCountsSubquery() {
	return db
		.select({
			sharedStoryId: s.sharedStoryAccess.sharedStoryId,
			cnt: count(s.sharedStoryAccess.userId).as('cnt'),
		})
		.from(s.sharedStoryAccess)
		.groupBy(s.sharedStoryAccess.sharedStoryId)
		.as('access_counts');
}

function groupAccessCountsSubquery() {
	return db
		.select({
			sharedStoryId: s.sharedStoryGroupAccess.sharedStoryId,
			cnt: count(s.sharedStoryGroupAccess.groupId).as('group_cnt'),
		})
		.from(s.sharedStoryGroupAccess)
		.groupBy(s.sharedStoryGroupAccess.sharedStoryId)
		.as('group_access_counts');
}
