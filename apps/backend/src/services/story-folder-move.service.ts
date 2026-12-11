import type { UserRole } from '@nao/shared/types';
import { TRPCError } from '@trpc/server';

import type { DBStoryFolder } from '../db/abstractSchema';
import type { ShareChangeActor } from '../queries/shared-story.queries';
import * as storyQueries from '../queries/story.queries';
import * as storyFolderQueries from '../queries/story-folder.queries';
import { askAdminsToReviewRowSecurity } from './notification.service';
import { assertCanShareToProject, assertCanShareWith } from './project-sharing.service';
import { assertStoryNotBeingEdited } from './story-folder-access.service';
import { getFolderViewer } from './story-folder-viewer.service';

export type FolderContext = { user: { id: string }; project: { id: string }; userRole: UserRole | null };

/** Filing a story in a folder shares it with the folder's audience, so nao and MCP clients must move it the same way. */
export async function moveStoryForUser(storyId: string, folderId: string | null, ctx: FolderContext): Promise<void> {
	const storyOwnerId = await assertCanMoveStory(storyId, ctx);
	const pendingReviewStoryIds = await storyFolderQueries.moveStoryToFolder(storyId, folderId, {
		storyOwnerId,
		projectId: ctx.project.id,
		actor: getShareChangeActor(ctx),
		assertAllowed: () => assertCanFileStoryIn(folderId, ctx),
	});
	askAdminsToReviewRowSecurity({
		projectId: ctx.project.id,
		requesterId: ctx.user.id,
		storyIds: pendingReviewStoryIds,
	});
}

/**
 * A new story the chosen folder can no longer take stays where it was saved, in its owner's private folder.
 * It is never deleted: a concurrent create_story with the same chat and title may have returned the same story.
 */
export async function fileNewStoryInFolder(
	storyId: string,
	folderId: string | null,
	ctx: FolderContext,
): Promise<boolean> {
	try {
		await storyFolderQueries.moveStoryToFolder(storyId, folderId, {
			storyOwnerId: ctx.user.id,
			projectId: ctx.project.id,
			assertAllowed: () => assertCanFileStoryIn(folderId, ctx),
		});
		return true;
	} catch (error) {
		if (error instanceof TRPCError) {
			return false;
		}
		throw error;
	}
}

export async function assertCanFileStoryIn(folderId: string | null, ctx: FolderContext) {
	await resolveMoveTarget(folderId, ctx, 'Folder');
	await assertCanShareWithAudience(await storyFolderQueries.resolveFolderAudience(folderId), ctx);
}

export async function assertFolderInProject(folderId: string, ctx: FolderContext, label = 'Folder') {
	const folder = await storyFolderQueries.getFolderById(folderId);
	if (!folder || folder.projectId !== ctx.project.id) {
		throw new TRPCError({ code: 'NOT_FOUND', message: `${label} not found.` });
	}
	return folder;
}

export function getViewer(ctx: FolderContext) {
	return getFolderViewer(ctx.project.id, ctx.user.id, ctx.userRole);
}

export function getShareChangeActor(ctx: FolderContext): ShareChangeActor {
	return { id: ctx.user.id, isAdmin: ctx.userRole === 'admin' };
}

/** Private folders of other users and team folders of other groups do not exist for the user. */
export async function assertCanSeeFolder(folder: DBStoryFolder, ctx: FolderContext, label = 'Folder') {
	if (!(await storyFolderQueries.canSeeFolder(folder, await getViewer(ctx)))) {
		throw new TRPCError({ code: 'NOT_FOUND', message: `${label} not found.` });
	}
}

/** Filing items in a folder shares its stories with the folder's audience, which the user must be allowed to reach. */
export async function assertCanShareWithAudience(audience: storyFolderQueries.FolderAudience, ctx: FolderContext) {
	if (audience.kind === 'project') {
		await assertCanShareToProject(ctx.project.id, ctx.user.id);
	} else if (audience.kind === 'groups') {
		await assertCanShareWith(ctx.project.id, ctx.user.id, { groupIds: audience.groupIds });
	}
}

export function assertCanPlaceInDestination(target: DBStoryFolder | null, userId: string) {
	if (target && target.visibility === 'private' && target.ownerId !== userId) {
		throw new TRPCError({
			code: 'FORBIDDEN',
			message: 'You can only move items into your own private folder.',
		});
	}
}

export async function resolveMoveTarget(folderId: string | null, ctx: FolderContext, label = 'Target folder') {
	if (!folderId) {
		assertCanPlaceInDestination(null, ctx.user.id);
		return null;
	}
	const target = await assertFolderInProject(folderId, ctx, label);
	await assertCanSeeFolder(target, ctx, label);
	if (target.archivedAt) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: `${label} is archived.` });
	}
	assertCanPlaceInDestination(target, ctx.user.id);
	return target;
}

export async function assertCanMoveStory(storyId: string, ctx: FolderContext): Promise<string> {
	const storyProjectId = await storyQueries.getStoryProjectId(storyId);
	if (storyProjectId !== ctx.project.id) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Story not found in this project.' });
	}

	const storyOwnerId = await storyQueries.getStoryOwnerId(storyId);
	if (!storyOwnerId) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Story not found.' });
	}

	if (storyOwnerId !== ctx.user.id && ctx.userRole !== 'admin') {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Only the owner or an admin can move this story.' });
	}

	await assertStoryNotBeingEdited(storyId);
	return storyOwnerId;
}
