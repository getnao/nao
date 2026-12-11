import { aliasedTable, and, desc, eq, gt, inArray, lte, ne, notExists, or, sql } from 'drizzle-orm';

import s, {
	type ActivityTrigger,
	type ActivityType,
	type ChatVisibility,
	type DBActivity,
	type NewActivity,
	type StoryVisibility,
} from '../db/abstractSchema';
import { db } from '../db/db';
import type { StoryRefreshActivityPayload } from '../types/story-monitoring';
import { databaseNow } from './database-time';
import { listLockedUserGroupIds } from './locked-user-groups';

export const storyRefreshJobUniqueKey = (storyId: string): string => `story-refresh:${storyId}`;

export const SYNC_LEASE_MS = 2 * 60 * 1_000;
export const PROJECT_SYNC_LEASE_KEY_PREFIX = 'project-sync:activity:';

const ACTIVITY_RUN_STALE_MS = 30 * 60 * 1_000;
const ACTIVITY_RUN_STALE_MESSAGE = 'Activity did not finish before the timeout.';
const CONTEXT_PULL_HISTORY_LIMIT = 100;

export interface CreateActivityInput {
	projectId: string;
	userId: string | null;
	type: ActivityType;
	trigger?: ActivityTrigger;
	status?: DBActivity['status'];
	storyId?: string | null;
	chatId?: string | null;
	sharedStoryId?: string | null;
	sharedChatId?: string | null;
	payload?: Record<string, unknown> | null;
}

export interface ContextPullActivityRow {
	id: string;
	status: DBActivity['status'];
	payload: Record<string, unknown> | null;
	errorMessage: string | null;
	startedAt: Date;
	completedAt: Date | null;
	actorName: string | null;
}

export const createActivity = async (input: CreateActivityInput): Promise<DBActivity> => {
	const values: NewActivity = {
		projectId: input.projectId,
		userId: input.userId,
		type: input.type,
		trigger: input.trigger ?? 'system',
		status: input.status ?? 'completed',
		storyId: input.storyId ?? null,
		chatId: input.chatId ?? null,
		sharedStoryId: input.sharedStoryId ?? null,
		sharedChatId: input.sharedChatId ?? null,
		payload: input.payload ?? null,
	};
	const [created] = await db.insert(s.activity).values(values).returning().execute();
	return created;
};

export const startContextPullActivity = async (projectId: string, userId: string): Promise<DBActivity> => {
	return createActivity({
		projectId,
		userId,
		type: 'context.pulled',
		trigger: 'manual',
		status: 'running',
	});
};

export const startProjectSyncActivity = async (projectId: string, userId: string): Promise<DBActivity> => {
	return createActivity({
		projectId,
		userId,
		type: 'project.synced',
		trigger: 'manual',
		status: 'running',
		payload: { logs: '' },
	});
};

export const updateProjectSyncLogs = async (activityId: string, logs: string): Promise<void> => {
	await db
		.update(s.activity)
		.set({ payload: { logs } })
		.where(and(eq(s.activity.id, activityId), eq(s.activity.status, 'running')))
		.execute();
};

export const getLatestCompletedProjectSync = async (
	projectId: string,
): Promise<{ completedAt: Date; actorName: string | null } | null> => {
	const [latest] = await db
		.select({ completedAt: s.activity.completedAt, actorName: s.user.name })
		.from(s.activity)
		.leftJoin(s.user, eq(s.user.id, s.activity.userId))
		.where(
			and(
				eq(s.activity.projectId, projectId),
				eq(s.activity.type, 'project.synced'),
				eq(s.activity.status, 'completed'),
			),
		)
		.orderBy(desc(s.activity.completedAt))
		.limit(1)
		.execute();
	return latest?.completedAt ? { completedAt: latest.completedAt, actorName: latest.actorName } : null;
};

export const getLatestUserProjectSync = async (projectId: string, userId: string): Promise<DBActivity | null> => {
	const [latest] = await db
		.select()
		.from(s.activity)
		.where(
			and(
				eq(s.activity.projectId, projectId),
				eq(s.activity.type, 'project.synced'),
				eq(s.activity.userId, userId),
			),
		)
		.orderBy(desc(s.activity.startedAt))
		.limit(1)
		.execute();
	return latest ?? null;
};

export const getActivityStatus = async (activityId: string): Promise<DBActivity['status'] | null> => {
	const [activity] = await db
		.select({ status: s.activity.status })
		.from(s.activity)
		.where(eq(s.activity.id, activityId))
		.limit(1)
		.execute();
	return activity?.status ?? null;
};

export const getRunningProjectSync = async (
	projectId: string,
	excludedUserId: string,
): Promise<{ actorName: string | null } | null> => {
	const [running] = await db
		.select({ actorName: s.user.name })
		.from(s.activity)
		.leftJoin(s.user, eq(s.user.id, s.activity.userId))
		.where(
			and(
				eq(s.activity.projectId, projectId),
				eq(s.activity.type, 'project.synced'),
				eq(s.activity.status, 'running'),
				ne(s.activity.userId, excludedUserId),
			),
		)
		.limit(1)
		.execute();
	return running ?? null;
};

export const requestProjectSyncCancellation = async (activityId: string): Promise<boolean> => {
	const rows = await db
		.update(s.activity)
		.set({ status: 'cancelled', completedAt: new Date() })
		.where(and(eq(s.activity.id, activityId), eq(s.activity.status, 'running')))
		.returning({ id: s.activity.id })
		.execute();
	return rows.length > 0;
};

export const cancelActivity = async (activityId: string, payload?: Record<string, unknown> | null): Promise<void> => {
	await db
		.update(s.activity)
		.set({ status: 'cancelled', completedAt: new Date(), ...(payload !== undefined && { payload }) })
		.where(eq(s.activity.id, activityId))
		.execute();
};

export const listContextPullActivities = async (projectId: string): Promise<ContextPullActivityRow[]> => {
	await failStaleActivities();

	return db
		.select({
			id: s.activity.id,
			status: s.activity.status,
			payload: s.activity.payload,
			errorMessage: s.activity.errorMessage,
			startedAt: s.activity.startedAt,
			completedAt: s.activity.completedAt,
			actorName: s.user.name,
		})
		.from(s.activity)
		.leftJoin(s.user, eq(s.user.id, s.activity.userId))
		.where(
			and(
				eq(s.activity.projectId, projectId),
				eq(s.activity.type, 'context.pulled'),
				eq(s.activity.trigger, 'manual'),
			),
		)
		.orderBy(desc(s.activity.startedAt))
		.limit(CONTEXT_PULL_HISTORY_LIMIT)
		.execute();
};

/**
 * Records a `story.refreshed` activity in the `running` state and returns the
 * row so the caller can later mark it completed or failed. `userId` should be
 * the story owner so the refresh stays attached to the right actor even when
 * triggered by a non-owner (the audience is resolved from the story's shares
 * at read time).
 */
export const startStoryRefreshActivity = async (input: {
	projectId: string;
	userId: string | null;
	storyId: string;
	chatId: string | null;
	trigger: ActivityTrigger;
}): Promise<DBActivity> => {
	return createActivity({
		projectId: input.projectId,
		userId: input.userId,
		type: 'story.refreshed',
		trigger: input.trigger,
		status: 'running',
		storyId: input.storyId,
		chatId: input.chatId,
		payload: { queriesRefreshed: 0 },
	});
};

export const completeActivity = async (activityId: string, payload?: Record<string, unknown> | null): Promise<void> => {
	await db
		.update(s.activity)
		.set({ status: 'completed', completedAt: new Date(), ...(payload !== undefined && { payload }) })
		.where(and(eq(s.activity.id, activityId), eq(s.activity.status, 'running')))
		.execute();
};

export const failActivity = async (
	activityId: string,
	errorMessage: string,
	payload?: Record<string, unknown> | null,
): Promise<void> => {
	await db
		.update(s.activity)
		.set({ status: 'failed', completedAt: new Date(), errorMessage, ...(payload !== undefined && { payload }) })
		.where(and(eq(s.activity.id, activityId), eq(s.activity.status, 'running')))
		.execute();
};

/** Only a refresh that ran to completion counts: saving a story through MCP rewrites its cached rows without one. */
export const hasStoryRefreshSucceededSince = async (storyId: string, since: Date): Promise<boolean> => {
	const [refresh] = await db
		.select({ id: s.activity.id })
		.from(s.activity)
		.where(
			and(
				eq(s.activity.storyId, storyId),
				eq(s.activity.type, 'story.refreshed'),
				eq(s.activity.status, 'completed'),
				gt(s.activity.completedAt, since),
			),
		)
		.limit(1)
		.execute();
	return Boolean(refresh);
};

export const getLatestStoryRefreshFailure = async (
	storyId: string,
): Promise<{ errorMessage: string; failedAt: Date; payload: StoryRefreshActivityPayload | null } | null> => {
	const [latestRefresh] = await db
		.select({
			status: s.activity.status,
			errorMessage: s.activity.errorMessage,
			payload: s.activity.payload,
			startedAt: s.activity.startedAt,
			completedAt: s.activity.completedAt,
		})
		.from(s.activity)
		.where(and(eq(s.activity.storyId, storyId), eq(s.activity.type, 'story.refreshed')))
		.orderBy(desc(s.activity.startedAt))
		.limit(1)
		.execute();

	if (!latestRefresh || latestRefresh.status !== 'failed') {
		return null;
	}

	return {
		errorMessage: latestRefresh.errorMessage ?? 'Story refresh failed.',
		failedAt: latestRefresh.completedAt ?? latestRefresh.startedAt,
		payload: latestRefresh.payload as StoryRefreshActivityPayload | null,
	};
};

export const failStaleActivities = async (): Promise<number> => {
	const cutoff = new Date(Date.now() - ACTIVITY_RUN_STALE_MS);
	const rows = await db
		.update(s.activity)
		.set({ status: 'failed', completedAt: new Date(), errorMessage: ACTIVITY_RUN_STALE_MESSAGE })
		.where(
			and(
				eq(s.activity.status, 'running'),
				lte(s.activity.startedAt, cutoff),
				ne(s.activity.type, 'project.synced'),
			),
		)
		.returning({ id: s.activity.id })
		.execute();
	await failInterruptedProjectSyncActivities();
	return rows.length;
};

/** Syncs have no timeout, so a sync only counts as interrupted once its server stops renewing its lease. */
export const failInterruptedProjectSyncActivities = async (): Promise<void> => {
	await db
		.update(s.activity)
		.set({ status: 'failed', completedAt: new Date(), errorMessage: 'The server running this sync stopped.' })
		.where(
			and(
				eq(s.activity.status, 'running'),
				eq(s.activity.type, 'project.synced'),
				lte(s.activity.startedAt, new Date(Date.now() - SYNC_LEASE_MS)),
				notExists(
					db
						.select({ key: s.keyedLock.key })
						.from(s.keyedLock)
						.where(
							and(
								eq(s.keyedLock.key, sql`${PROJECT_SYNC_LEASE_KEY_PREFIX} || ${s.activity.id}`),
								sql`${s.keyedLock.expiresAt} > ${databaseNow}`,
							),
						),
				),
			),
		)
		.execute();
};

export const linkStoryScheduledJob = async (storyId: string, scheduledJobId: string | null): Promise<void> => {
	await db.update(s.story).set({ scheduledJobId }).where(eq(s.story.id, storyId)).execute();
};

export type StoryOpenLink = { to: '/stories/$storyId'; params: { storyId: string } };

export interface ListActivityRow {
	activity: DBActivity;
	actorName: string | null;
	story: {
		id: string;
		slug: string;
		title: string;
		chatId: string | null;
		cacheSchedule: string | null;
		cacheScheduleDescription: string | null;
	} | null;
	storyLink: StoryOpenLink | null;
	chat: {
		id: string;
		title: string;
	} | null;
	storyShare: {
		id: string;
		visibility: StoryVisibility;
	} | null;
	chatShare: {
		id: string;
		visibility: ChatVisibility;
	} | null;
}

function buildStoryOpenLink(input: {
	storyId: string;
	ownerId: string | null;
	shareId: string | null;
	viewerId: string;
}): StoryOpenLink | null {
	const isOwner = input.ownerId !== null && input.ownerId === input.viewerId;
	if (!isOwner && !input.shareId) {
		return null;
	}
	return { to: '/stories/$storyId', params: { storyId: input.storyId } };
}

/**
 * Returns the most recent activities visible to `userId` inside `projectId`,
 * resolving the audience via JOINs on the share tables so a single activity
 * row reaches every viewer that should see it:
 *   - `story.refreshed`: the story owner, plus anyone the story is shared
 *     with (project-wide or per-user).
 *   - `story.shared` / `chat.shared`: the recipients of the share (project
 *     members or specific users), excluding the sharer themselves.
 *
 * The story/chat/share rows are eager-loaded so the feed renderer can build
 * cards without follow-up queries.
 */

const storyChat = aliasedTable(s.chat, 'story_chat');
const storyProjectShare = aliasedTable(s.sharedStory, 'story_project_share');

export const listRecentActivities = async (
	projectId: string,
	userId: string,
	limit: number,
	types?: readonly ActivityType[],
): Promise<ListActivityRow[]> => {
	await failStaleActivities();

	const lockedGroupIds = await listLockedUserGroupIds(projectId);
	const filters = [eq(s.activity.projectId, projectId), visibleToUser(projectId, userId, lockedGroupIds)];
	if (types && types.length > 0) {
		filters.push(inArray(s.activity.type, [...types]));
	}

	const rows = await db
		.select({
			activity: s.activity,
			actorName: s.user.name,
			storyId: s.story.id,
			storySlug: s.story.slug,
			storyTitle: s.story.title,
			storyChatId: s.story.chatId,
			storyCacheSchedule: s.story.cacheSchedule,
			storyCacheScheduleDescription: s.story.cacheScheduleDescription,
			storyUserId: s.story.userId,
			storyChatOwnerId: storyChat.userId,
			storyProjectShareId: storyProjectShare.id,
			chatRowId: s.chat.id,
			chatTitle: s.chat.title,
			storyShareId: s.sharedStory.id,
			storyShareVisibility: s.sharedStory.visibility,
			chatShareId: s.sharedChat.id,
			chatShareVisibility: s.sharedChat.visibility,
		})
		.from(s.activity)
		.leftJoin(s.user, eq(s.user.id, s.activity.userId))
		.leftJoin(s.story, eq(s.story.id, s.activity.storyId))
		.leftJoin(storyChat, eq(storyChat.id, s.story.chatId))
		.leftJoin(
			storyProjectShare,
			and(eq(storyProjectShare.storyId, s.story.id), eq(storyProjectShare.projectId, projectId)),
		)
		.leftJoin(s.chat, eq(s.chat.id, s.activity.chatId))
		.leftJoin(s.sharedStory, eq(s.sharedStory.id, s.activity.sharedStoryId))
		.leftJoin(s.sharedChat, eq(s.sharedChat.id, s.activity.sharedChatId))
		.where(and(...filters))
		.orderBy(desc(s.activity.startedAt))
		.limit(limit)
		.execute();

	return rows.map((row) => ({
		activity: row.activity,
		actorName: row.actorName,
		story: row.storyId
			? {
					id: row.storyId,
					slug: row.storySlug!,
					title: row.storyTitle!,
					chatId: row.storyChatId,
					cacheSchedule: row.storyCacheSchedule,
					cacheScheduleDescription: row.storyCacheScheduleDescription,
				}
			: null,
		storyLink: row.storyId
			? buildStoryOpenLink({
					storyId: row.storyId,
					ownerId: row.storyChatOwnerId ?? row.storyUserId,
					shareId: row.storyShareId ?? row.storyProjectShareId,
					viewerId: userId,
				})
			: null,
		chat: row.chatRowId
			? {
					id: row.chatRowId,
					title: row.chatTitle!,
				}
			: null,
		storyShare: row.storyShareId
			? {
					id: row.storyShareId,
					visibility: row.storyShareVisibility!,
				}
			: null,
		chatShare: row.chatShareId
			? {
					id: row.chatShareId,
					visibility: row.chatShareVisibility!,
				}
			: null,
	}));
};

/**
 * Builds the per-type audience predicate used by `listRecentActivities`.
 *
 *   - `story.refreshed`: the recorded actor (the story owner, set by both the
 *     scheduled and manual paths) plus anyone the story is shared with
 *     (project-wide or per-user). Story ownership is resolved through the
 *     story row and, for chat-based stories where `story.user_id` is null,
 *     through the underlying chat owner.
 *   - `story.shared` / `chat.shared`: the recipients of the share, excluding
 *     the sharer themselves.
 */
function visibleToUser(projectId: string, userId: string, lockedGroupIds: readonly string[]) {
	const userIsActor = eq(s.activity.userId, userId);

	const userOwnsStory = sql`EXISTS (
		SELECT 1 FROM ${s.story} st
		LEFT JOIN ${s.chat} c ON c.id = st.chat_id
		WHERE st.id = ${s.activity.storyId}
			AND (st.user_id = ${userId} OR c.user_id = ${userId})
	)`;
	const storySharedWithUser = or(
		sql`EXISTS (
			SELECT 1 FROM ${s.sharedStory} ss
			WHERE ss.story_id = ${s.activity.storyId}
				AND ss.visibility = 'project'
				AND ss.project_id = ${projectId}
		)`,
		sql`EXISTS (
			SELECT 1 FROM ${s.sharedStory} ss
			INNER JOIN ${s.sharedStoryAccess} ssa ON ssa.shared_story_id = ss.id
			WHERE ss.story_id = ${s.activity.storyId} AND ssa.user_id = ${userId}
		)`,
		sql`EXISTS (
			SELECT 1 FROM ${s.sharedStory} ss
			INNER JOIN ${s.sharedStoryGroupAccess} ssga ON ssga.shared_story_id = ss.id
			INNER JOIN ${s.userGroupMember} ugm ON ugm.group_id = ssga.group_id
			WHERE ss.story_id = ${s.activity.storyId} AND ugm.user_id = ${userId}
				${andGroupIsActive('ssga', lockedGroupIds)}
		)`,
	);

	const storyShareIncludesUser = or(
		sql`EXISTS (
			SELECT 1 FROM ${s.sharedStory} ss
			WHERE ss.id = ${s.activity.sharedStoryId}
				AND ss.visibility = 'project'
				AND ss.project_id = ${projectId}
		)`,
		sql`EXISTS (
			SELECT 1 FROM ${s.sharedStoryAccess} ssa
			WHERE ssa.shared_story_id = ${s.activity.sharedStoryId}
				AND ssa.user_id = ${userId}
		)`,
		sql`EXISTS (
			SELECT 1 FROM ${s.sharedStoryGroupAccess} ssga
			INNER JOIN ${s.userGroupMember} ugm ON ugm.group_id = ssga.group_id
			WHERE ssga.shared_story_id = ${s.activity.sharedStoryId}
				AND ugm.user_id = ${userId}
				${andGroupIsActive('ssga', lockedGroupIds)}
		)`,
	);

	const chatShareIncludesUser = or(
		sql`EXISTS (
			SELECT 1 FROM ${s.sharedChat} sc
			INNER JOIN ${s.chat} c ON c.id = sc.chat_id
			WHERE sc.id = ${s.activity.sharedChatId}
				AND sc.visibility = 'project'
				AND c.project_id = ${projectId}
		)`,
		sql`EXISTS (
			SELECT 1 FROM ${s.sharedChatAccess} sca
			WHERE sca.shared_chat_id = ${s.activity.sharedChatId}
				AND sca.user_id = ${userId}
		)`,
		sql`EXISTS (
			SELECT 1 FROM ${s.sharedChatGroupAccess} scga
			INNER JOIN ${s.userGroupMember} ugm ON ugm.group_id = scga.group_id
			WHERE scga.shared_chat_id = ${s.activity.sharedChatId}
				AND ugm.user_id = ${userId}
				${andGroupIsActive('scga', lockedGroupIds)}
		)`,
	);

	return or(
		and(eq(s.activity.type, 'story.refreshed'), or(userIsActor, userOwnsStory, storySharedWithUser)),
		and(eq(s.activity.type, 'story.shared'), ne(s.activity.userId, userId), storyShareIncludesUser),
		and(eq(s.activity.type, 'chat.shared'), ne(s.activity.userId, userId), chatShareIncludesUser),
	);
}

function andGroupIsActive(groupAccessAlias: 'ssga' | 'scga', lockedGroupIds: readonly string[]) {
	if (lockedGroupIds.length === 0) {
		return sql``;
	}
	const lockedIds = sql.join(
		lockedGroupIds.map((groupId) => sql`${groupId}`),
		sql`, `,
	);
	return sql`AND ${sql.raw(groupAccessAlias)}.group_id NOT IN (${lockedIds})`;
}
