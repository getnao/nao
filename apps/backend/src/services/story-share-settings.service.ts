import {
	type RowSecurityBypassStatus,
	SHARE_ROLES,
	type ShareRole,
	type UserRole,
	type Visibility,
} from '@nao/shared/types';
import { TRPCError } from '@trpc/server';

import type { DBStory } from '../db/abstractSchema';
import * as projectQueries from '../queries/project.queries';
import * as sharedStoryQueries from '../queries/shared-story.queries';
import * as storyQueries from '../queries/story.queries';
import * as storyFolderQueries from '../queries/story-folder.queries';
import * as userGroupQueries from '../queries/user-group.queries';
import { withKeyedLock } from '../utils/keyed-lock';
import { logActivity } from './activity';
import {
	askAdminsToReviewRowSecurity,
	describeStoryAudience,
	notifyRowSecurityBypassDecided,
	notifyRowSecurityBypassRequested,
	notifySharedItem,
	withdrawRowSecurityReviews,
} from './notification.service';
import { assertCanShareToProject, assertCanShareWith } from './project-sharing.service';
import { assertShareableUserGroupIds } from './shareable-user-groups.service';
import { unshareStory } from './shared-story.service';
import { teardownStoryDelivery } from './story-delivery.service';
import { assertStoryNotBeingEdited } from './story-folder-access.service';
import { getFolderViewer } from './story-folder-viewer.service';
import {
	assertCanInviteStoryGuests,
	assertProjectAllowsStoryGuests,
	canInviteStoryGuests,
	sendStoryGuestInvites,
} from './story-guest.service';
import { hasProjectRowPolicies } from './user-group-context-access.service';

export type ShareActor = { id: string; name: string; role: UserRole | null; projectId: string };

export type StoryShareSettings = {
	storyId: string;
	canManage: boolean;
	isShared: boolean;
	visibility: Visibility;
	projectRole: ShareRole;
	owner: storyQueries.StoryOwner | null;
	users: sharedStoryQueries.SharedStoryUserGrant[];
	groups: sharedStoryQueries.SharedStoryGroupGrant[];
	guests: sharedStoryQueries.SharedStoryGuestGrant[];
	canInviteGuests: boolean;
	knownGuestEmails: string[];
	folderId: string | null;
	lastUsedFolderId: string | null;
	rowSecurity: {
		hasPolicies: boolean;
		bypass: RowSecurityBypassStatus | null;
		canApprove: boolean;
	};
};

export type ShareGrantChange = sharedStoryQueries.SharedStoryRoleGrant;

export type StoryShareChange = {
	visibility: Visibility;
	projectRole: ShareRole;
	users: ShareGrantChange[];
	groups: ShareGrantChange[];
	guests?: string[];
	notify: boolean;
	folderId?: string | null;
	bypassRowSecurity?: boolean;
};

export async function getStoryShareSettings(story: DBStory, actor: ShareActor): Promise<StoryShareSettings> {
	await assertCanSeeStoryShare(story, actor);
	const [owner, share, folderItem, lastUsedFolderId, hasRowPolicies] = await Promise.all([
		storyQueries.getStoryOwner(story.id),
		sharedStoryQueries.getSharedStoryInfo(story.id, actor.projectId),
		storyFolderQueries.getStoryFolderItem(story.id),
		storyFolderQueries.getLastUsedFolderId(actor.id, actor.projectId),
		hasProjectRowPolicies(actor.projectId),
	]);
	const canManage = canManageStoryShare(owner?.id, actor);
	const canInviteGuests = canManage && (await canInviteStoryGuests(actor));
	const [users, groups, guests, knownGuestEmails] = await Promise.all([
		share ? sharedStoryQueries.listSharedStoryUserGrants(share.id) : [],
		share && share.visibility !== 'project' ? sharedStoryQueries.listSharedStoryGroupGrants(share.id) : [],
		canManage && share ? sharedStoryQueries.listSharedStoryGuests(share.id) : [],
		canInviteGuests
			? sharedStoryQueries.listKnownGuestEmailsForUser(actor.projectId, actor.id)
			: Promise.resolve([] as string[]),
	]);
	return {
		storyId: story.id,
		canManage,
		isShared:
			share !== null &&
			(share.visibility === 'project' || users.length > 0 || groups.length > 0 || guests.length > 0),
		visibility: share?.visibility ?? 'specific',
		projectRole: share?.projectRole ?? 'viewer',
		owner,
		users,
		groups,
		guests,
		canInviteGuests,
		knownGuestEmails,
		folderId: folderItem?.folderId ?? null,
		lastUsedFolderId,
		rowSecurity: {
			hasPolicies: hasRowPolicies,
			bypass: share?.rowSecurityBypass ?? null,
			canApprove: actor.role === 'admin',
		},
	};
}

/**
 * Replaces who can access the story with the given state, sharing or unsharing it as needed. Folder changes wait,
 * so the folder checked against the share cannot change audience before the story is filed there. Guest invites are
 * emailed once the folder lock is released, so a slow mail server never holds up the project's folders; the story's
 * own lock stays held, so a second save of the story waits to see whether those invites went out.
 */
export async function saveStoryShareSettings(
	story: DBStory,
	actor: ShareActor,
	change: StoryShareChange,
): Promise<void> {
	await withKeyedLock(`story-share:${story.id}`, async () => {
		const addedGuests = await storyFolderQueries.withProjectFolderLock(actor.projectId, () =>
			replaceStoryAccess(story, actor, change),
		);
		await inviteAddedGuests(story, actor, addedGuests);
	});
}

type AddedGuest = { id: string; email: string };

async function replaceStoryAccess(story: DBStory, actor: ShareActor, change: StoryShareChange): Promise<AddedGuest[]> {
	await assertFolderChangeAllowed(story.id, change.folderId);
	const ownerId = await storyQueries.getStoryOwnerId(story.id);
	const guests = await resolveGuestEmails(actor.projectId, change.guests ?? []);
	const memberGuests = guests.flatMap((guest) => (guest.userId && guest.userId !== ownerId ? [guest.userId] : []));
	const externalGuests = guests.filter((guest) => guest.userId === null).map((guest) => guest.email);
	const existingShare = await sharedStoryQueries.getSharedStoryInfo(story.id, actor.projectId);
	await assertNewGuestInvitesAllowed(actor, existingShare?.id ?? null, externalGuests);
	const users = [
		...change.users.filter((user) => user.id !== ownerId),
		...memberGuests.map((userId) => ({ id: userId, role: 'viewer' as const })),
	].filter((user, index, list) => list.findIndex((other) => other.id === user.id) === index);
	const groups = change.visibility === 'project' ? [] : change.groups;
	const recipients = { userIds: users.map((user) => user.id), groupIds: groups.map((group) => group.id) };

	if (
		change.visibility === 'specific' &&
		recipients.userIds.length === 0 &&
		recipients.groupIds.length === 0 &&
		externalGuests.length === 0
	) {
		if (change.folderId !== undefined) {
			await assertFolderFitsShare(change.folderId, { ...change, groups }, ownerId, actor);
		}
		await revokeGuestsOrUnshare(story, actor);
		if (change.folderId !== undefined) {
			await storyFolderQueries.setStoryFolder(story.id, change.folderId);
		}
		return [];
	}
	if (change.visibility === 'project') {
		await assertCanShareToProject(actor.projectId, actor.id);
	}
	if (change.folderId !== undefined) {
		await assertFolderFitsShare(change.folderId, { ...change, groups }, ownerId, actor);
	}
	const newRecipients = await listNewRecipients(existingShare?.id ?? null, recipients);
	await assertShareableUserGroupIds(actor.projectId, newRecipients.groupIds);
	await assertCanShareWith(actor.projectId, actor.id, newRecipients);
	const previousRowSecurityBypass = existingShare?.rowSecurityBypass ?? null;
	const rowSecurityBypass = await resolveRowSecurityBypass(previousRowSecurityBypass, change, actor, {
		reachesNewPeople: reachesNewPeople(existingShare, change, newRecipients),
	});

	const share = existingShare ?? (await createStoryShare(story, actor, ownerId));
	const wasProjectWide = share.visibility === 'project';
	const previousProjectRole = share.projectRole;
	const affectedUserIds = await listAffectedUserIds(share.id, users, groups);
	const previousRoles = await effectiveRoles(story.id, affectedUserIds);
	const isSaved = await sharedStoryQueries.replaceSharedStoryAccess(
		share.id,
		{ visibility: change.visibility, projectRole: change.projectRole, rowSecurityBypass, users, groups },
		{ userId: share.userId, rowSecurityBypass: share.rowSecurityBypass },
	);
	if (!isSaved) {
		throw new TRPCError({ code: 'CONFLICT', message: "This story's sharing changed meanwhile. Try again." });
	}
	if (change.folderId !== undefined) {
		await storyFolderQueries.setStoryFolder(story.id, change.folderId);
	} else {
		await refileIfFolderStopsFitting(story, actor, ownerId, { ...change, groups });
	}
	if (change.visibility === 'specific') {
		await storyFolderQueries.keepDeliveryRecipientsWithinShare([story.id], actor.projectId);
	}
	if (rowSecurityBypass === 'pending') {
		askAdminsToReviewRowSecurity({ projectId: actor.projectId, requesterId: actor.id, storyIds: [story.id] });
	}
	if (actor.role === 'admin' && rowSecurityBypass !== previousRowSecurityBypass && rowSecurityBypass !== 'pending') {
		tellOwnerOfRowSecurityDecision(story, actor, ownerId, rowSecurityBypass === 'approved');
	} else if (previousRowSecurityBypass === 'pending' && rowSecurityBypass === null) {
		await withdrawRowSecurityReviews(actor.projectId, [story.id]);
	}
	const addedGuests = await sharedStoryQueries.replaceSharedStoryGuests(share.id, externalGuests, actor.id);

	const currentRoles = await effectiveRoles(story.id, affectedUserIds);
	const changes = diffRecipientRoles(previousRoles, currentRoles, actor.id);
	for (const role of SHARE_ROLES) {
		notifyRoleChange(story, actor, changes.changedTo[role], role);
	}
	if (change.visibility === 'project') {
		if (!wasProjectWide) {
			notifyProject(story, actor, change.projectRole, change.notify);
		} else if (previousProjectRole !== change.projectRole) {
			const alreadyTold = [...changes.changedTo.viewer, ...changes.changedTo.editor, actor.id, ownerId ?? ''];
			await notifyProjectRoleChange(story, actor, {
				previous: { projectRole: previousProjectRole, roles: previousRoles },
				current: { projectRole: change.projectRole, roles: currentRoles },
				excludedUserIds: alreadyTold,
			});
		}
		return addedGuests;
	}
	for (const role of SHARE_ROLES) {
		notifyNewRecipients(story, actor, changes.added[role], role, change.notify);
	}
	return addedGuests;
}

/** A guest whose invite did not send is removed again, so saving once more invites and emails them. */
async function inviteAddedGuests(story: DBStory, actor: ShareActor, guests: AddedGuest[]): Promise<void> {
	const failedInvites = await sendStoryGuestInvites(guests, { sharerName: actor.name, storyTitle: story.title });
	if (failedInvites.length === 0) {
		return;
	}
	await sharedStoryQueries.revokeSharedStoryGuests(failedInvites.map((guest) => guest.id));
	throw new TRPCError({
		code: 'INTERNAL_SERVER_ERROR',
		message: `Couldn't email ${failedInvites.map((guest) => guest.email).join(', ')}. Save again to resend.`,
	});
}

/** An approval made on an audience the admin no longer sees is refused, and the request shows the current one again. */
export async function reviewRowSecurityBypass(
	story: DBStory,
	actor: ShareActor,
	isApproved: boolean,
	note?: string | null,
	seenAudienceLabel?: string,
): Promise<void> {
	if (actor.role !== 'admin') {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Only an admin can review this request.' });
	}
	if (isApproved) {
		await assertProjectHasRowPolicies(actor.projectId);
	}
	if (isApproved && seenAudienceLabel !== undefined) {
		await assertAudienceUnchanged(story, actor, seenAudienceLabel);
	}
	const share = await sharedStoryQueries.getSharedStoryInfo(story.id, actor.projectId);
	if (!share || !(await sharedStoryQueries.decidePendingRowSecurityBypass(share.id, isApproved))) {
		throw new TRPCError({ code: 'CONFLICT', message: 'This request was already reviewed or withdrawn.' });
	}
	await tellOwnerOfRowSecurityDecision(story, actor, await storyQueries.getStoryOwnerId(story.id), isApproved, note);
}

/**
 * Whether an admin approves from the banner or by ticking or clearing the option in the share dialog, the owner hears it.
 * A failed notification never undoes the decision.
 */
async function tellOwnerOfRowSecurityDecision(
	story: DBStory,
	actor: ShareActor,
	ownerId: string | undefined,
	isApproved: boolean,
	note?: string | null,
): Promise<void> {
	await notifyRowSecurityBypassDecided({
		projectId: actor.projectId,
		reviewerId: actor.id,
		reviewerName: actor.name,
		storyId: story.id,
		storyTitle: story.title,
		isApproved,
		ownerId,
		note,
	}).catch((error) => {
		console.error('Failed to notify the owner of a row-level data rights review', error);
	});
}

export function canManageStoryShare(ownerId: string | undefined, actor: Pick<ShareActor, 'id' | 'role'>): boolean {
	return ownerId === actor.id || actor.role === 'admin';
}

export async function assertCanManageStoryShare(story: DBStory, actor: ShareActor): Promise<void> {
	const projectId = story.projectId ?? (await storyQueries.getStoryProjectId(story.id));
	if (projectId !== actor.projectId) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Story not found in this project.' });
	}
	if (!canManageStoryShare(await storyQueries.getStoryOwnerId(story.id), actor)) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Only the owner or an admin can change who has access.' });
	}
}

type StoryShareRow = NonNullable<Awaited<ReturnType<typeof sharedStoryQueries.getSharedStoryInfo>>>;

async function assertCanSeeStoryShare(story: DBStory, actor: ShareActor): Promise<void> {
	if (actor.role === 'admin' || (await storyQueries.canUserAccessStory(story.id, actor.id))) {
		return;
	}
	throw new TRPCError({ code: 'FORBIDDEN', message: 'You do not have access to this story.' });
}

/** A story is shared from its first recipient on: until then it stays private to its owner. */
async function createStoryShare(
	story: DBStory,
	actor: ShareActor,
	ownerId: string | undefined,
): Promise<StoryShareRow> {
	const created = await sharedStoryQueries.createSharedStory({
		storyId: story.id,
		projectId: actor.projectId,
		userId: ownerId ?? actor.id,
		visibility: 'specific',
	});
	await logActivity({
		projectId: actor.projectId,
		userId: actor.id,
		type: 'story.shared',
		storyId: story.id,
		sharedStoryId: created.id,
	});
	return created;
}

async function unshareIfShared(story: DBStory, actor: ShareActor): Promise<void> {
	const share = await sharedStoryQueries.getSharedStoryInfo(story.id, actor.projectId);
	if (share) {
		await unshareStory({ id: share.id, storyId: story.id, projectId: actor.projectId, userId: actor.id });
	}
}

async function revokeGuestsOrUnshare(story: DBStory, actor: ShareActor): Promise<void> {
	const share = await sharedStoryQueries.getSharedStoryInfo(story.id, actor.projectId);
	if (!share) {
		return;
	}
	if (await sharedStoryQueries.hasSharedStoryGuests(share.id)) {
		await teardownStoryDelivery(story.id);
		const isSaved = await sharedStoryQueries.replaceSharedStoryAccess(
			share.id,
			{ visibility: 'specific', projectRole: share.projectRole, rowSecurityBypass: null, users: [], groups: [] },
			{ userId: share.userId, rowSecurityBypass: share.rowSecurityBypass },
		);
		if (!isSaved) {
			throw new TRPCError({ code: 'CONFLICT', message: "This story's sharing changed meanwhile. Try again." });
		}
		await sharedStoryQueries.replaceSharedStoryGuests(share.id, []);
		const storyOwnerId = (await storyQueries.getStoryOwnerId(story.id)) ?? actor.id;
		await storyFolderQueries.ensureStoryPrivate(story.id, {
			storyOwnerId,
			projectId: actor.projectId,
		});
		return;
	}
	await unshareIfShared(story, actor);
}

/** Only the people and groups a save adds are checked: those already on the share keep their access. */
async function listNewRecipients(
	shareId: string | null,
	recipients: sharedStoryQueries.ShareRecipients,
): Promise<sharedStoryQueries.ShareRecipients> {
	if (!shareId) {
		return recipients;
	}
	const [currentUserIds, currentGroupIds] = await Promise.all([
		sharedStoryQueries.getSharedStoryAllowedUserIds(shareId),
		sharedStoryQueries.getSharedStoryAllowedGroupIds(shareId),
	]);
	return {
		userIds: recipients.userIds.filter((id) => !currentUserIds.includes(id)),
		groupIds: recipients.groupIds.filter((id) => !currentGroupIds.includes(id)),
	};
}

/**
 * An admin turning it on approves it at once; anyone else waits for an admin, again whenever they reach new people.
 * Only an admin's review settles a pending request, so saving other settings never approves it on the way.
 */
async function resolveRowSecurityBypass(
	current: RowSecurityBypassStatus | null,
	change: StoryShareChange,
	actor: ShareActor,
	{ reachesNewPeople }: { reachesNewPeople: boolean },
): Promise<RowSecurityBypassStatus | null> {
	if (!(change.bypassRowSecurity ?? current !== null)) {
		return null;
	}
	if (current === 'pending') {
		return 'pending';
	}
	if (current === 'approved') {
		return reachesNewPeople && actor.role !== 'admin' ? 'pending' : 'approved';
	}
	await assertProjectHasRowPolicies(actor.projectId);
	return actor.role === 'admin' ? 'approved' : 'pending';
}

async function assertAudienceUnchanged(story: DBStory, actor: ShareActor, seenAudienceLabel: string): Promise<void> {
	if ((await describeStoryAudience(actor.projectId, story.id)) === seenAudienceLabel) {
		return;
	}
	const ownerId = await storyQueries.getStoryOwnerId(story.id);
	await notifyRowSecurityBypassRequested({
		projectId: actor.projectId,
		requesterId: ownerId ?? actor.id,
		storyIds: [story.id],
	}).catch((error) => {
		console.error('Failed to refresh a row-level data rights request', error);
	});
	throw new TRPCError({
		code: 'CONFLICT',
		message: 'Who this story is shared with changed meanwhile. Check it again before approving.',
	});
}

async function assertProjectHasRowPolicies(projectId: string): Promise<void> {
	if (!(await hasProjectRowPolicies(projectId))) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'This project has no row-level security policies.' });
	}
}

/** A project-wide share already reaches every member: naming people on it, or narrowing it to them, reaches nobody new. */
function reachesNewPeople(
	existingShare: StoryShareRow | null,
	change: StoryShareChange,
	newRecipients: sharedStoryQueries.ShareRecipients,
): boolean {
	if (existingShare?.visibility === 'project') {
		return false;
	}
	if (change.visibility === 'project') {
		return true;
	}
	return newRecipients.userIds.length > 0 || newRecipients.groupIds.length > 0;
}

/** The share dialog follows the same rule as every other move: a story stays put while the agent edits it. */
async function assertFolderChangeAllowed(storyId: string, folderId: string | null | undefined): Promise<void> {
	if (folderId === undefined) {
		return;
	}
	const folderItem = await storyFolderQueries.getStoryFolderItem(storyId);
	if ((folderItem?.folderId ?? null) !== folderId) {
		await assertStoryNotBeingEdited(storyId);
	}
}

/**
 * The folder decides who its stories are shared with, so it must match the share: an open folder for the entire
 * project, a team folder whose groups all get the story, or one of the owner's private folders.
 */
async function assertFolderFitsShare(
	folderId: string | null,
	change: Pick<StoryShareChange, 'visibility' | 'groups'>,
	ownerId: string | undefined,
	actor: ShareActor,
): Promise<void> {
	if (folderId !== null) {
		const folder = await storyFolderQueries.getFolderById(folderId);
		const viewer = await getFolderViewer(actor.projectId, actor.id, actor.role);
		const isReachable =
			folder !== null &&
			folder.projectId === actor.projectId &&
			folder.archivedAt === null &&
			(await storyFolderQueries.canSeeFolder(folder, viewer));
		if (!isReachable) {
			throw new TRPCError({ code: 'NOT_FOUND', message: 'Folder not found.' });
		}
		if (folder.visibility === 'private' && folder.ownerId !== ownerId) {
			throw new TRPCError({
				code: 'BAD_REQUEST',
				message: "Only the owner's private folders can hold this story.",
			});
		}
	}
	const audience = await storyFolderQueries.resolveFolderAudience(folderId);
	if (!folderFitsShare(audience, change)) {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: 'This folder does not match who the story is shared with.',
		});
	}
}

function folderFitsShare(
	audience: storyFolderQueries.FolderAudience,
	change: Pick<StoryShareChange, 'visibility' | 'groups'>,
): boolean {
	if (change.visibility === 'project') {
		return audience.kind === 'project';
	}
	if (audience.kind === 'groups') {
		return audience.groupIds.every((groupId) => change.groups.some((group) => group.id === groupId));
	}
	return audience.kind === 'private';
}

/**
 * Without a chosen folder, the story stays where it is while that folder still matches the share. Otherwise it goes
 * to the root or the owner's private folder, keeping the access the save just set.
 */
async function refileIfFolderStopsFitting(
	story: DBStory,
	actor: ShareActor,
	ownerId: string | undefined,
	change: Pick<StoryShareChange, 'visibility' | 'groups'>,
): Promise<void> {
	const folderItem = await storyFolderQueries.getStoryFolderItem(story.id);
	const audience = await storyFolderQueries.resolveFolderAudience(folderItem?.folderId ?? null);
	if (folderFitsShare(audience, change)) {
		return;
	}
	const folderId =
		change.visibility === 'project'
			? null
			: await storyFolderQueries.ensurePrivateRoot(ownerId ?? actor.id, actor.projectId);
	await storyFolderQueries.setStoryFolder(story.id, folderId);
}

/** Everyone the save can change the access of: who the share names now, and who it is about to name. */
async function listAffectedUserIds(shareId: string, users: ShareGrantChange[], groups: ShareGrantChange[]) {
	const [currentRecipientIds, groupMemberIds] = await Promise.all([
		sharedStoryQueries.getSharedStoryRecipientUserIds(shareId),
		userGroupQueries.listUserIdsInGroups(groups.map((group) => group.id)),
	]);
	return [...new Set([...currentRecipientIds, ...users.map((user) => user.id), ...groupMemberIds])];
}

/** What each person can do with the story, whether it comes from their own role, a group's or the project's. */
async function effectiveRoles(storyId: string, userIds: string[]): Promise<Map<string, ShareRole>> {
	const roles = await Promise.all(userIds.map((userId) => sharedStoryQueries.getStoryShareRole(storyId, userId)));
	return new Map(userIds.flatMap((userId, index) => (roles[index] ? [[userId, roles[index]] as const] : [])));
}

function diffRecipientRoles(previous: Map<string, ShareRole>, current: Map<string, ShareRole>, actorId: string) {
	const added: Record<ShareRole, string[]> = { viewer: [], editor: [] };
	const changedTo: Record<ShareRole, string[]> = { viewer: [], editor: [] };
	for (const [userId, role] of current) {
		if (userId === actorId) {
			continue;
		}
		const previousRole = previous.get(userId);
		if (!previousRole) {
			added[role].push(userId);
		} else if (previousRole !== role) {
			changedTo[role].push(userId);
		}
	}
	return { added, changedTo };
}

function notifyNewRecipients(
	story: DBStory,
	actor: ShareActor,
	userIds: string[],
	role: ShareRole,
	deliverExternally: boolean,
): void {
	if (userIds.length === 0) {
		return;
	}
	notifySharedItem({
		projectId: actor.projectId,
		sharerId: actor.id,
		sharerName: actor.name,
		itemId: story.id,
		itemLabel: 'story',
		itemTitle: story.title,
		visibility: 'specific',
		allowedUserIds: userIds,
		role,
		deliverExternally,
	}).catch((error) => {
		console.error('Failed to notify shared story recipients', error);
	});
}

/** People who already had the story are told, in the app, what they can now do with it. */
function notifyRoleChange(story: DBStory, actor: ShareActor, userIds: string[], role: ShareRole): void {
	if (userIds.length === 0) {
		return;
	}
	notifySharedItem({
		projectId: actor.projectId,
		sharerId: actor.id,
		sharerName: actor.name,
		itemId: story.id,
		itemLabel: 'story',
		itemTitle: story.title,
		visibility: 'specific',
		allowedUserIds: userIds,
		role,
		isRoleChange: true,
	}).catch((error) => {
		console.error('Failed to notify a role change on a shared story', error);
	});
}

function notifyProject(story: DBStory, actor: ShareActor, role: ShareRole, deliverExternally: boolean): void {
	notifySharedItem({
		projectId: actor.projectId,
		sharerId: actor.id,
		sharerName: actor.name,
		itemId: story.id,
		itemLabel: 'story',
		itemTitle: story.title,
		visibility: 'project',
		role,
		deliverExternally,
	}).catch((error) => {
		console.error('Failed to notify project about shared story', error);
	});
}

type ProjectAccess = { projectRole: ShareRole; roles: Map<string, ShareRole> };

/** The project's role changed: members whose own role followed it hear about it, unless they were already told. */
async function notifyProjectRoleChange(
	story: DBStory,
	actor: ShareActor,
	access: { previous: ProjectAccess; current: ProjectAccess; excludedUserIds: string[] },
): Promise<void> {
	const excluded = new Set(access.excludedUserIds);
	const members = await projectQueries.listUsersWithProjectAccess(actor.projectId);
	const userIds = members
		.filter((member) => member.role !== 'viewer')
		.map((member) => member.id)
		.filter((userId) => !excluded.has(userId))
		.filter((userId) => projectAccessRole(userId, access.previous) !== projectAccessRole(userId, access.current));
	notifyRoleChange(story, actor, userIds, access.current.projectRole);
}

function projectAccessRole(userId: string, access: ProjectAccess): ShareRole {
	return access.roles.get(userId) ?? access.projectRole;
}

async function assertNewGuestInvitesAllowed(
	actor: ShareActor,
	shareId: string | null,
	emails: string[],
): Promise<void> {
	if (emails.length === 0) {
		return;
	}
	if (shareId) {
		const current = await sharedStoryQueries.listSharedStoryGuests(shareId);
		const known = new Set(current.map((guest) => guest.email));
		if (emails.every((email) => known.has(email))) {
			return;
		}
	}
	await assertCanInviteStoryGuests(actor);
	await assertProjectAllowsStoryGuests(actor.projectId);
}

async function resolveGuestEmails(
	projectId: string,
	emails: string[],
): Promise<Array<{ email: string; userId: string | null }>> {
	const wanted = [...new Set(emails.map((email) => email.trim().toLowerCase()).filter(Boolean))];
	if (wanted.length === 0) {
		return [];
	}
	const members = await projectQueries.listUsersWithProjectAccess(projectId);
	const memberByEmail = new Map(members.map((member) => [member.email.trim().toLowerCase(), member.id]));
	return wanted.map((email) => ({ email, userId: memberByEmail.get(email) ?? null }));
}
