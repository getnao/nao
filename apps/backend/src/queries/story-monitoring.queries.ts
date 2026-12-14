import { and, count, desc, eq, gte, inArray, isNotNull, lt, max, or, sql, sum } from 'drizzle-orm';

import s, { type ActivityType } from '../db/abstractSchema';
import { db } from '../db/db';
import { createInferenceCostLookup, getDateExpr } from './usage.queries';

export interface StoryCostRow {
	storyId: string;
	day: string;
	costUsd: number;
	tokens: number;
}

export interface MonitoredStoryRow {
	id: string;
	title: string;
	slug: string;
	chatId: string | null;
	isLive: boolean;
	archivedAt: Date | null;
	cacheSchedule: string | null;
	cacheScheduleDescription: string | null;
	dailyCostLimitUsd: number | null;
	ownerId: string | null;
	ownerName: string | null;
}

/** Model cost of each story per UTC day (`YYYY-MM-DD`), one story or every story of the project. */
export async function listStoryCostByDay(projectId: string, since: Date, storyId?: string): Promise<StoryCostRow[]> {
	const lookup = await createInferenceCostLookup(projectId);
	const day = getDateExpr(s.llmInference.createdAt, 'day');
	const rows = await db
		.select({
			storyId: s.llmInference.storyId,
			day: day.as('day'),
			costUsd: sql<number>`sum(${lookup.totalCost})`.as('cost_usd'),
			tokens: sum(s.llmInference.totalTokens).as('tokens'),
		})
		.from(s.llmInference)
		.leftJoin(lookup.table, lookup.joinCondition)
		.where(
			and(
				eq(s.llmInference.projectId, projectId),
				gte(s.llmInference.createdAt, since),
				storyId ? eq(s.llmInference.storyId, storyId) : isNotNull(s.llmInference.storyId),
			),
		)
		.groupBy(s.llmInference.storyId, day)
		.execute();
	return rows.map((row) => ({
		storyId: row.storyId!,
		day: row.day,
		costUsd: Number(row.costUsd ?? 0),
		tokens: Number(row.tokens ?? 0),
	}));
}

/** Model cost of each given run, keyed by activity id. */
export async function getActivityCosts(
	projectId: string,
	activityIds: string[],
): Promise<Map<string, { costUsd: number; tokens: number }>> {
	if (activityIds.length === 0) {
		return new Map();
	}
	const lookup = await createInferenceCostLookup(projectId);
	const rows = await db
		.select({
			activityId: s.llmInference.activityId,
			costUsd: sql<number>`sum(${lookup.totalCost})`.as('cost_usd'),
			tokens: sum(s.llmInference.totalTokens).as('tokens'),
		})
		.from(s.llmInference)
		.leftJoin(lookup.table, lookup.joinCondition)
		.where(inArray(s.llmInference.activityId, activityIds))
		.groupBy(s.llmInference.activityId)
		.execute();
	return new Map(
		rows.map((row) => [row.activityId!, { costUsd: Number(row.costUsd ?? 0), tokens: Number(row.tokens ?? 0) }]),
	);
}

/** Refreshes or deliveries of a story started since the given date, oldest first. */
export async function listStoryActivities(storyId: string, type: ActivityType, since: Date, limit = 5000) {
	const rows = await db
		.select({
			id: s.activity.id,
			status: s.activity.status,
			trigger: s.activity.trigger,
			startedAt: s.activity.startedAt,
			completedAt: s.activity.completedAt,
			errorMessage: s.activity.errorMessage,
			payload: s.activity.payload,
			actorName: s.user.name,
		})
		.from(s.activity)
		.leftJoin(s.user, eq(s.user.id, s.activity.userId))
		.where(and(eq(s.activity.storyId, storyId), eq(s.activity.type, type), gte(s.activity.startedAt, since)))
		.orderBy(desc(s.activity.startedAt))
		.limit(limit)
		.execute();
	return rows.reverse();
}

/** Start, end and status of every refresh since the given date, for daily stats too long to load in full. */
export async function listStoryRefreshTimes(storyId: string, since: Date) {
	return db
		.select({ status: s.activity.status, startedAt: s.activity.startedAt, completedAt: s.activity.completedAt })
		.from(s.activity)
		.where(
			and(
				eq(s.activity.storyId, storyId),
				eq(s.activity.type, 'story.refreshed'),
				gte(s.activity.startedAt, since),
			),
		)
		.execute();
}

export async function getLatestStoryActivityStart(storyId: string, type: ActivityType, status?: 'failed') {
	const [row] = await db
		.select({ startedAt: max(s.activity.startedAt) })
		.from(s.activity)
		.where(
			and(
				eq(s.activity.storyId, storyId),
				eq(s.activity.type, type),
				status ? eq(s.activity.status, status) : undefined,
			),
		)
		.execute();
	return row?.startedAt ?? null;
}

/** Every story of the project, chat stories included, with its owner. */
export async function listProjectStories(projectId: string): Promise<MonitoredStoryRow[]> {
	return db
		.select({
			id: s.story.id,
			title: s.story.title,
			slug: s.story.slug,
			chatId: s.story.chatId,
			isLive: s.story.isLive,
			archivedAt: s.story.archivedAt,
			cacheSchedule: s.story.cacheSchedule,
			cacheScheduleDescription: s.story.cacheScheduleDescription,
			dailyCostLimitUsd: s.story.dailyCostLimitUsd,
			ownerId: s.user.id,
			ownerName: s.user.name,
		})
		.from(s.story)
		.leftJoin(s.chat, eq(s.chat.id, s.story.chatId))
		.leftJoin(s.user, sql`${s.user.id} = coalesce(${s.story.userId}, ${s.chat.userId})`)
		.where(or(eq(s.story.projectId, projectId), eq(s.chat.projectId, projectId)))
		.execute();
}

/** Refreshes of the project's stories per story, UTC day and status. */
export async function countProjectRefreshes(projectId: string, since: Date) {
	const day = getDateExpr(s.activity.startedAt, 'day');
	return db
		.select({ storyId: s.activity.storyId, day: day.as('day'), status: s.activity.status, runs: count() })
		.from(s.activity)
		.where(
			and(
				eq(s.activity.projectId, projectId),
				eq(s.activity.type, 'story.refreshed'),
				gte(s.activity.startedAt, since),
			),
		)
		.groupBy(s.activity.storyId, day, s.activity.status)
		.execute();
}

/** Story views per story and reader between the given dates. */
export async function countStoryViewsByReader(projectId: string, since: Date, until?: Date) {
	return db
		.select({
			storyId: s.analyticsEvent.storyId,
			readerId: s.analyticsEvent.actorUserId,
			views: count(),
		})
		.from(s.analyticsEvent)
		.where(and(storyViewsSince(projectId, since), until ? lt(s.analyticsEvent.createdAt, until) : undefined))
		.groupBy(s.analyticsEvent.storyId, s.analyticsEvent.actorUserId)
		.execute();
}

/** Story views and distinct readers of the project per UTC day. */
export async function countStoryViewsByDay(projectId: string, since: Date) {
	const day = getDateExpr(s.analyticsEvent.createdAt, 'day');
	return db
		.select({
			day: day.as('day'),
			views: count(),
			readers: sql<number>`count(distinct ${s.analyticsEvent.actorUserId})`.as('readers'),
		})
		.from(s.analyticsEvent)
		.where(storyViewsSince(projectId, since))
		.groupBy(day)
		.execute();
}

export async function getLastStoryViews(projectId: string): Promise<Map<string, Date>> {
	const rows = await db
		.select({ storyId: s.analyticsEvent.storyId, lastViewedAt: max(s.analyticsEvent.createdAt) })
		.from(s.analyticsEvent)
		.where(storyViewsSince(projectId))
		.groupBy(s.analyticsEvent.storyId)
		.execute();
	return new Map(rows.flatMap((row) => (row.storyId && row.lastViewedAt ? [[row.storyId, row.lastViewedAt]] : [])));
}

/** Projects whose stories called a model since the given date. */
export async function listProjectsWithStoryInferences(since: Date): Promise<string[]> {
	const rows = await db
		.selectDistinct({ projectId: s.llmInference.projectId })
		.from(s.llmInference)
		.where(and(isNotNull(s.llmInference.storyId), gte(s.llmInference.createdAt, since)))
		.execute();
	return rows.map((row) => row.projectId);
}

export async function updateStoryDailyCostLimit(storyId: string, limitUsd: number | null): Promise<void> {
	await db.update(s.story).set({ dailyCostLimitUsd: limitUsd }).where(eq(s.story.id, storyId)).execute();
}

function storyViewsSince(projectId: string, since?: Date) {
	return and(
		eq(s.analyticsEvent.projectId, projectId),
		eq(s.analyticsEvent.type, 'page_view'),
		eq(s.analyticsEvent.assetType, 'story'),
		since ? gte(s.analyticsEvent.createdAt, since) : undefined,
	);
}
