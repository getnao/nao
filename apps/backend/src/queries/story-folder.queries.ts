import { SHARED_WITH_ME_FOLDER_ID } from '@nao/shared';
import type { FolderVisibility } from '@nao/shared/types';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, not, or, type SQL, sql } from 'drizzle-orm';

import s, { type DBSharedStory, type DBStoryDelivery, type DBStoryFolder } from '../db/abstractSchema';
import { db, type DBExecutor, type DBTransaction } from '../db/db';
import { call, rows, runSteps, runStepsInTransaction, type Steps, write } from '../db/query-steps';
import { withKeyedLock } from '../utils/keyed-lock';
import { listLockedUserGroupIds } from './locked-user-groups';
import {
	getSharedStoryAllowedGroupIds,
	getSharedStoryAllowedGroupIdsSqlite,
	getSharedStoryAllowedUserIds,
	getSharedStoryAllowedUserIdsSqlite,
	getSharedStoryInfo,
	getSharedStoryInfoSqlite,
	listAdminsSeeingSharedStory,
	listAdminsSeeingSharedStorySqlite,
	sharedStoryGrantsUser,
} from './shared-story.queries';
import { getStoryOwnerId, getStoryOwnerIdSqlite } from './story.queries';
import * as storyDeliveryQueries from './story-delivery.queries';
import type { ReferenceableStoryFilters } from './story-reference.queries';
import { listUserIdsInGroups, listUserIdsInGroupsSqlite } from './user-group.queries';

type FolderStoryFilters = Pick<ReferenceableStoryFilters, 'folderIds' | 'excludedFolderIds' | 'sharedWithMeOnly'>;

/** Checks that must still hold when the change is written, so they run under the project folder lock. */
type FolderChangeCheck = () => Promise<void>;

export class MoveFolderCycleError extends Error {
	constructor() {
		super('Moving this folder would create a cycle.');
		this.name = 'MoveFolderCycleError';
	}
}

export class SystemFolderError extends Error {
	constructor() {
		super('System folders cannot be modified.');
		this.name = 'SystemFolderError';
	}
}

export class TeamFolderError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'TeamFolderError';
	}
}

export class ArchivedFolderError extends Error {
	constructor() {
		super('Archived folders cannot hold new folders.');
		this.name = 'ArchivedFolderError';
	}
}

/** Who stories placed in a folder are shared with: the project, the groups of a team folder, or nobody. */
export type FolderAudience = { kind: 'project' } | { kind: 'groups'; groupIds: string[] } | { kind: 'private' };

/** Team folders are seen by admins and the members of their groups, like the stories filed there. */
export type FolderViewer = {
	userId: string;
	isAdmin: boolean;
	isViewer: boolean;
	groupIds: ReadonlySet<string>;
};

const PROJECT_AUDIENCE: FolderAudience = { kind: 'project' };

export type StoryFolderWithCount = DBStoryFolder & {
	storyCount: number;
	teamGroupIds: string[];
	teamGroupNames: string[];
};

export type VirtualSharedWithMeFolder = {
	id: '__shared_with_me__';
	ownerId: null;
	projectId: string;
	parentId: null;
	name: 'Shared with me';
	visibility: 'public';
	systemType: 'shared_with_me';
	archivedAt: null;
	createdAt: Date;
	updatedAt: Date;
	storyCount: number;
	teamGroupIds: string[];
	teamGroupNames: string[];
};

export type FolderTreeEntry = StoryFolderWithCount | VirtualSharedWithMeFolder;

export async function listFolderTree(
	viewer: FolderViewer,
	projectId: string,
	options?: { archived?: boolean },
): Promise<FolderTreeEntry[]> {
	const archivedFilter = options?.archived ? isNotNull(s.storyFolder.archivedAt) : isNull(s.storyFolder.archivedAt);
	const folders = await listVisibleFolders(viewer, projectId, archivedFilter);

	if (options?.archived) {
		return folders;
	}

	const sharedWithMeCount = await countSharedWithMeStories(viewer.userId, projectId, listTeamFolderIds(folders));
	if (sharedWithMeCount > 0) {
		const virtual: VirtualSharedWithMeFolder = {
			id: '__shared_with_me__',
			ownerId: null,
			projectId,
			parentId: null,
			name: 'Shared with me',
			visibility: 'public',
			systemType: 'shared_with_me',
			archivedAt: null,
			createdAt: new Date(0),
			updatedAt: new Date(0),
			storyCount: sharedWithMeCount,
			teamGroupIds: [],
			teamGroupNames: [],
		};
		return [virtual, ...folders];
	}

	return folders;
}

async function listVisibleFolders(
	viewer: FolderViewer,
	projectId: string,
	archivedFilter?: SQL,
): Promise<StoryFolderWithCount[]> {
	const itemCounts = db
		.select({
			folderId: s.storyFolderItem.folderId,
			cnt: count(s.storyFolderItem.storyId).as('cnt'),
		})
		.from(s.storyFolderItem)
		.groupBy(s.storyFolderItem.folderId)
		.as('item_counts');

	const visibilityFilter = viewer.isViewer
		? eq(s.storyFolder.visibility, 'public')
		: or(eq(s.storyFolder.visibility, 'public'), eq(s.storyFolder.ownerId, viewer.userId));

	const [folders, teamGroupRows] = await Promise.all([
		db
			.select({
				id: s.storyFolder.id,
				ownerId: s.storyFolder.ownerId,
				projectId: s.storyFolder.projectId,
				parentId: s.storyFolder.parentId,
				name: s.storyFolder.name,
				visibility: s.storyFolder.visibility,
				systemType: s.storyFolder.systemType,
				archivedAt: s.storyFolder.archivedAt,
				createdAt: s.storyFolder.createdAt,
				updatedAt: s.storyFolder.updatedAt,
				storyCount: sql<number>`coalesce(${itemCounts.cnt}, 0)`,
			})
			.from(s.storyFolder)
			.leftJoin(itemCounts, eq(itemCounts.folderId, s.storyFolder.id))
			.where(and(eq(s.storyFolder.projectId, projectId), archivedFilter, visibilityFilter))
			.orderBy(asc(s.storyFolder.name))
			.execute(),
		listProjectTeamGroupRows(projectId),
	]);

	const teamGroupIdsByFolder = groupTeamRowsByFolder(teamGroupRows);
	const groupNamesById = new Map(teamGroupRows.map((row) => [row.groupId, row.groupName]));
	const foldersById = new Map(folders.map((folder) => [folder.id, folder]));
	return folders
		.map((folder) => {
			const teamFolder = findTeamFolder(folder, foldersById, teamGroupIdsByFolder);
			const teamGroupIds = teamFolder ? teamGroupIdsByFolder.get(teamFolder.id)! : [];
			return {
				...folder,
				teamGroupIds,
				teamGroupNames: teamGroupIds.map((groupId) => groupNamesById.get(groupId)!),
			};
		})
		.filter((folder) => canSeeTeamFolder(folder.teamGroupIds, viewer));
}

/**
 * The filters selecting the stories of a folder and of its subfolders, null when the folder is archived or
 * out of the user's reach. The stories themselves still have to be checked for access.
 */
export async function findReferencedFolder(
	viewer: FolderViewer,
	projectId: string,
	folderId: string,
): Promise<{ name: string; filters: FolderStoryFilters } | null> {
	if (folderId === SHARED_WITH_ME_FOLDER_ID) {
		const folders = await listVisibleFolders(viewer, projectId, isNull(s.storyFolder.archivedAt));
		return {
			name: 'Shared with me',
			filters: { sharedWithMeOnly: true, excludedFolderIds: listTeamFolderIds(folders) },
		};
	}
	const folder = await getFolderById(folderId);
	if (
		!folder ||
		folder.projectId !== projectId ||
		folder.archivedAt !== null ||
		!(await canSeeFolder(folder, viewer))
	) {
		return null;
	}
	return { name: folder.name, filters: { folderIds: await listDescendantFolderIds(folderId) } };
}

export async function canSeeFolder(folder: DBStoryFolder, viewer: FolderViewer): Promise<boolean> {
	if (folder.visibility === 'private') {
		return folder.ownerId === viewer.userId;
	}
	const teamFolder = await findTeamFolderOf(folder.id);
	return canSeeTeamFolder(teamFolder?.groupIds ?? [], viewer);
}

function canSeeTeamFolder(teamGroupIds: string[], viewer: FolderViewer): boolean {
	return teamGroupIds.length === 0 || viewer.isAdmin || teamGroupIds.some((groupId) => viewer.groupIds.has(groupId));
}

function listTeamFolderIds(folders: StoryFolderWithCount[]): string[] {
	return folders.filter((folder) => folder.teamGroupIds.length > 0).map((folder) => folder.id);
}

/** Stories filed in a team folder the user sees are listed there, not in "Shared with me". */
async function countSharedWithMeStories(userId: string, projectId: string, teamFolderIds: string[]): Promise<number> {
	const lockedGroupIds = await listLockedUserGroupIds(projectId);
	const filedInTeamFolder =
		teamFolderIds.length > 0
			? sql`${s.sharedStory.storyId} in (${db
					.select({ storyId: s.storyFolderItem.storyId })
					.from(s.storyFolderItem)
					.where(inArray(s.storyFolderItem.folderId, teamFolderIds))})`
			: sql`1 = 0`;
	const [row] = await db
		.select({ cnt: count(s.sharedStory.id) })
		.from(s.sharedStory)
		.innerJoin(s.story, eq(s.story.id, s.sharedStory.storyId))
		.where(
			and(
				eq(s.sharedStory.projectId, projectId),
				isNull(s.story.archivedAt),
				eq(s.sharedStory.visibility, 'specific'),
				sharedStoryGrantsUser(userId, lockedGroupIds),
				not(filedInTeamFolder),
			),
		)
		.execute();
	return row?.cnt ?? 0;
}

async function listProjectTeamGroupRows(projectId: string, executor: DBExecutor = db) {
	return executor
		.select({
			folderId: s.storyFolderGroup.folderId,
			groupId: s.storyFolderGroup.groupId,
			groupName: s.userGroup.name,
		})
		.from(s.storyFolderGroup)
		.innerJoin(s.storyFolder, eq(s.storyFolder.id, s.storyFolderGroup.folderId))
		.innerJoin(s.userGroup, eq(s.userGroup.id, s.storyFolderGroup.groupId))
		.where(eq(s.storyFolder.projectId, projectId))
		.execute();
}

function groupTeamRowsByFolder(rows: Array<{ folderId: string; groupId: string }>): Map<string, string[]> {
	const groupIdsByFolder = new Map<string, string[]>();
	for (const { folderId, groupId } of rows) {
		groupIdsByFolder.set(folderId, [...(groupIdsByFolder.get(folderId) ?? []), groupId]);
	}
	return groupIdsByFolder;
}

/** The folder itself or its closest ancestor that belongs to groups, when the ancestors are all listed. */
function findTeamFolder<Folder extends { id: string; parentId: string | null }>(
	folder: Folder,
	foldersById: Map<string, Folder>,
	teamGroupIdsByFolder: Map<string, string[]>,
): Folder | null {
	const visited = new Set<string>();
	let current: Folder | undefined = folder;
	while (current && !visited.has(current.id)) {
		if (teamGroupIdsByFolder.has(current.id)) {
			return current;
		}
		visited.add(current.id);
		current = current.parentId ? foldersById.get(current.parentId) : undefined;
	}
	return null;
}

/** The team folder a folder sits in, itself included, with the groups it belongs to. */
export async function findTeamFolderOf(
	folderId: string,
	executor: DBExecutor = db,
): Promise<{ id: string; groupIds: string[] } | null> {
	return runSteps(findTeamFolderOfSteps(folderId), executor);
}

function* findTeamFolderOfSteps(folderId: string): Steps<{ id: string; groupIds: string[] } | null> {
	const visited = new Set<string>();
	let currentId: string | null = folderId;
	while (currentId && !visited.has(currentId)) {
		visited.add(currentId);
		const groupIds = yield* listFolderGroupIds(currentId);
		const folder: DBStoryFolder | null = yield* getFolderByIdSteps(currentId);
		if (!folder) {
			return null;
		}
		if (groupIds.length > 0) {
			return { id: folder.id, groupIds };
		}
		currentId = folder.parentId;
	}
	return null;
}

function* listFolderGroupIds(folderId: string): Steps<string[]> {
	const groups = yield* rows((executor) =>
		executor
			.select({ groupId: s.storyFolderGroup.groupId })
			.from(s.storyFolderGroup)
			.where(eq(s.storyFolderGroup.folderId, folderId)),
	);
	return groups.map((group) => group.groupId);
}

export async function resolveFolderAudience(
	folderId: string | null,
	executor: DBExecutor = db,
): Promise<FolderAudience> {
	return runSteps(resolveFolderAudienceSteps(folderId), executor);
}

function* resolveFolderAudienceSteps(folderId: string | null): Steps<FolderAudience> {
	if (folderId === null) {
		return PROJECT_AUDIENCE;
	}
	const folder = yield* getFolderByIdSteps(folderId);
	if (folder?.visibility === 'private') {
		return { kind: 'private' };
	}
	const teamFolder = folder ? yield* findTeamFolderOfSteps(folderId) : null;
	return teamFolder ? { kind: 'groups', groupIds: teamFolder.groupIds } : PROJECT_AUDIENCE;
}

/** A team folder moved into an open folder stays a team folder; anywhere else it takes its new parent's audience. */
export async function resolveAudienceAfterMove(
	folderId: string,
	newParentId: string | null,
	executor: DBExecutor = db,
): Promise<FolderAudience> {
	return runSteps(resolveAudienceAfterMoveSteps(folderId, newParentId), executor);
}

function* resolveAudienceAfterMoveSteps(folderId: string, newParentId: string | null): Steps<FolderAudience> {
	const parentAudience = yield* resolveFolderAudienceSteps(newParentId);
	if (parentAudience.kind !== 'project') {
		return parentAudience;
	}
	const groupIds = yield* listFolderGroupIds(folderId);
	return groupIds.length > 0 ? { kind: 'groups', groupIds } : PROJECT_AUDIENCE;
}

export function isSameAudience(left: FolderAudience, right: FolderAudience): boolean {
	const leftGroupIds = audienceGroupIds(left);
	const rightGroupIds = audienceGroupIds(right);
	return (
		left.kind === right.kind &&
		leftGroupIds.length === rightGroupIds.length &&
		leftGroupIds.every((groupId) => rightGroupIds.includes(groupId))
	);
}

function audienceGroupIds(audience: FolderAudience): string[] {
	return audience.kind === 'groups' ? audience.groupIds : [];
}

export async function getFolderById(id: string, executor: DBExecutor = db): Promise<DBStoryFolder | null> {
	const [row] = await selectFolder(id, executor).execute();
	return row ?? null;
}

export function getFolderByIdSqlite(id: string, transaction: DBTransaction): DBStoryFolder | null {
	return selectFolder(id, transaction).get() ?? null;
}

function* getFolderByIdSteps(id: string): Steps<DBStoryFolder | null> {
	const [folder] = yield* rows((executor) => selectFolder(id, executor));
	return folder ?? null;
}

function selectFolder(id: string, executor: DBExecutor) {
	return executor.select().from(s.storyFolder).where(eq(s.storyFolder.id, id)).limit(1);
}

export async function ensurePrivateRoot(userId: string, projectId: string, executor: DBExecutor = db): Promise<string> {
	return runSteps(ensurePrivateRootSteps(userId, projectId), executor);
}

export function ensurePrivateRootSqlite(userId: string, projectId: string, transaction: DBTransaction): string {
	return upsertPrivateRoot(userId, projectId, transaction).get()!.id;
}

function* ensurePrivateRootSteps(userId: string, projectId: string): Steps<string> {
	const [folder] = yield* rows((executor) => upsertPrivateRoot(userId, projectId, executor));
	return folder!.id;
}

function upsertPrivateRoot(userId: string, projectId: string, executor: DBExecutor) {
	return executor
		.insert(s.storyFolder)
		.values({
			ownerId: userId,
			projectId,
			name: 'My private folder',
			visibility: 'private',
			systemType: 'private_folder',
			parentId: null,
		})
		.onConflictDoUpdate({
			target: [s.storyFolder.projectId, s.storyFolder.ownerId],
			targetWhere: sql`${s.storyFolder.systemType} = 'private_folder'`,
			set: { ownerId: userId },
		})
		.returning({ id: s.storyFolder.id });
}

export async function saveStoryInPrivateRoot(
	userId: string,
	projectId: string,
	storyId: string,
	executor: DBExecutor = db,
): Promise<void> {
	const folderId = await ensurePrivateRoot(userId, projectId, executor);
	await executor.insert(s.storyFolderItem).values({ storyId, folderId }).onConflictDoNothing().execute();
}

export async function rehomeUnarchivedStory(userId: string, projectId: string, storyId: string): Promise<void> {
	const [share] = await db
		.select({ visibility: s.sharedStory.visibility })
		.from(s.sharedStory)
		.where(and(eq(s.sharedStory.storyId, storyId), eq(s.sharedStory.projectId, projectId)))
		.limit(1)
		.execute();

	if (share?.visibility === 'project') {
		await db.delete(s.storyFolderItem).where(eq(s.storyFolderItem.storyId, storyId)).execute();
		return;
	}
	await saveStoryInPrivateRoot(userId, projectId, storyId);
}

export async function createFolder(
	data: {
		ownerId: string;
		projectId: string;
		name: string;
		parentId?: string | null;
		groupIds?: string[];
	},
	assertAllowed?: FolderChangeCheck,
): Promise<DBStoryFolder> {
	const groupIds = [...new Set(data.groupIds ?? [])];
	return inProjectFolderTransaction(
		data.projectId,
		function* () {
			yield* assertParentNotArchived(data.parentId ?? null);
			const parentAudience = yield* resolveFolderAudienceSteps(data.parentId ?? null);
			if (groupIds.length > 0 && parentAudience.kind !== 'project') {
				throw new TeamFolderError('Only a folder open to the entire project can hold a team folder.');
			}
			const [folder] = yield* rows((executor) =>
				executor
					.insert(s.storyFolder)
					.values({
						ownerId: data.ownerId,
						projectId: data.projectId,
						name: data.name,
						parentId: data.parentId ?? null,
						visibility: parentAudience.kind === 'private' ? 'private' : 'public',
						systemType: null,
					})
					.returning(),
			);
			yield* insertFolderGroups(folder.id, groupIds);
			return folder;
		},
		assertAllowed,
	);
}

export async function updateFolder(
	projectId: string,
	id: string,
	data: { name?: string },
	assertAllowed?: FolderChangeCheck,
): Promise<void> {
	await runSteps(assertNotSystemFolder(id));
	const update: { name?: string } = {};
	if (data.name !== undefined) {
		update.name = data.name;
	}
	if (Object.keys(update).length === 0) {
		return;
	}
	await inProjectFolderTransaction(
		projectId,
		function* () {
			yield* write((executor) => executor.update(s.storyFolder).set(update).where(eq(s.storyFolder.id, id)));
		},
		assertAllowed,
	);
}

/** A deleted team folder never opens its content: subfolders keep its groups, stories go back to their owners. */
export async function deleteFolderMovingContentsToParent(
	folderId: string,
	assertAllowed?: FolderChangeCheck,
): Promise<void> {
	await runSteps(assertNotSystemFolder(folderId));
	const projectFolder = await getFolderById(folderId);
	if (!projectFolder) {
		return;
	}

	await inProjectFolderTransaction(
		projectFolder.projectId,
		function* () {
			const folder = yield* getFolderByIdSteps(folderId);
			if (!folder) {
				return;
			}
			const newParentId = folder.parentId;
			const groupIds = yield* listFolderGroupIds(folderId);
			if (groupIds.length > 0) {
				yield* returnStoriesToOwners(folderId, folder.projectId);
			}

			if (newParentId === null) {
				yield* write((executor) =>
					executor.delete(s.storyFolderItem).where(eq(s.storyFolderItem.folderId, folderId)),
				);
			} else {
				yield* write((executor) =>
					executor
						.update(s.storyFolderItem)
						.set({ folderId: newParentId })
						.where(eq(s.storyFolderItem.folderId, folderId)),
				);
			}

			const childIds = yield* listChildFolderIds(folderId);
			yield* write((executor) =>
				executor
					.update(s.storyFolder)
					.set({ parentId: newParentId })
					.where(eq(s.storyFolder.parentId, folderId)),
			);
			for (const childId of childIds) {
				yield* insertFolderGroups(childId, groupIds);
			}

			yield* write((executor) => executor.delete(s.storyFolder).where(eq(s.storyFolder.id, folderId)));
		},
		assertAllowed,
	);
}

function* returnStoriesToOwners(folderId: string, projectId: string): Steps<void> {
	const stories = yield* rows((executor) =>
		executor
			.select({ storyId: s.storyFolderItem.storyId, chatUserId: s.chat.userId, storyUserId: s.story.userId })
			.from(s.storyFolderItem)
			.innerJoin(s.story, eq(s.story.id, s.storyFolderItem.storyId))
			.leftJoin(s.chat, eq(s.chat.id, s.story.chatId))
			.where(eq(s.storyFolderItem.folderId, folderId)),
	);
	for (const { storyId, chatUserId, storyUserId } of stories) {
		const storyOwnerId = chatUserId ?? storyUserId;
		if (storyOwnerId) {
			const privateFolderId = yield* ensurePrivateRootSteps(storyOwnerId, projectId);
			yield* placeStoryInFolder(storyId, privateFolderId, { storyOwnerId, projectId });
		}
	}
}

/** All-or-nothing, and a subfolder never shows without its team folder's groups while it is detached. */
export async function archiveFolders(
	projectId: string,
	folderIds: string[],
	assertAllowed?: FolderChangeCheck,
): Promise<void> {
	await inProjectFolderTransaction(
		projectId,
		function* () {
			for (const folderId of folderIds) {
				yield* archiveFolder(folderId);
			}
		},
		assertAllowed,
	);
}

export async function unarchiveFolders(
	userId: string,
	projectId: string,
	folderIds: string[],
	assertAllowed?: FolderChangeCheck,
): Promise<void> {
	await inProjectFolderTransaction(
		projectId,
		function* () {
			for (const folderId of folderIds) {
				yield* unarchiveFolder(userId, projectId, folderId);
			}
		},
		assertAllowed,
	);
}

function* archiveFolder(folderId: string): Steps<void> {
	yield* assertNotSystemFolder(folderId);
	const folderIds = yield* listDescendantFolderIdsSteps(folderId);
	const now = new Date();

	yield* write((executor) =>
		executor.update(s.storyFolder).set({ archivedAt: now }).where(inArray(s.storyFolder.id, folderIds)),
	);

	yield* detachFolder(folderId, null);

	const storyIds = yield* getStoryIdsInFolders(folderIds);
	if (storyIds.length > 0) {
		yield* write((executor) =>
			executor.update(s.story).set({ archivedAt: now }).where(inArray(s.story.id, storyIds)),
		);
	}
}

function* unarchiveFolder(userId: string, projectId: string, folderId: string): Steps<void> {
	const folderIds = yield* listDescendantFolderIdsSteps(folderId);

	yield* write((executor) =>
		executor.update(s.storyFolder).set({ archivedAt: null }).where(inArray(s.storyFolder.id, folderIds)),
	);

	const storyIds = yield* getStoryIdsInFolders(folderIds);
	if (storyIds.length > 0) {
		yield* write((executor) =>
			executor.update(s.story).set({ archivedAt: null }).where(inArray(s.story.id, storyIds)),
		);
	}

	const folder = yield* getFolderByIdSteps(folderId);
	if (!folder) {
		return;
	}
	const parentId = folder.visibility === 'private' ? yield* ensurePrivateRootSteps(userId, projectId) : null;
	yield* detachFolder(folderId, parentId);
}

/** A subfolder leaving its team folder on archive or restore keeps the team folder's groups. */
function* detachFolder(folderId: string, parentId: string | null): Steps<void> {
	const teamFolder = yield* findTeamFolderOfSteps(folderId);
	yield* write((executor) => executor.update(s.storyFolder).set({ parentId }).where(eq(s.storyFolder.id, folderId)));
	if (teamFolder && teamFolder.id !== folderId) {
		yield* insertFolderGroups(folderId, teamFolder.groupIds);
	}
}

export async function moveFolder(
	userId: string,
	projectId: string,
	id: string,
	newParentId: string | null,
	assertAllowed?: FolderChangeCheck,
): Promise<void> {
	await inProjectFolderTransaction(
		projectId,
		function* () {
			yield* assertNotSystemFolder(id);
			yield* relocateFolder(userId, projectId, id, newParentId);
		},
		assertAllowed,
	);
}

/** All-or-nothing, so a failing item never leaves part of the selection moved. */
export async function moveItemsToFolder(
	userId: string,
	projectId: string,
	items: { folderIds: string[]; stories: { storyId: string; storyOwnerId: string }[] },
	targetFolderId: string | null,
	assertAllowed?: FolderChangeCheck,
): Promise<void> {
	await inProjectFolderTransaction(
		projectId,
		function* () {
			for (const folderId of items.folderIds) {
				yield* assertNotSystemFolder(folderId);
			}
			for (const folderId of items.folderIds) {
				yield* relocateFolder(userId, projectId, folderId, targetFolderId);
			}
			for (const { storyId, storyOwnerId } of items.stories) {
				yield* placeStoryInFolder(storyId, targetFolderId, { storyOwnerId, projectId });
			}
		},
		assertAllowed,
	);
}

function* relocateFolder(userId: string, projectId: string, id: string, newParentId: string | null): Steps<void> {
	if (newParentId !== null && (yield* proposedParentChainContainsSteps(newParentId, id))) {
		throw new MoveFolderCycleError();
	}
	yield* assertParentNotArchived(newParentId);

	const newVisibility = yield* resolveFolderVisibility(newParentId);
	const oldFolder = yield* getFolderByIdSteps(id);
	const oldVisibility = oldFolder?.visibility ?? 'public';
	const parentAudience = yield* resolveFolderAudienceSteps(newParentId);
	const subtreeIds = yield* listDescendantFolderIdsSteps(id);
	const descendantIds = subtreeIds.filter((folderId) => folderId !== id);
	if (parentAudience.kind !== 'project' && (yield* holdsTeamFolder(descendantIds))) {
		throw new TeamFolderError(
			`"${oldFolder?.name}" contains a team folder, so it can only move into a folder open to the entire project.`,
		);
	}
	const oldAudiences = yield* resolveFolderAudiences(subtreeIds);

	yield* write((executor) =>
		executor
			.update(s.storyFolder)
			.set({ parentId: newParentId, visibility: newVisibility })
			.where(eq(s.storyFolder.id, id)),
	);

	if (oldVisibility !== newVisibility) {
		yield* write((executor) =>
			executor
				.update(s.storyFolder)
				.set({ visibility: newVisibility })
				.where(inArray(s.storyFolder.id, subtreeIds)),
		);
	}
	if (parentAudience.kind !== 'project') {
		yield* write((executor) =>
			executor.delete(s.storyFolderGroup).where(inArray(s.storyFolderGroup.folderId, subtreeIds)),
		);
	}

	yield* propagateFolderAudienceChanges(oldAudiences, projectId, userId);
}

/** Team folders cannot nest, so a folder's audience comes from at most one folder in its parent chain. */
function* resolveFolderAudiences(folderIds: string[]): Steps<Map<string, FolderAudience>> {
	const audiences = new Map<string, FolderAudience>();
	for (const folderId of folderIds) {
		audiences.set(folderId, yield* resolveFolderAudienceSteps(folderId));
	}
	return audiences;
}

function* propagateFolderAudienceChanges(
	previousAudiences: Map<string, FolderAudience>,
	projectId: string,
	userId: string,
): Steps<void> {
	for (const [folderId, previousAudience] of previousAudiences) {
		const audience = yield* resolveFolderAudienceSteps(folderId);
		if (!isSameAudience(previousAudience, audience)) {
			const storyIds = yield* getStoryIdsInFolders([folderId]);
			yield* propagateShareChange(storyIds, projectId, userId, { from: previousAudience, to: audience });
		}
	}
}

export async function ensureStoryPrivate(
	storyId: string,
	options: { storyOwnerId: string; projectId: string },
): Promise<void> {
	await runStepsInTransaction(function* () {
		const current = yield* getStoryFolderItemSteps(storyId);
		const currentVisibility = yield* resolveFolderVisibility(current?.folderId ?? null);
		if (currentVisibility === 'private') {
			return;
		}
		const privateFolderId = yield* ensurePrivateRootSteps(options.storyOwnerId, options.projectId);
		yield* placeStoryInFolder(storyId, privateFolderId, options);
	});
}

export async function moveStoryToFolder(
	storyId: string,
	folderId: string | null,
	options: { storyOwnerId: string; projectId: string; assertAllowed?: FolderChangeCheck },
	transaction?: DBTransaction,
): Promise<void> {
	if (transaction) {
		return runSteps(placeStoryInFolder(storyId, folderId, options), transaction);
	}
	await inProjectFolderTransaction(
		options.projectId,
		() => placeStoryInFolder(storyId, folderId, options),
		options.assertAllowed,
	);
}

/** Folder placement and share visibility must change together, otherwise a story can sit in a public folder unshared. */
function* placeStoryInFolder(
	storyId: string,
	folderId: string | null,
	options: { storyOwnerId: string; projectId: string },
): Steps<void> {
	const previous = yield* getStoryFolderItemSteps(storyId);
	const previousAudience = yield* resolveFolderAudienceSteps(previous?.folderId ?? null);
	yield* setStoryFolderSteps(storyId, folderId);

	const audience = yield* resolveFolderAudienceSteps(folderId);
	yield* propagateShareChange([storyId], options.projectId, options.storyOwnerId, {
		from: previousAudience,
		to: audience,
	});
}

/**
 * Same as `moveStoryToFolder` between two private folders, inside the caller's SQLite transaction: the story stays
 * private, so it only loses a project-wide share and its delivery keeps to whom the share still reaches.
 */
export function moveStoryBetweenPrivateFoldersSqlite(
	storyId: string,
	folderId: string,
	projectId: string,
	transaction: DBTransaction,
): void {
	setStoryFolderSqlite(storyId, folderId, transaction);
	const unshared = deleteProjectWideShares([storyId], transaction).all();
	storyDeliveryQueries.disableAndResetRecipientsSqlite(
		unshared.map((share) => share.storyId),
		transaction,
	);
	keepDeliveryRecipientsWithinShareSqlite([storyId], projectId, transaction);
}

/** Files the story without touching who it is shared with, for callers that already set that access. */
export async function setStoryFolder(
	storyId: string,
	folderId: string | null,
	executor: DBExecutor = db,
): Promise<void> {
	await runSteps(setStoryFolderSteps(storyId, folderId), executor);
}

function* setStoryFolderSteps(storyId: string, folderId: string | null): Steps<void> {
	yield* write((executor) => deleteStoryFolderItem(storyId, executor));
	if (folderId) {
		yield* write((executor) => insertStoryFolderItem(storyId, folderId, executor));
	}
}

function setStoryFolderSqlite(storyId: string, folderId: string, transaction: DBTransaction): void {
	deleteStoryFolderItem(storyId, transaction).run();
	insertStoryFolderItem(storyId, folderId, transaction).run();
}

function deleteStoryFolderItem(storyId: string, executor: DBExecutor) {
	return executor.delete(s.storyFolderItem).where(eq(s.storyFolderItem.storyId, storyId));
}

function insertStoryFolderItem(storyId: string, folderId: string, executor: DBExecutor) {
	return executor.insert(s.storyFolderItem).values({ storyId, folderId });
}

/**
 * A story losing its share also loses its delivery, which would otherwise reach every project member. A narrower
 * share keeps the delivery for the recipients it still reaches.
 */
function* propagateShareChange(
	storyIds: string[],
	projectId: string,
	ownerId: string,
	change: { from: FolderAudience; to: FolderAudience },
): Steps<void> {
	if (storyIds.length === 0) {
		return;
	}

	const groupIds = audienceGroupIds(change.to);
	const removedGroupIds = audienceGroupIds(change.from).filter((groupId) => !groupIds.includes(groupId));
	if (change.to.kind === 'groups') {
		yield* shareWithTeamGroups(storyIds, projectId, ownerId, { groupIds, removedGroupIds });
		if (change.from.kind === 'project' || removedGroupIds.length > 0) {
			yield* keepDeliveryRecipientsWithinShareSteps(storyIds, projectId);
		}
		return;
	}

	if (change.to.kind === 'project') {
		const existing = yield* selectStoryShares(storyIds, projectId);
		const byStoryId = new Map(existing.map((row) => [row.storyId, row]));

		for (const storyId of storyIds) {
			const row = byStoryId.get(storyId);
			if (!row) {
				yield* write((executor) =>
					executor
						.insert(s.sharedStory)
						.values({ storyId, projectId, userId: ownerId, visibility: 'project' }),
				);
			} else if (row.visibility === 'specific') {
				yield* write((executor) =>
					executor.update(s.sharedStory).set({ visibility: 'project' }).where(eq(s.sharedStory.id, row.id)),
				);
				yield* write((executor) =>
					executor.delete(s.sharedStoryAccess).where(eq(s.sharedStoryAccess.sharedStoryId, row.id)),
				);
				yield* write((executor) =>
					executor.delete(s.sharedStoryGroupAccess).where(eq(s.sharedStoryGroupAccess.sharedStoryId, row.id)),
				);
			}
		}
	} else {
		const unsharedProjectWide = yield* rows((executor) => deleteProjectWideShares(storyIds, executor));
		const unsharedFromGroups = yield* revokeTeamGroups(storyIds, projectId, removedGroupIds);
		const unsharedStoryIds = [...unsharedProjectWide.map((share) => share.storyId), ...unsharedFromGroups];
		yield* call({
			sync: (transaction) => storyDeliveryQueries.disableAndResetRecipientsSqlite(unsharedStoryIds, transaction),
			promise: (executor) => storyDeliveryQueries.disableAndResetRecipients(unsharedStoryIds, executor),
		});
		yield* keepDeliveryRecipientsWithinShareSteps(storyIds, projectId);
	}
}

/** A delivery grants its recipients access to the story, so it must not name anyone the share no longer reaches. */
export async function keepDeliveryRecipientsWithinShare(
	storyIds: string[],
	projectId: string,
	executor: DBExecutor = db,
): Promise<void> {
	await runSteps(keepDeliveryRecipientsWithinShareSteps(storyIds, projectId), executor);
}

function* keepDeliveryRecipientsWithinShareSteps(storyIds: string[], projectId: string): Steps<void> {
	for (const storyId of storyIds) {
		const delivery = yield* call({
			sync: (transaction) => storyDeliveryQueries.getByStoryIdSqlite(storyId, transaction),
			promise: (executor) => storyDeliveryQueries.getByStoryId(storyId, executor),
		});
		if (delivery?.recipientMode !== 'specific') {
			continue;
		}
		const share = yield* call({
			sync: (transaction) => getSharedStoryInfoSqlite(storyId, projectId, transaction),
			promise: (executor) => getSharedStoryInfo(storyId, projectId, executor),
		});
		const allowedUserIds = share ? yield* sharedStoryAllowedUserIds(share.id) : [];
		const allowedGroupIds = share ? yield* sharedStoryAllowedGroupIds(share.id) : [];
		const groupMemberIds = yield* call({
			sync: (transaction) => listUserIdsInGroupsSqlite(allowedGroupIds, transaction),
			promise: (executor) => listUserIdsInGroups(allowedGroupIds, executor),
		});
		const ownerId = yield* call({
			sync: (transaction) => getStoryOwnerIdSqlite(storyId, transaction),
			promise: (executor) => getStoryOwnerId(storyId, executor),
		});
		const reachedUserIds = new Set([...allowedUserIds, ...groupMemberIds, ownerId]);
		const unreachedUserIds = delivery.recipientUserIds.filter((userId) => !reachedUserIds.has(userId));
		const adminIds = share ? yield* adminsSeeingSharedStory(share.id, unreachedUserIds) : [];
		const recipients = deliveryRecipientsWithinShare(delivery, { reachedUserIds, adminIds, allowedGroupIds });
		if (!recipients) {
			continue;
		}
		if (recipients.userIds.length === 0 && recipients.groupIds.length === 0) {
			yield* call({
				sync: (transaction) => storyDeliveryQueries.disableAndResetRecipientsSqlite([storyId], transaction),
				promise: (executor) => storyDeliveryQueries.disableAndResetRecipients([storyId], executor),
			});
		} else {
			yield* call({
				sync: (transaction) => storyDeliveryQueries.setRecipientsSqlite(storyId, recipients, transaction),
				promise: (executor) => storyDeliveryQueries.setRecipients(storyId, recipients, executor),
			});
		}
	}
}

function sharedStoryAllowedUserIds(sharedStoryId: string): Steps<string[]> {
	return call({
		sync: (transaction) => getSharedStoryAllowedUserIdsSqlite(sharedStoryId, transaction),
		promise: (executor) => getSharedStoryAllowedUserIds(sharedStoryId, executor),
	});
}

function sharedStoryAllowedGroupIds(sharedStoryId: string): Steps<string[]> {
	return call({
		sync: (transaction) => getSharedStoryAllowedGroupIdsSqlite(sharedStoryId, transaction),
		promise: (executor) => getSharedStoryAllowedGroupIds(sharedStoryId, executor),
	});
}

function adminsSeeingSharedStory(sharedStoryId: string, userIds: string[]): Steps<string[]> {
	return call({
		sync: (transaction) => listAdminsSeeingSharedStorySqlite(sharedStoryId, userIds, transaction),
		promise: (executor) => listAdminsSeeingSharedStory(sharedStoryId, userIds, executor),
	});
}

function keepDeliveryRecipientsWithinShareSqlite(
	storyIds: string[],
	projectId: string,
	transaction: DBTransaction,
): void {
	for (const storyId of storyIds) {
		const delivery = storyDeliveryQueries.getByStoryIdSqlite(storyId, transaction);
		if (delivery?.recipientMode !== 'specific') {
			continue;
		}
		const share = getSharedStoryInfoSqlite(storyId, projectId, transaction);
		const allowedUserIds = share ? getSharedStoryAllowedUserIdsSqlite(share.id, transaction) : [];
		const allowedGroupIds = share ? getSharedStoryAllowedGroupIdsSqlite(share.id, transaction) : [];
		const reachedUserIds = new Set([
			...allowedUserIds,
			...listUserIdsInGroupsSqlite(allowedGroupIds, transaction),
			getStoryOwnerIdSqlite(storyId, transaction),
		]);
		const unreachedUserIds = delivery.recipientUserIds.filter((userId) => !reachedUserIds.has(userId));
		const adminIds = share ? listAdminsSeeingSharedStorySqlite(share.id, unreachedUserIds, transaction) : [];
		const recipients = deliveryRecipientsWithinShare(delivery, { reachedUserIds, adminIds, allowedGroupIds });
		if (!recipients) {
			continue;
		}
		if (recipients.userIds.length === 0 && recipients.groupIds.length === 0) {
			storyDeliveryQueries.disableAndResetRecipientsSqlite([storyId], transaction);
		} else {
			storyDeliveryQueries.setRecipientsSqlite(storyId, recipients, transaction);
		}
	}
}

/** The delivery's recipients the share still reaches, or `null` when it reaches them all. */
function deliveryRecipientsWithinShare(
	delivery: Pick<DBStoryDelivery, 'recipientUserIds' | 'recipientGroupIds'>,
	reach: { reachedUserIds: Set<string | undefined>; adminIds: string[]; allowedGroupIds: string[] },
): { userIds: string[]; groupIds: string[] } | null {
	const userIds = delivery.recipientUserIds.filter(
		(userId) => reach.reachedUserIds.has(userId) || reach.adminIds.includes(userId),
	);
	const groupIds = delivery.recipientGroupIds.filter((groupId) => reach.allowedGroupIds.includes(groupId));
	if (userIds.length === delivery.recipientUserIds.length && groupIds.length === delivery.recipientGroupIds.length) {
		return null;
	}
	return { userIds, groupIds };
}

function deleteProjectWideShares(storyIds: string[], executor: DBExecutor) {
	return executor
		.delete(s.sharedStory)
		.where(and(inArray(s.sharedStory.storyId, storyIds), eq(s.sharedStory.visibility, 'project')))
		.returning({ storyId: s.sharedStory.storyId });
}

function selectStoryShares(
	storyIds: string[],
	projectId: string,
): Steps<Pick<DBSharedStory, 'storyId' | 'id' | 'visibility'>[]> {
	return rows((executor) =>
		executor
			.select({ storyId: s.sharedStory.storyId, id: s.sharedStory.id, visibility: s.sharedStory.visibility })
			.from(s.sharedStory)
			.where(and(inArray(s.sharedStory.storyId, storyIds), eq(s.sharedStory.projectId, projectId))),
	);
}

/** A team folder shares its stories with its groups only, keeping the people they were already shared with. */
function* shareWithTeamGroups(
	storyIds: string[],
	projectId: string,
	ownerId: string,
	groups: { groupIds: string[]; removedGroupIds: string[] },
): Steps<void> {
	const existing = yield* selectStoryShares(storyIds, projectId);
	const byStoryId = new Map(existing.map((row) => [row.storyId, row]));

	for (const storyId of storyIds) {
		const row = byStoryId.get(storyId);
		const shareId = row ? row.id : yield* createSpecificShare(storyId, projectId, ownerId);
		if (row?.visibility === 'project') {
			yield* write((executor) =>
				executor.update(s.sharedStory).set({ visibility: 'specific' }).where(eq(s.sharedStory.id, shareId)),
			);
		}
		if (groups.removedGroupIds.length > 0) {
			yield* write((executor) =>
				executor
					.delete(s.sharedStoryGroupAccess)
					.where(
						and(
							eq(s.sharedStoryGroupAccess.sharedStoryId, shareId),
							inArray(s.sharedStoryGroupAccess.groupId, groups.removedGroupIds),
						),
					),
			);
		}
		yield* write((executor) =>
			executor
				.insert(s.sharedStoryGroupAccess)
				.values(groups.groupIds.map((groupId) => ({ sharedStoryId: shareId, groupId })))
				.onConflictDoNothing(),
		);
	}
}

function* createSpecificShare(storyId: string, projectId: string, ownerId: string): Steps<string> {
	const [share] = yield* rows((executor) =>
		executor
			.insert(s.sharedStory)
			.values({ storyId, projectId, userId: ownerId, visibility: 'specific' })
			.returning({ id: s.sharedStory.id }),
	);
	return share.id;
}

/** Leaving a team folder takes the story away from its groups, and unshares it when nobody else is left. */
function* revokeTeamGroups(storyIds: string[], projectId: string, removedGroupIds: string[]): Steps<string[]> {
	if (removedGroupIds.length === 0) {
		return [];
	}
	const shares = yield* rows((executor) =>
		executor
			.select({ id: s.sharedStory.id })
			.from(s.sharedStory)
			.where(and(inArray(s.sharedStory.storyId, storyIds), eq(s.sharedStory.projectId, projectId))),
	);
	const shareIds = shares.map((share) => share.id);
	if (shareIds.length === 0) {
		return [];
	}
	yield* write((executor) =>
		executor
			.delete(s.sharedStoryGroupAccess)
			.where(
				and(
					inArray(s.sharedStoryGroupAccess.sharedStoryId, shareIds),
					inArray(s.sharedStoryGroupAccess.groupId, removedGroupIds),
				),
			),
	);
	const unshared = yield* rows((executor) =>
		executor
			.delete(s.sharedStory)
			.where(
				and(
					inArray(s.sharedStory.id, shareIds),
					eq(s.sharedStory.visibility, 'specific'),
					sql`not exists (select 1 from ${s.sharedStoryAccess} where ${s.sharedStoryAccess.sharedStoryId} = ${s.sharedStory.id})`,
					sql`not exists (select 1 from ${s.sharedStoryGroupAccess} where ${s.sharedStoryGroupAccess.sharedStoryId} = ${s.sharedStory.id})`,
				),
			)
			.returning({ storyId: s.sharedStory.storyId }),
	);
	return unshared.map((share) => share.storyId);
}

export async function getStoryFolderItem(
	storyId: string,
	executor: DBExecutor = db,
): Promise<{ folderId: string } | null> {
	const [row] = await selectStoryFolderItem(storyId, executor).execute();
	return row ?? null;
}

export function getStoryFolderItemSqlite(storyId: string, transaction: DBTransaction): { folderId: string } | null {
	return selectStoryFolderItem(storyId, transaction).get() ?? null;
}

function* getStoryFolderItemSteps(storyId: string): Steps<{ folderId: string } | null> {
	const [item] = yield* rows((executor) => selectStoryFolderItem(storyId, executor));
	return item ?? null;
}

function selectStoryFolderItem(storyId: string, executor: DBExecutor) {
	return executor
		.select({ folderId: s.storyFolderItem.folderId })
		.from(s.storyFolderItem)
		.where(eq(s.storyFolderItem.storyId, storyId))
		.limit(1);
}

export async function listFolderItemsForProject(
	viewer: FolderViewer,
	projectId: string,
): Promise<{ storyId: string; folderId: string }[]> {
	const folderIds = (await listVisibleFolders(viewer, projectId)).map((folder) => folder.id);
	if (folderIds.length === 0) {
		return [];
	}
	return db
		.select({
			storyId: s.storyFolderItem.storyId,
			folderId: s.storyFolderItem.folderId,
		})
		.from(s.storyFolderItem)
		.where(inArray(s.storyFolderItem.folderId, folderIds))
		.execute();
}

/** The folder the user last created, or last shared one of their stories in. */
export async function getLastUsedFolderId(userId: string, projectId: string): Promise<string | null> {
	const [[created], [shared]] = await Promise.all([
		db
			.select({ folderId: s.storyFolder.id, usedAt: s.storyFolder.createdAt })
			.from(s.storyFolder)
			.where(
				and(
					eq(s.storyFolder.ownerId, userId),
					eq(s.storyFolder.projectId, projectId),
					isNull(s.storyFolder.systemType),
					isNull(s.storyFolder.archivedAt),
				),
			)
			.orderBy(desc(s.storyFolder.createdAt))
			.limit(1)
			.execute(),
		db
			.select({ folderId: s.storyFolderItem.folderId, usedAt: s.sharedStory.createdAt })
			.from(s.sharedStory)
			.innerJoin(s.storyFolderItem, eq(s.storyFolderItem.storyId, s.sharedStory.storyId))
			.innerJoin(s.storyFolder, eq(s.storyFolder.id, s.storyFolderItem.folderId))
			.where(
				and(
					eq(s.sharedStory.userId, userId),
					eq(s.sharedStory.projectId, projectId),
					isNull(s.storyFolder.archivedAt),
				),
			)
			.orderBy(desc(s.sharedStory.createdAt))
			.limit(1)
			.execute(),
	]);
	if (!created || !shared) {
		return created?.folderId ?? shared?.folderId ?? null;
	}
	return created.usedAt >= shared.usedAt ? created.folderId : shared.folderId;
}

/**
 * Makes the given public folders the team folders of a group, then reshares the stories of every folder whose
 * audience changed. A team folder cannot sit inside, or contain, another one.
 */
export async function setGroupTeamFolders(
	projectId: string,
	groupId: string,
	folderIds: string[],
	actorId: string,
): Promise<void> {
	await inProjectFolderTransaction(projectId, function* () {
		const currentFolderIds = yield* listGroupFolderIdsSteps(groupId);
		const wantedFolderIds = [...new Set(folderIds)];
		const addedFolderIds = wantedFolderIds.filter((folderId) => !currentFolderIds.includes(folderId));
		const removedFolderIds = currentFolderIds.filter((folderId) => !wantedFolderIds.includes(folderId));
		const affectedFolderIds: string[] = [];
		for (const folderId of [...addedFolderIds, ...removedFolderIds]) {
			affectedFolderIds.push(...(yield* listDescendantFolderIdsSteps(folderId)));
		}
		const previousAudiences = yield* resolveFolderAudiences(affectedFolderIds);

		if (removedFolderIds.length > 0) {
			yield* write((executor) =>
				executor
					.delete(s.storyFolderGroup)
					.where(
						and(
							eq(s.storyFolderGroup.groupId, groupId),
							inArray(s.storyFolderGroup.folderId, removedFolderIds),
						),
					),
			);
		}
		for (const folderId of addedFolderIds) {
			yield* assertCanBecomeTeamFolder(folderId, projectId);
			yield* insertFolderGroups(folderId, [groupId]);
		}

		yield* propagateFolderAudienceChanges(previousAudiences, projectId, actorId);
	});
}

/** Archived team folders are left out: the group editor does not list them, so a save must not take them away. */
export async function listGroupFolderIds(groupId: string, executor: DBExecutor = db): Promise<string[]> {
	return runSteps(listGroupFolderIdsSteps(groupId), executor);
}

function* listGroupFolderIdsSteps(groupId: string): Steps<string[]> {
	const folders = yield* rows((executor) =>
		executor
			.select({ folderId: s.storyFolderGroup.folderId })
			.from(s.storyFolderGroup)
			.innerJoin(s.storyFolder, eq(s.storyFolder.id, s.storyFolderGroup.folderId))
			.where(and(eq(s.storyFolderGroup.groupId, groupId), isNull(s.storyFolder.archivedAt))),
	);
	return folders.map((folder) => folder.folderId);
}

/** The team folders that would be left without any group if the group were deleted. */
export async function listFolderNamesOnlyOwnedByGroup(groupId: string): Promise<string[]> {
	const rows = await db
		.select({ name: s.storyFolder.name, archivedAt: s.storyFolder.archivedAt })
		.from(s.storyFolderGroup)
		.innerJoin(s.storyFolder, eq(s.storyFolder.id, s.storyFolderGroup.folderId))
		.where(
			and(
				eq(s.storyFolderGroup.groupId, groupId),
				sql`(select count(*) from ${s.storyFolderGroup} as other where other.folder_id = ${s.storyFolderGroup.folderId}) = 1`,
			),
		)
		.orderBy(asc(s.storyFolder.name))
		.execute();
	return rows.map((row) => (row.archivedAt ? `${row.name} (archived)` : row.name));
}

function* assertCanBecomeTeamFolder(folderId: string, projectId: string): Steps<void> {
	const folder = yield* getFolderByIdSteps(folderId);
	if (!folder || folder.projectId !== projectId) {
		throw new TeamFolderError('Folder not found.');
	}
	if (folder.visibility !== 'public' || folder.systemType !== null || folder.archivedAt !== null) {
		throw new TeamFolderError('Only active public folders can be team folders.');
	}
	const teamFolder = yield* findTeamFolderOfSteps(folderId);
	if (teamFolder && teamFolder.id !== folderId) {
		throw new TeamFolderError(`"${folder.name}" is already inside a team folder.`);
	}
	const descendantIds = (yield* listDescendantFolderIdsSteps(folderId)).filter((id) => id !== folderId);
	if (yield* holdsTeamFolder(descendantIds)) {
		throw new TeamFolderError(`"${folder.name}" already contains a team folder.`);
	}
}

function* holdsTeamFolder(folderIds: string[]): Steps<boolean> {
	if (folderIds.length === 0) {
		return false;
	}
	const [teamFolder] = yield* rows((executor) =>
		executor
			.select({ folderId: s.storyFolderGroup.folderId })
			.from(s.storyFolderGroup)
			.where(inArray(s.storyFolderGroup.folderId, folderIds))
			.limit(1),
	);
	return teamFolder !== undefined;
}

function* insertFolderGroups(folderId: string, groupIds: string[]): Steps<void> {
	if (groupIds.length === 0) {
		return;
	}
	yield* write((executor) =>
		executor
			.insert(s.storyFolderGroup)
			.values(groupIds.map((groupId) => ({ folderId, groupId })))
			.onConflictDoNothing(),
	);
}

function* listChildFolderIds(folderId: string): Steps<string[]> {
	const children = yield* rows((executor) =>
		executor.select({ id: s.storyFolder.id }).from(s.storyFolder).where(eq(s.storyFolder.parentId, folderId)),
	);
	return children.map((child) => child.id);
}

function* resolveFolderVisibility(folderId: string | null): Steps<FolderVisibility> {
	if (folderId === null) {
		return 'public';
	}
	const folder = yield* getFolderByIdSteps(folderId);
	return folder?.visibility ?? 'public';
}

/** Folder listings resolve team groups through active ancestors only, so an active folder must not sit in an archived one. */
function* assertParentNotArchived(parentId: string | null): Steps<void> {
	const parent = parentId ? yield* getFolderByIdSteps(parentId) : null;
	if (parent?.archivedAt != null) {
		throw new ArchivedFolderError();
	}
}

function* assertNotSystemFolder(folderId: string): Steps<void> {
	const folder = yield* getFolderByIdSteps(folderId);
	if (folder?.systemType != null) {
		throw new SystemFolderError();
	}
}

async function listDescendantFolderIds(rootFolderId: string): Promise<string[]> {
	return runSteps(listDescendantFolderIdsSteps(rootFolderId));
}

function* listDescendantFolderIdsSteps(rootFolderId: string): Steps<string[]> {
	const visited = new Set<string>([rootFolderId]);
	let frontier: string[] = [rootFolderId];

	while (frontier.length > 0) {
		const parentIds = frontier;
		const children = yield* rows((executor) =>
			executor
				.select({ id: s.storyFolder.id })
				.from(s.storyFolder)
				.where(inArray(s.storyFolder.parentId, parentIds)),
		);

		const nextFrontier: string[] = [];
		for (const { id } of children) {
			if (!visited.has(id)) {
				visited.add(id);
				nextFrontier.push(id);
			}
		}
		frontier = nextFrontier;
	}

	return Array.from(visited);
}

function* getStoryIdsInFolders(folderIds: string[]): Steps<string[]> {
	if (folderIds.length === 0) {
		return [];
	}

	const items = yield* rows((executor) =>
		executor
			.select({ storyId: s.storyFolderItem.storyId })
			.from(s.storyFolderItem)
			.where(inArray(s.storyFolderItem.folderId, folderIds)),
	);

	return items.map((item) => item.storyId);
}

/**
 * Runs changes to who a project's folders and stories are shared with one at a time, so the checks made inside still
 * hold when the change is written. `work` must not take this lock again.
 */
export function withProjectFolderLock<T>(projectId: string, work: () => Promise<T>): Promise<T> {
	return withKeyedLock(`story-folders:${projectId}`, work);
}

function inProjectFolderTransaction<T>(
	projectId: string,
	work: () => Steps<T>,
	assertAllowed?: FolderChangeCheck,
): Promise<T> {
	return withProjectFolderLock(projectId, async () => {
		await assertAllowed?.();
		return runStepsInTransaction(work);
	});
}

export async function proposedParentChainContains(
	startParentId: string,
	folderId: string,
	executor: DBExecutor = db,
): Promise<boolean> {
	return runSteps(proposedParentChainContainsSteps(startParentId, folderId), executor);
}

function* proposedParentChainContainsSteps(startParentId: string, folderId: string): Steps<boolean> {
	let currentId: string | null = startParentId;
	const visited = new Set<string>();

	while (currentId) {
		if (currentId === folderId || visited.has(currentId)) {
			return true;
		}
		visited.add(currentId);

		const parentOf: string = currentId;
		const [row] = yield* rows((executor) =>
			executor
				.select({ parentId: s.storyFolder.parentId })
				.from(s.storyFolder)
				.where(eq(s.storyFolder.id, parentOf))
				.limit(1),
		);

		currentId = row?.parentId ?? null;
	}

	return false;
}
