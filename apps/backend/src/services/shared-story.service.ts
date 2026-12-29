import { prepareRestrictedStoryCode } from '@nao/shared/story-viewer-restrictions';
import type { RowSecurityBypassStatus } from '@nao/shared/types';

import type { DBSharedStory } from '../db/abstractSchema';
import * as projectQueries from '../queries/project.queries';
import type { SharedStoryWithLatest } from '../queries/shared-story.queries';
import * as sharedStoryQueries from '../queries/shared-story.queries';
import * as storyQueries from '../queries/story.queries';
import * as storyFolderQueries from '../queries/story-folder.queries';
import { withKpiPreviewData } from '../utils/story-query-data';
import { buildViewerSafeStorySource } from '../utils/story-structure';
import { extractStorySummary } from '../utils/story-summary';
import { resolveSeatedProjectRole } from './cloud-billing-access.service';
import { withdrawRowSecurityReviews } from './notification.service';
import { teardownStoryDelivery } from './story-delivery.service';
import { readsAppDatabase } from './story-sql-queries';
import { withCreationSources } from './story-version-history';
import {
	getWarehouseRestrictions,
	hasEffectiveWarehouseRestrictions,
	hasProjectRowPolicies,
	readsOwnerCopy,
} from './user-group-context-access.service';

type StoryShare = Pick<DBSharedStory, 'id' | 'storyId' | 'projectId' | 'userId'>;

/**
 * Shared stories as `userId` gets them listed. Code, summary, KPI preview and stored thumbnail all come from the
 * owner's rows, so a viewer with restricted warehouse access gets none of them for someone else's story, and does
 * not see standalone stories, which cannot be rebuilt with their access.
 */
export async function listSharedStoriesForViewer(stories: SharedStoryWithLatest[], projectId: string, userId: string) {
	const restrictions = await getWarehouseRestrictions(projectId, userId);
	const borrowsCopy = await Promise.all(stories.map((story) => borrowsOwnerCopy(story, userId)));
	const items = stories
		.map(({ ownerUserId, ...story }, index) => ({
			...story,
			canShowThumbnail: ownerUserId === userId || readsOwnerCopy(restrictions, borrowsCopy[index]),
		}))
		.filter((story) => story.chatId || story.canShowThumbnail)
		.map((story) => {
			const code = story.canShowThumbnail ? story.code : withoutOwnerCopy(story.code);
			return {
				...story,
				code,
				storySlug: story.slug,
				summary: extractStorySummary(code),
				sharing: {
					visibility: story.visibility,
					sharedWithCount: story.sharedWithCount,
					sharedWithGroupCount: story.sharedWithGroupCount,
					isPinned: story.isPinned,
				},
			};
		});
	const previewed = await withKpiPreviewData(
		items.filter((story) => story.canShowThumbnail),
		(story) => story.storyId,
	);
	const previewByStoryId = new Map(previewed.map((story) => [story.storyId, story.kpiPreviewData]));
	return withCreationSources(
		items.map((story) => ({ ...story, kpiPreviewData: previewByStoryId.get(story.storyId) ?? null })),
		(story) => story.storyId,
	);
}

/**
 * Ids of other people's stories shared with `userId`, read as their owner wrote them. A viewer with restricted
 * warehouse access only sees copies rebuilt with their own access, so they get none: an admin's approval to share
 * the owner's rows covers the story in nao, never MCP clients.
 */
export async function listStoryIdsSharedWithUser(
	projectId: string,
	userId: string,
	options: { archived?: boolean } = {},
): Promise<string[]> {
	if (await hasEffectiveWarehouseRestrictions(projectId, userId)) {
		return [];
	}
	return sharedStoryQueries.listStoryIdsSharedWithUser(projectId, userId, options);
}

/**
 * The share `userId` may read as its owner wrote it, found by the shared story's id or by the share's legacy id.
 * A viewer with restricted warehouse access only sees copies rebuilt with their own access, so they get none.
 */
export async function findReadableSharedStory(
	storyOrShareId: string,
	projectId: string,
	userId: string,
): Promise<SharedStoryWithLatest | null> {
	const share =
		(await sharedStoryQueries.getSharedStoryByStoryId(storyOrShareId)) ??
		(await sharedStoryQueries.getSharedStory(storyOrShareId));
	if (!share || share.projectId !== projectId || !(await canUserAccessShare(share, userId))) {
		return null;
	}
	const readsAsOwner = share.ownerUserId === userId || !(await hasEffectiveWarehouseRestrictions(projectId, userId));
	return readsAsOwner ? share : null;
}

type ShareAccessCheck = {
	id: string;
	storyId: string;
	visibility: string;
	userId: string;
	ownerUserId?: string | null;
	chatId?: string | null;
	projectId: string;
	rowSecurityBypass?: RowSecurityBypassStatus | null;
};

/** Standalone stories cannot be rebuilt with restricted warehouse access, so only their owner opens them then. */
export async function canUserAccessShare(share: ShareAccessCheck, userId: string): Promise<boolean> {
	return canReadShare(share, userId, await isInShareAudience(share, userId));
}

/** The story page also opens to an admin asked to review a request, which other readers of the share leave out. */
export async function canOpenSharedStoryPage(share: ShareAccessCheck, userId: string): Promise<boolean> {
	const isReviewing = await isReviewingRowSecurityBypass(share, share.projectId, userId);
	const canOpen = isReviewing || (await isInShareAudience(share, userId));
	return canReadShare(share, userId, canOpen, isReviewing);
}

/** Admins review a request from the story itself, which they can already read by replaying its chat. */
export async function isReviewingRowSecurityBypass(
	share: { rowSecurityBypass?: RowSecurityBypassStatus | null } | null,
	projectId: string,
	userId: string,
): Promise<boolean> {
	if (share?.rowSecurityBypass !== 'pending') {
		return false;
	}
	const role = await projectQueries.getUserRoleInProject(projectId, userId);
	return (await resolveSeatedProjectRole(projectId, userId, role)) === 'admin';
}

async function isInShareAudience(share: ShareAccessCheck, userId: string): Promise<boolean> {
	return (
		share.visibility !== 'specific' ||
		share.userId === userId ||
		sharedStoryQueries.canUserAccessSharedStory(share.id, userId)
	);
}

async function canReadShare(
	share: ShareAccessCheck,
	userId: string,
	canAccessShare: boolean,
	isReviewing = false,
): Promise<boolean> {
	if (!canAccessShare || share.chatId || share.ownerUserId === userId) {
		return canAccessShare;
	}
	const [restrictions, borrowsCopy] = await Promise.all([
		getWarehouseRestrictions(share.projectId, userId),
		isReviewing || borrowsOwnerCopy(share, userId),
	]);
	return readsOwnerCopy(restrictions, borrowsCopy);
}

interface BorrowableShare {
	storyId: string;
	projectId: string;
	rowSecurityBypass?: RowSecurityBypassStatus | null;
	ownerUserId?: string | null;
}

/**
 * Editors can change a story's SQL, so once an admin approves, only its viewers borrow the owner's row-level rights.
 * The approval lapses with the row-level security license or policies, which then block every row again.
 */
export async function borrowsOwnerRows(share: BorrowableShare, userId: string): Promise<boolean> {
	if (share.rowSecurityBypass !== 'approved' || !share.ownerUserId || share.ownerUserId === userId) {
		return false;
	}
	const [role, hasRowPolicies] = await Promise.all([
		sharedStoryQueries.getStoryShareRole(share.storyId, userId, share.projectId),
		hasProjectRowPolicies(share.projectId),
	]);
	return role !== 'editor' && hasRowPolicies;
}

/** On the story page, an admin reviewing a request also borrows the owner's rows, to see what approving would lend. */
export async function borrowsOwnerRowsOnStoryPage(share: BorrowableShare, userId: string): Promise<boolean> {
	const isReviewing =
		Boolean(share.ownerUserId) &&
		share.ownerUserId !== userId &&
		(await isReviewingRowSecurityBypass(share, share.projectId, userId));
	return isReviewing || borrowsOwnerRows(share, userId);
}

/** The owner's copy also holds what an admin owner read from the app database, so it is only lent without any. */
export async function borrowsOwnerCopy(
	share: BorrowableShare & { chatId?: string | null },
	userId: string,
): Promise<boolean> {
	return (
		(await borrowsOwnerRows(share, userId)) &&
		!(await readsAppDatabase({ id: share.storyId, chatId: share.chatId ?? null }))
	);
}

function withoutOwnerCopy(code: string): string {
	return prepareRestrictedStoryCode(buildViewerSafeStorySource(code)).code;
}

/** Delivery is torn down first: an enabled delivery without a share would reach every project member. */
export async function unshareStory(share: StoryShare, actorId: string): Promise<void> {
	await teardownStoryDelivery(share.storyId);
	await sharedStoryQueries.deleteSharedStory(share, actorId);
	await makeStoryPrivate(share);
}

/**
 * Keeps the share if it was limited to specific people after being listed for revocation, and narrows it to its
 * guests if it holds any.
 */
export async function unshareProjectWideStory(share: StoryShare): Promise<void> {
	await teardownStoryDelivery(share.storyId);
	if (await sharedStoryQueries.revokeProjectWideSharedStory(share.id)) {
		await makeStoryPrivate(share);
	}
}

async function makeStoryPrivate(share: StoryShare): Promise<void> {
	const storyOwnerId = (await storyQueries.getStoryOwnerId(share.storyId)) ?? share.userId;
	await storyFolderQueries.ensureStoryPrivate(share.storyId, { storyOwnerId, projectId: share.projectId });
	await withdrawRowSecurityReviews(share.projectId, [share.storyId]);
}
