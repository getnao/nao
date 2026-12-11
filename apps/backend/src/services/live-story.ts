import { createHash } from 'node:crypto';

import { stripSqlFilterBlocks } from '@nao/shared/sql-template';
import {
	STORY_NARRATIVES_REDACT_MISSING_KEY,
	STORY_QUERY_ACCESS_DENIED_MESSAGE,
	type StoryNarratives,
} from '@nao/shared/story-app';
import { extractQueryIds } from '@nao/shared/story-segments';
import { VIEWER_NARRATIVE_PLACEHOLDER } from '@nao/shared/story-viewer-restrictions';
import { LOCAL_DATABASE_ID } from '@nao/shared/tools';
import type { StoryFormat } from '@nao/shared/types';
import { TRPCError } from '@trpc/server';
import { generateText, Output } from 'ai';
import { CronExpressionParser } from 'cron-parser';
import { z } from 'zod';

import { llmTelemetry } from '../agents/telemetry';
import { queryAppDb } from '../agents/tools/query-app-db';
import { LiveCustomStoryNarrativesPrompt, LiveStoryRefreshPrompt } from '../components/ai/live-story-refresh-prompt';
import type { DBStory, DBStoryDataCache, DBStoryViewerDataCache } from '../db/abstractSchema';
import { renderToMarkdown } from '../lib/markdown';
import * as activityQueries from '../queries/activity.queries';
import * as chatQueries from '../queries/chat.queries';
import * as executeSqlQueries from '../queries/execute-sql.queries';
import * as projectQueries from '../queries/project.queries';
import { getQueryDataFromCode } from '../queries/shared-story.queries';
import * as storyQueries from '../queries/story.queries';
import * as storyFileQueries from '../queries/story-file.queries';
import * as storyViewerDataCacheQueries from '../queries/story-viewer-data-cache.queries';
import type { StoryQuerySources } from '../types/story-cache';
import type { StoryRefreshStep } from '../types/story-monitoring';
import type { ChatlessToolContext, QueryResult, ToolContext } from '../types/tools';
import { convertToTokenUsage } from '../utils/ai';
import { describeError, logger } from '../utils/logger';
import { scheduleSaveLlmInferenceRecord } from '../utils/schedule-task';
import { referencedQueryIds } from '../utils/sql-file-paths';
import type { StoryNarrativeSource } from '../utils/story-kit-narratives';
import { extractStoryNarrativeIds, extractStoryNarratives } from '../utils/story-kit-narratives';
import {
	backfillMissingQueryData,
	extractCustomStoryQueryIds,
	findMissingQueryIds,
	getStandaloneStoryQueryData,
	pickQueryData,
} from '../utils/story-query-data';
import {
	buildViewerSafeStorySource,
	extractProseBlocks,
	extractStoryLayout,
	extractStructureTokens,
	markViewerRestricted,
	type ProseBlock,
	stripHardcodedFilterOptions,
	stripViewerSensitiveTagCopy,
} from '../utils/story-structure';
import { buildChatlessToolContext, buildToolContext, MAX_OUTPUT_TOKENS } from './agent';
import { type BackgroundModel, resolveUserBackgroundModel } from './background-model.service';
import { assertProjectCloudBillingAccess } from './cloud-billing-access.service';
import { resolveExcludedColumnEnforcement } from './excluded-columns.service';
import { runQueryOnLocalFiles } from './local-query.service';
import { compileSemanticQuery, describeSemanticLayerCached, type SemanticQuery } from './semantic-layer.service';
import {
	bindSemanticQuery,
	type CatalogLoader,
	semanticBindingsFromCode,
	type SemanticStoryBindings,
} from './semantic-story-bindings';
import {
	loadStorySqlQueries,
	loadUpstreamSqlQueries,
	type SqlQueryLoader,
	type StoryQueryOrigin,
} from './story-sql-queries';
import { getActiveGroupImpersonation } from './user-group-availability.service';
import { getWarehouseRestrictions, resolveMemberRowSecurity } from './user-group-context-access.service';
import {
	buildWarehouseSqlOptions,
	executeWarehouseSql,
	validateWarehouseSql,
	WarehouseSqlError,
} from './warehouse-sql.service';

const MAX_RENDERED_ROWS = 60;

const ACCESS_DENIED_RESULT = { data: [], columns: [], accessDenied: true as const };

interface StoryRefreshTarget {
	projectId: string;
	userId: string;
	chatId: string | null;
	storyId?: string;
	activityId?: string;
	onStep?: (step: StoryRefreshStep) => void;
}

/** The user whose access a story's queries run with, in the story's project and chat, if any. */
export interface StoryExecutionPrincipal {
	projectId: string;
	ownerId: string;
	chatId: string | null;
	/** A viewer reading the owner's rows, who is not lent the owner's app database access with them. */
	ownerRowsBorrowerId?: string;
}

export interface StoryQueryScope extends StoryExecutionPrincipal {
	/** Finds the queries a local query reads from. */
	loadSqlQueries: SqlQueryLoader;
	/** The rows last saved for these queries, shown when one cannot run. */
	loadStoredQueryData: (queryIds: Set<string>) => Promise<StoryQueryData>;
}

export type StorySqlQuery = {
	sqlQuery: string;
	databaseId?: string;
	adminMode: boolean;
	semanticQuery?: SemanticQuery;
};
export type StorySqlQueries = Record<string, StorySqlQuery>;
export type StoryQueryData = Record<string, StoryQueryResult>;

export interface StoryQueryResult {
	data: unknown[];
	columns: string[];
	/** Story filters not applied to this semantic-layer query because its metrics lack their dimension. */
	skippedFilterIds?: string[];
	accessDenied?: true;
	/** Why the query failed, when the caller asked to keep the other queries running. */
	error?: string;
}

export async function executeLiveQuery(
	chatId: string,
	queryId: string,
	options: LiveQueryOptions = {},
): Promise<StoryQueryResult> {
	const { [queryId]: query } = await storyQueries.getSqlQueriesByIds(chatId, new Set([queryId]));
	if (!query) {
		throw new Error(`Query ${queryId} not found in chat ${chatId}`);
	}
	return executeSingleStoryQuery(await resolveChatQueryScope(chatId), queryId, query, options);
}

/** Runs one query of a story from its chat, or else from the SQL saved with it; a query without SQL shows its saved rows. */
export async function executeStoryLiveQuery(
	story: StoryQueryOrigin,
	queryId: string,
	options: LiveQueryOptions = {},
): Promise<StoryQueryResult> {
	const [{ [queryId]: query }, scope] = await Promise.all([
		loadStorySqlQueries(story, [queryId]),
		resolveStoryQueryScope(story),
	]);
	if (!query) {
		await assertViewerMayReadSavedRows(scope, options.viewerUserId);
		return resultOrStoredRows(scope, {}, queryId);
	}
	return executeSingleStoryQuery(scope, queryId, query, options);
}

/** Saved rows were read with the owner's access, so a viewer whose warehouse access is restricted never gets them. */
async function assertViewerMayReadSavedRows(scope: StoryQueryScope, viewerUserId: string | undefined): Promise<void> {
	if (scope.chatId && (await resolveRestrictedViewerId(scope.chatId, viewerUserId))) {
		throw new Error(STORY_QUERY_ACCESS_DENIED_MESSAGE);
	}
}

/** A query the scope could not run, e.g. one reading the app database without admin access, shows its saved rows. */
async function resultOrStoredRows(
	scope: StoryQueryScope,
	queryData: StoryQueryData,
	queryId: string,
): Promise<StoryQueryResult> {
	const result = queryData[queryId] ?? (await scope.loadStoredQueryData(new Set([queryId])))[queryId];
	if (!result) {
		throw new Error(`Query ${queryId} could not run and has no saved rows.`);
	}
	return result;
}

export interface RefreshResult {
	/** Fresh rows, plus the saved rows of queries this refresh could not run. */
	queryData: StoryQueryData;
	narratives: StoryNarratives;
	queriesRefreshed: number;
}

interface StoryRefreshOptions {
	billingAccessVerifiedProjectId?: string;
	/** The activity recording this refresh, which its model calls are billed to. */
	activityId?: string;
	onStep?: (step: StoryRefreshStep) => void;
}

interface ViewerStoryRefreshOptions extends StoryRefreshOptions {
	storyVersionId?: string;
	rowSecurityUserId?: string;
	executionContext?: ViewerExecutionContext;
}

/** `rowSecurityUserId` is the owner once an admin approved sharing the story with their row-level data rights. */
export interface StoryViewerOptions {
	viewerUserId?: string;
	rowSecurityUserId?: string;
}

interface LiveQueryOptions extends StoryRefreshOptions, StoryViewerOptions {
	/** The story displaying the query, so its parameter defaults apply to semantic-layer queries. */
	storyCode?: string;
}

export async function refreshStoryData(
	chatId: string,
	slug: string,
	options: StoryRefreshOptions = {},
): Promise<RefreshResult> {
	const { queryData, narratives, queriesRefreshed } = await refreshStory(
		await requireStoryByChatAndSlug(chatId, slug),
		options,
	);
	return { queryData, narratives, queriesRefreshed };
}

/** Refreshes a story, in a chat or standalone, with the access of its owner. */
export async function refreshStoryById(storyId: string, options: StoryRefreshOptions = {}): Promise<RefreshResult> {
	const { queryData, narratives, queriesRefreshed } = await refreshStory(await requireStoryById(storyId), options);
	return { queryData, narratives, queriesRefreshed };
}

/** Refreshes a story and closes its `story.refreshed` activity with the steps the monitoring panel shows. */
export async function refreshStoryForActivity(
	storyId: string,
	activityId: string,
	options: Pick<StoryRefreshOptions, 'billingAccessVerifiedProjectId'> = {},
): Promise<RefreshResult> {
	const steps: StoryRefreshStep[] = [];
	try {
		const result = await refreshStoryById(storyId, { ...options, activityId, onStep: (step) => steps.push(step) });
		await activityQueries.completeActivity(activityId, { queriesRefreshed: result.queriesRefreshed, steps });
		return result;
	} catch (error) {
		await activityQueries.failActivity(activityId, error instanceof Error ? error.message : String(error), {
			queriesRefreshed: 0,
			steps,
		});
		throw error;
	}
}

async function refreshStory(
	story: StoryQueryOrigin,
	options: StoryRefreshOptions = {},
): Promise<RefreshResult & { code: string }> {
	const version = await storyQueries.getLatestVersionByStoryId(story.id);
	if (!version) {
		throw new Error('Story not found');
	}

	const queryIds = await getVersionQueryIds(version);
	const sqlQueries = await loadStorySqlQueries(story, queryIds);
	if (Object.keys(sqlQueries).length === 0) {
		return unrefreshedResult(story, queryIds, version.code);
	}

	const scope = await resolveStoryQueryScope(story);
	const freshData = await executeStoryQueries(scope, sqlQueries, {
		renderSql: stripSqlFilterBlocks,
		semanticBindings: semanticBindingsFromCode(version.code),
		billingAccessVerifiedProjectId: options.billingAccessVerifiedProjectId,
		onStep: options.onStep,
	});
	if (Object.keys(freshData).length === 0) {
		return unrefreshedResult(story, queryIds, version.code);
	}
	const cachedData = await withKeptQueryData(story, queryIds, freshData);
	const queryData = pickQueryData(cachedData, queryIds);
	const target = {
		projectId: scope.projectId,
		userId: scope.ownerId,
		chatId: story.chatId,
		storyId: story.id,
		activityId: options.activityId,
		onStep: options.onStep,
	};
	const code = await refreshDynamicCode(story.id, target, version, queryData);
	const generatedNarratives =
		version.isLiveTextDynamic && version.format === 'custom'
			? await keepCurrentTextOnFailure(
					target,
					() => regenerateCustomStoryNarratives(target, version, queryData),
					() => getCachedNarratives(story.id),
				)
			: undefined;
	const refreshedQueries = Object.fromEntries(Object.entries(sqlQueries).filter(([id]) => id in freshData));
	await storyQueries.upsertStoryDataCacheByStoryId(
		story.id,
		cachedData,
		generatedNarratives,
		buildQuerySources(refreshedQueries),
	);
	await storyQueries.clearStoryAutoFixAttempt(story.id);

	return {
		queryData,
		code,
		narratives: generatedNarratives ?? {},
		queriesRefreshed: Object.keys(freshData).length,
	};
}

/** A standalone story reads queries that none of its saved SQL can rerun, so going live would change nothing. */
export async function hasOnlyFrozenQueries(story: StoryQueryOrigin): Promise<boolean> {
	const queryIds = await getLatestQueryIds(story.id);
	return queryIds.size > 0 && Object.keys(await loadStorySqlQueries(story, queryIds)).length === 0;
}

/** The queries the latest version of a story reads but has no SQL for. */
export async function listQueryIdsWithoutSql(story: StoryQueryOrigin): Promise<Set<string>> {
	const queryIds = await getLatestQueryIds(story.id);
	const queries = await loadStorySqlQueries(story, queryIds);
	return new Set([...queryIds].filter((id) => !(id in queries)));
}

async function getLatestQueryIds(storyId: string): Promise<Set<string>> {
	const version = await storyQueries.getLatestVersionByStoryId(storyId);
	return version ? getVersionQueryIds(version) : new Set<string>();
}

async function getVersionQueryIds(version: { id: string; code: string; format: StoryFormat }): Promise<Set<string>> {
	if (version.format === 'classic') {
		return extractQueryIds(version.code);
	}
	return extractCustomStoryQueryIds(await storyFileQueries.listVersionFiles(version.id));
}

/**
 * Cached rows a refresh did not replace are kept: those of queries it could not run (no SQL, or the app database
 * without admin access), and for a standalone story those only older versions use, since its history reads them
 * from this cache while a chat story's reads them from its chat.
 */
async function withKeptQueryData(
	story: StoryQueryOrigin,
	queryIds: Set<string>,
	freshData: StoryQueryData,
): Promise<StoryQueryData> {
	const cached = (await storyQueries.getStoryDataCacheByStoryId(story.id))?.queryData ?? {};
	return { ...(story.chatId ? pickQueryData(cached, queryIds) : cached), ...freshData };
}

/** Nothing could run, so the cache keeps its date and the text is not rewritten from rows that did not change. */
async function unrefreshedResult(
	story: StoryQueryOrigin,
	queryIds: Set<string>,
	code: string,
): Promise<RefreshResult & { code: string }> {
	const queryData = pickQueryData(await withKeptQueryData(story, queryIds, {}), queryIds);
	return { queryData, code, narratives: {}, queriesRefreshed: 0 };
}

async function refreshDynamicCode(
	storyId: string,
	target: StoryRefreshTarget,
	version: { id: string; title: string; code: string; format: StoryFormat; isLiveTextDynamic: boolean },
	queryData: StoryQueryData,
): Promise<string> {
	if (!version.isLiveTextDynamic || version.format !== 'classic') {
		return version.code;
	}
	const newCode = await keepCurrentTextOnFailure(
		target,
		() => generateDynamicStoryCode(target, version.title, version.code, queryData),
		async () => null,
	);
	if (!newCode) {
		return version.code;
	}
	const isSaved = await storyQueries.updateVersionCodeIfLatest(storyId, version.id, newCode);
	return isSaved ? newCode : version.code;
}

export interface StoryQueryDataResult {
	queryData: Record<string, { data: unknown[]; columns: string[] }> | null;
	cachedAt: Date | null;
	code: string;
	allowsPersistedFallback?: boolean;
	needsRefresh?: boolean;
}

interface StoryQueryDataOptions extends StoryViewerOptions {
	storyVersionId?: string;
	/** Return the stored data right away and leave the refresh to the caller, instead of refreshing inline. */
	deferRefresh?: boolean;
	/** Same, but only for a story that was never cached, so going live does not block on its first refresh. */
	deferFirstRefresh?: boolean;
}

export type StoryDataSource = Pick<DBStory, 'id' | 'chatId' | 'slug' | 'isLive' | 'cacheSchedule'>;

/** The rows a story's readers get: a chat story without live rows shows its saved rows, filled in from its chat. */
export async function getStoryReaderQueryData(
	story: StoryDataSource,
	code: string,
	options: StoryQueryDataOptions = {},
): Promise<StoryQueryDataResult> {
	if (!story.chatId) {
		return getStandaloneStoryLiveQueryData(story.id, code, story.isLive, story.cacheSchedule, options);
	}
	const storyData = await getStoryQueryData(
		story.chatId,
		story.slug,
		code,
		story.isLive,
		story.cacheSchedule,
		options,
	);
	if (!storyData.allowsPersistedFallback) {
		return storyData;
	}
	const cache = await storyQueries.getStoryDataCacheByStoryId(story.id);
	return {
		...storyData,
		queryData: await backfillMissingQueryData(code, cache?.queryData ?? null, { chatId: story.chatId }),
	};
}

export async function getStoryQueryData(
	chatId: string,
	slug: string,
	code: string,
	isLive: boolean,
	cacheSchedule: string | null,
	options: StoryQueryDataOptions = {},
): Promise<StoryQueryDataResult> {
	const viewerUserId = await resolveRestrictedViewerId(chatId, options);
	if (viewerUserId) {
		const snapshot = await loadViewerStorySnapshot(
			{
				chatId,
				slug,
				storyVersionId: options.storyVersionId,
				viewerUserId,
				rowSecurityUserId: options.rowSecurityUserId,
			},
			(cache) => !isCacheExpired(cache.cachedAt, cacheSchedule),
		);
		const queryData = omitAccessDeniedQueries(snapshot.queryData);
		return {
			queryData: Object.keys(queryData).length > 0 ? queryData : null,
			cachedAt: snapshot.cachedAt,
			code: snapshot.code,
		};
	}
	if (!isLive) {
		return {
			queryData: await getQueryDataFromCode(chatId, code),
			cachedAt: null,
			code,
			allowsPersistedFallback: true,
		};
	}
	return getLiveStoryQueryData(
		{
			readCache: () => storyQueries.getStoryDataCacheByChatAndSlug(chatId, slug),
			readStored: (cache) => resolveStoredQueryData(chatId, code, cache),
			refresh: async () => {
				const { queryData, code: refreshedCode } = await refreshStory(
					await requireStoryByChatAndSlug(chatId, slug),
				);
				return {
					queryData: Object.keys(queryData).length > 0 ? queryData : null,
					cachedAt: new Date(),
					code: refreshedCode,
				};
			},
		},
		code,
		cacheSchedule,
		options,
	);
}

/** The rows of a story without a chat: the frozen snapshot, or once live, rows refreshed from the SQL saved with it. */
export async function getStandaloneStoryLiveQueryData(
	storyId: string,
	code: string,
	isLive: boolean,
	cacheSchedule: string | null,
	options: StoryQueryDataOptions = {},
): Promise<StoryQueryDataResult> {
	if (!isLive) {
		return getStandaloneStoryQueryData(storyId, code);
	}
	const readStored = async (cache: DBStoryDataCache | null): Promise<StoryQueryDataResult> => {
		return {
			queryData: cache ? pickQueryData(cache.queryData, extractQueryIds(code)) : null,
			cachedAt: cache?.cachedAt ?? null,
			code,
		};
	};
	return getLiveStoryQueryData(
		{
			readCache: () => storyQueries.getStoryDataCacheByStoryId(storyId),
			readStored,
			refresh: async (cache) => {
				const {
					queryData,
					code: refreshedCode,
					queriesRefreshed,
				} = await refreshStory(await requireStoryById(storyId));
				if (queriesRefreshed === 0) {
					return readStored(cache);
				}
				return { queryData, cachedAt: new Date(), code: refreshedCode };
			},
		},
		code,
		cacheSchedule,
		options,
	);
}

interface LiveStoryDataSource {
	readCache: () => Promise<DBStoryDataCache | null>;
	/** The data shown without refreshing, from the cache when there is one. */
	readStored: (cache: DBStoryDataCache | null) => Promise<StoryQueryDataResult>;
	refresh: (cache: DBStoryDataCache | null) => Promise<StoryQueryDataResult>;
}

async function getLiveStoryQueryData(
	source: LiveStoryDataSource,
	code: string,
	cacheSchedule: string | null,
	options: StoryQueryDataOptions,
): Promise<StoryQueryDataResult> {
	const cache = await source.readCache();

	if (cache && !isCacheExpired(cache.cachedAt, cacheSchedule)) {
		return source.readStored(cache);
	}

	if (shouldDeferRefresh(options, cache, code)) {
		return { ...(await source.readStored(cache)), needsRefresh: true };
	}

	try {
		return await source.refresh(cache);
	} catch {
		return source.readStored(cache);
	}
}

/**
 * The viewer a story has to be rebuilt for: someone other than its owner whose warehouse access is restricted.
 * Everyone else reads the copy built with the owner's access, as does a viewer restricted only in rows once they
 * read the owner's rows.
 */
export async function resolveRestrictedViewerId(
	chatId: string,
	{ viewerUserId, rowSecurityUserId }: StoryViewerOptions,
): Promise<string | undefined> {
	if (!viewerUserId) {
		return undefined;
	}
	const [projectId, ownerId] = await Promise.all([requireChatProjectId(chatId), chatQueries.getChatOwnerId(chatId)]);
	if (viewerUserId === ownerId && !(await getActiveGroupImpersonation(projectId, viewerUserId))) {
		return undefined;
	}
	const restrictions = await getWarehouseRestrictions(projectId, viewerUserId);
	const readsOwnerRows = rowSecurityUserId !== undefined && rowSecurityUserId === ownerId;
	return restrictions.tablesOrColumns || (restrictions.rows && !readsOwnerRows) ? viewerUserId : undefined;
}

export interface ViewerStoryRequest {
	chatId: string;
	slug: string;
	storyVersionId?: string;
	viewerUserId: string;
	rowSecurityUserId?: string;
	/** The viewer's context when the caller already built it, so their access is resolved once per request. */
	executionContext?: ViewerExecutionContext;
}

/** A story as one restricted viewer sees it. A query they cannot read stays in `queryData`, flagged `accessDenied`. */
export interface ViewerStorySnapshot {
	queryData: StoryQueryData;
	narratives: StoryNarratives;
	code: string;
	cachedAt: Date;
}

const pendingViewerRefreshes = new Map<string, Promise<ViewerStorySnapshot>>();

/**
 * The viewer's copy of a story: their cache while `isUsable` accepts it, otherwise rebuilt with their access. Blocks
 * of one page asking at once share a single rebuild, and a failed rebuild falls back to what the cache holds. The
 * owner's stored results are never used: they were produced with the owner's row-level security.
 */
export async function loadViewerStorySnapshot(
	request: ViewerStoryRequest,
	isUsable: (cache: DBStoryViewerDataCache) => boolean,
): Promise<ViewerStorySnapshot> {
	const { chatId, slug, viewerUserId } = request;
	const story = await requireStoryByChatAndSlug(chatId, slug);
	const storyVersionId = request.storyVersionId ?? (await storyQueries.getLatestVersionByStoryId(story.id))?.id;
	if (!storyVersionId) {
		throw new Error('Story not found');
	}
	const executionContext =
		request.executionContext ??
		(await createStoryExecutionContext(chatId, viewerUserId, request.rowSecurityUserId));
	const cacheKey = {
		storyId: story.id,
		storyVersionId,
		userId: viewerUserId,
		permissionRevision: executionContext.permissionRevision,
	};
	const cache = await storyViewerDataCacheQueries.getStoryViewerDataCache(cacheKey);
	if (cache && isUsable(cache)) {
		return toViewerStorySnapshot(cache);
	}

	const pendingKey = Object.values(cacheKey).join(':');
	const refresh =
		pendingViewerRefreshes.get(pendingKey) ??
		refreshStoryForViewer(story, viewerUserId, { storyVersionId, executionContext }).finally(() =>
			pendingViewerRefreshes.delete(pendingKey),
		);
	pendingViewerRefreshes.set(pendingKey, refresh);
	try {
		return await refresh;
	} catch (error) {
		if (cache) {
			return toViewerStorySnapshot(cache);
		}
		throw error;
	}
}

function toViewerStorySnapshot(cache: DBStoryViewerDataCache): ViewerStorySnapshot {
	return {
		queryData: cache.queryData,
		narratives: cache.analysisResults ?? {},
		code: cache.code,
		cachedAt: cache.cachedAt,
	};
}

/**
 * Rebuilds a story for a viewer whose warehouse access is restricted: its queries run as that viewer and its text is
 * rewritten from the rows they may read, never from the owner's.
 */
export async function refreshStoryForViewer(
	story: StoryQueryOrigin,
	viewerUserId: string,
	options: ViewerStoryRefreshOptions = {},
): Promise<ViewerStorySnapshot> {
	const version = options.storyVersionId
		? await storyQueries.getVersionById(story.id, options.storyVersionId)
		: await storyQueries.getLatestVersionByStoryId(story.id);
	if (!version) {
		throw new Error('Story not found');
	}

	const queryIds = await getVersionQueryIds(version);
	const sqlQueries = await loadStorySqlQueries(story, queryIds);
	const scope = runBy(await resolveStoryQueryScope(story), viewerUserId);
	const executionContext =
		options.executionContext ??
		(await createViewerExecutionContext(scope, viewerUserId, options.rowSecurityUserId));
	const freshData =
		Object.keys(sqlQueries).length > 0
			? await executeStoryQueries(scope, sqlQueries, {
					renderSql: stripSqlFilterBlocks,
					semanticBindings: semanticBindingsFromCode(version.code),
					executionContext,
					billingAccessVerifiedProjectId: options.billingAccessVerifiedProjectId,
				})
			: {};
	const queryData = Object.fromEntries([...queryIds].map((id) => [id, freshData[id] ?? ACCESS_DENIED_RESULT]));
	const readableData = omitAccessDeniedQueries(queryData);
	const target = { projectId: scope.projectId, userId: viewerUserId, chatId: story.chatId, storyId: story.id };
	const [code, narratives] = await Promise.all([
		buildViewerStoryCode(target, version, queryIds, readableData),
		buildViewerNarratives(target, version, readableData),
	]);

	const cachedAt = new Date();
	await storyViewerDataCacheQueries.upsertStoryViewerDataCache({
		storyId: version.storyId,
		storyVersionId: version.id,
		userId: viewerUserId,
		permissionRevision: executionContext.permissionRevision,
		queryData,
		code,
		analysisResults: narratives,
		cachedAt,
	});
	return { queryData, narratives, code, cachedAt };
}

/** The owner's prose may quote rows the viewer cannot read, so it is rewritten from a source stripped of it. */
async function buildViewerStoryCode(
	target: StoryRefreshTarget,
	version: { code: string; format: StoryFormat },
	queryIds: Set<string>,
	readableData: StoryQueryData,
): Promise<string> {
	if (version.format !== 'classic') {
		return version.code;
	}
	const safeSource = buildViewerSafeStorySource(version.code);
	const hasRowsToWriteAbout = queryIds.size > 0 && Object.keys(readableData).length > 0;
	const rewritten = hasRowsToWriteAbout
		? await generateDynamicStoryCode(target, 'Story', safeSource, readableData, true).catch(() => null)
		: null;
	return stripHardcodedFilterOptions(rewritten ? markViewerRestricted(rewritten) : safeSource);
}

/** The model only gets the narratives' ids and the viewer's rows; a narrative it does not rewrite stays blank. */
async function buildViewerNarratives(
	target: StoryRefreshTarget,
	version: { id: string; format: StoryFormat; isLiveTextDynamic: boolean },
	readableData: StoryQueryData,
): Promise<StoryNarratives> {
	if (version.format !== 'custom') {
		return {};
	}
	const narrativeIds = extractStoryNarrativeIds(await storyFileQueries.listVersionFiles(version.id));
	const canRewrite = version.isLiveTextDynamic && Object.keys(readableData).length > 0;
	const placeholders = narrativeIds.map((id) => ({ id, text: VIEWER_NARRATIVE_PLACEHOLDER }));
	const rewritten = canRewrite
		? await rewriteNarratives(target, 'Story', placeholders, readableData).catch(() => ({}))
		: {};
	return blankMissingNarratives(narrativeIds, rewritten);
}

/** Every narrative of the version, blank: what a restricted viewer gets in place of the owner's static text. */
export async function blankViewerNarratives(storyVersionId: string): Promise<StoryNarratives> {
	return blankMissingNarratives(extractStoryNarrativeIds(await storyFileQueries.listVersionFiles(storyVersionId)));
}

function blankMissingNarratives(narrativeIds: string[], narratives: StoryNarratives = {}): StoryNarratives {
	return {
		[STORY_NARRATIVES_REDACT_MISSING_KEY]: '',
		...Object.fromEntries(narrativeIds.map((id) => [id, narratives[id] ?? ''])),
	};
}

function shouldDeferRefresh(options: StoryQueryDataOptions, cache: DBStoryDataCache | null, code: string): boolean {
	const isDeferred = options.deferRefresh || (options.deferFirstRefresh && cache === null);
	return Boolean(isDeferred) && extractQueryIds(code).size > 0;
}

async function resolveStoredQueryData(
	chatId: string,
	code: string,
	cache: DBStoryDataCache | null,
): Promise<StoryQueryDataResult> {
	if (cache) {
		return resolveLegacyCache(chatId, code, cache);
	}
	return {
		queryData: await getQueryDataFromCode(chatId, code),
		cachedAt: null,
		code,
	};
}

async function resolveLegacyCache(
	chatId: string,
	code: string,
	cache: DBStoryDataCache,
): Promise<StoryQueryDataResult> {
	const missing = findMissingQueryIds(code, cache.queryData);
	const queryData =
		missing.length > 0 ? await backfillMissingQueryData(code, cache.queryData, { chatId }) : cache.queryData;
	return { queryData, cachedAt: cache.cachedAt, code };
}

function buildQuerySources(sqlQueries: StorySqlQueries): StoryQuerySources {
	return Object.fromEntries(
		Object.entries(sqlQueries).map(([queryId, query]) => {
			const databaseId = query.databaseId ?? null;
			const normalizedSql = normalizeEffectiveSql(query.sqlQuery);
			const canonicalSource = JSON.stringify({
				sql: normalizedSql,
				databaseId,
				adminMode: query.adminMode,
			});
			return [
				queryId,
				{
					fingerprint: createHash('sha256').update(canonicalSource).digest('hex'),
					databaseId,
					adminMode: query.adminMode,
				},
			];
		}),
	);
}

function toFailedQueryResult(error: unknown): ExecutedQueryResult {
	return { data: [], columns: [], error: error instanceof Error ? error.message : String(error) };
}

export function omitAccessDeniedQueries(queryData: StoryQueryData): StoryQueryData {
	return Object.fromEntries(Object.entries(queryData).filter(([, result]) => !result.accessDenied));
}

function normalizeEffectiveSql(sql: string): string {
	return stripSqlFilterBlocks(sql).replaceAll('\r\n', '\n').trim();
}

export interface StoryExecutionContext {
	toolContext: ToolContext | ChatlessToolContext;
	enforceExcludedColumns: boolean;
	/** Runs as a restricted viewer: a query the warehouse refuses comes back `accessDenied` instead of failing. */
	isViewerScoped: boolean;
}

export interface ViewerExecutionContext extends StoryExecutionContext {
	/** Identifies the access the viewer's rows were read with, so a cache written under other access never matches. */
	permissionRevision: string;
}

type ExecutedQueryResult = QueryResult & Pick<StoryQueryResult, 'accessDenied' | 'skippedFilterIds' | 'error'>;

interface StoryQueryExecutionOptions {
	renderSql: (sqlQuery: string) => string;
	/** Story parameters and dimension filters applied to semantic-layer queries. */
	semanticBindings?: SemanticStoryBindings;
	executionContext?: StoryExecutionContext;
	billingAccessVerifiedProjectId?: string;
	/** A failing query comes back with its `error` instead of failing every query of the story. */
	isolateQueryFailures?: boolean;
	onStep?: (step: StoryRefreshStep) => void;
}

/**
 * Runs the story's queries where each one belongs: the app database, nao's local DuckDB or the
 * warehouse. A local query reads earlier results as tables, so the queries it references are
 * refreshed first and their fresh rows handed to DuckDB in place of the ones stored in the chat.
 * App database queries only run when the scope's owner is a project admin; otherwise they are
 * left out of the results.
 */
export async function executeStoryQueries(
	scope: StoryQueryScope,
	sqlQueries: StorySqlQueries,
	options: StoryQueryExecutionOptions,
): Promise<StoryQueryData> {
	const projectId = options.executionContext?.toolContext.projectId ?? scope.projectId;
	if (options.billingAccessVerifiedProjectId !== projectId) {
		await assertProjectCloudBillingAccess(projectId);
	}
	const queries: StorySqlQueries = {
		...(await loadUpstreamSqlQueries(sqlQueries, scope.loadSqlQueries)),
		...sqlQueries,
	};
	const runnableIds = findRunnableQueryIds(queries, {
		canRunAdminQueries: await canRunAdminQueriesAs(scope, queries),
		hasChat: scope.chatId !== null && !options.executionContext?.isViewerScoped,
		renderSql: options.renderSql,
	});
	const executionContext = Object.values(queries).some((query) => !query.adminMode)
		? (options.executionContext ?? (await createOwnerExecutionContext(scope)))
		: null;
	const running = new Map<string, Promise<ExecutedQueryResult>>();
	const loadCatalog = executionContext ? memoizeCatalog(executionContext) : async () => null;

	const run = (queryId: string, ancestors: Set<string>): Promise<ExecutedQueryResult> => {
		const pending = running.get(queryId) ?? execute(queryId, ancestors);
		running.set(queryId, pending);
		return pending;
	};

	const execute = async (queryId: string, ancestors: Set<string>): Promise<ExecutedQueryResult> => {
		const query = queries[queryId]!;
		const sql = options.renderSql(query.sqlQuery);
		if (query.adminMode) {
			return executeAppDatabaseSql(projectId, sql);
		}
		if (!executionContext) {
			throw new Error('Live Story warehouse query has no execution context.');
		}
		if (query.semanticQuery) {
			const bound = await bindSemanticQuery(query.semanticQuery, options.semanticBindings, loadCatalog);
			const result = await compileAndExecuteSemanticQuery(bound.query, executionContext);
			return bound.skippedFilterIds.length > 0 ? { ...result, skippedFilterIds: bound.skippedFilterIds } : result;
		}
		if (query.databaseId !== LOCAL_DATABASE_ID) {
			return executeBillingValidatedRawSql(sql, { executionContext, databaseId: query.databaseId });
		}

		const lineage = new Set([...ancestors, queryId]);
		const upstreamIds = referencedQueryIds(sql).filter(
			(id) => id in queries && !lineage.has(id) && runnableIds.has(id),
		);
		const upstreamResults = await Promise.all(upstreamIds.map(async (id) => [id, await run(id, lineage)] as const));
		if (upstreamResults.some(([, result]) => result.accessDenied)) {
			return ACCESS_DENIED_RESULT;
		}
		upstreamResults.forEach(([id, result]) => executionContext.toolContext.queryResults.set(id, result));
		return executeLocalSql(sql, executionContext.toolContext);
	};

	const settled = await Promise.allSettled(
		Object.keys(sqlQueries)
			.filter((queryId) => runnableIds.has(queryId))
			.map(async (queryId) => {
				const result = timeQueryStep(queryId, run(queryId, new Set()), options.onStep);
				return [
					queryId,
					await (options.isolateQueryFailures ? result.catch(toFailedQueryResult) : result),
				] as const;
			}),
	);
	return Object.fromEntries(settled.map(unwrapSettled));
}

/** Every query settles before a failure surfaces, so each one reports its step. */
function unwrapSettled<T>(result: PromiseSettledResult<T>): T {
	if (result.status === 'rejected') {
		throw result.reason;
	}
	return result.value;
}

async function timeQueryStep(
	queryId: string,
	result: Promise<ExecutedQueryResult>,
	onStep: ((step: StoryRefreshStep) => void) | undefined,
): Promise<ExecutedQueryResult> {
	const startedAt = Date.now();
	const step = { id: queryId, kind: 'query' as const };
	try {
		const settled = await result;
		onStep?.({ ...step, status: 'completed', durationMs: Date.now() - startedAt, rows: settled.data.length });
		return settled;
	} catch (error) {
		onStep?.({ ...step, status: 'failed', durationMs: Date.now() - startedAt, error: describeError(error) });
		throw error;
	}
}

interface RunnableQueryRules {
	canRunAdminQueries: boolean;
	/** A chat keeps the rows its owner got from queries run there, so the owner's local query can read one without its SQL. */
	hasChat: boolean;
	renderSql: (sqlQuery: string) => string;
}

/**
 * A query runs unless it reads the app database without admin access, or it is a local query reading a result
 * that cannot be produced: such a query keeps its saved rows instead of failing the whole refresh.
 */
function findRunnableQueryIds(queries: StorySqlQueries, rules: RunnableQueryRules): Set<string> {
	const verdicts = new Map<string, boolean>();

	function canRun(queryId: string, lineage: Set<string>): boolean {
		const query = queries[queryId];
		if (!query) {
			return rules.hasChat;
		}
		if (query.adminMode) {
			return rules.canRunAdminQueries;
		}
		if (query.databaseId !== LOCAL_DATABASE_ID) {
			return true;
		}
		const nextLineage = new Set([...lineage, queryId]);
		return referencedQueryIds(rules.renderSql(query.sqlQuery))
			.filter((id) => !nextLineage.has(id))
			.every((id) => isRunnable(id, nextLineage));
	}

	function isRunnable(queryId: string, lineage: Set<string>): boolean {
		const known = verdicts.get(queryId);
		if (known !== undefined) {
			return known;
		}
		const verdict = canRun(queryId, lineage);
		verdicts.set(queryId, verdict);
		return verdict;
	}

	return new Set(Object.keys(queries).filter((queryId) => isRunnable(queryId, new Set())));
}

/**
 * The owner's current role decides, so a story never reads the app database with access its owner lost. A viewer
 * borrowing the owner's rows needs that role themselves.
 */
async function canRunAdminQueriesAs(principal: StoryExecutionPrincipal, queries: StorySqlQueries): Promise<boolean> {
	if (!Object.values(queries).some((query) => query.adminMode)) {
		return false;
	}
	const userId = principal.ownerRowsBorrowerId ?? principal.ownerId;
	return (await projectQueries.getUserRoleInProject(principal.projectId, userId)) === 'admin';
}

async function executeSingleStoryQuery(
	scope: StoryQueryScope,
	queryId: string,
	query: StorySqlQuery,
	options: LiveQueryOptions,
): Promise<StoryQueryResult> {
	const viewerUserId = scope.chatId ? await resolveRestrictedViewerId(scope.chatId, options) : undefined;
	const runScope = viewerUserId ? runBy(scope, viewerUserId) : lendOwnerRows(scope, options);
	const queryData = await executeStoryQueries(
		runScope,
		{ [queryId]: query },
		{
			renderSql: stripSqlFilterBlocks,
			semanticBindings: options.storyCode ? semanticBindingsFromCode(options.storyCode) : undefined,
			billingAccessVerifiedProjectId: options.billingAccessVerifiedProjectId,
			executionContext: viewerUserId
				? await createViewerExecutionContext(runScope, viewerUserId, options.rowSecurityUserId)
				: undefined,
		},
	);
	if (!viewerUserId) {
		return resultOrStoredRows(scope, queryData, queryId);
	}
	const result = queryData[queryId];
	if (!result || result.accessDenied) {
		throw new Error(STORY_QUERY_ACCESS_DENIED_MESSAGE);
	}
	return result;
}

/** The same queries run by `userId` in place of the story owner, so warehouse and admin access follow that user. */
export function runBy(scope: StoryQueryScope, userId: string): StoryQueryScope {
	return { ...scope, ownerId: userId };
}

/** The owner's scope for a viewer reading the owner's rows once an admin approved it. */
export function lendOwnerRows(
	scope: StoryQueryScope,
	{ viewerUserId, rowSecurityUserId }: StoryViewerOptions,
): StoryQueryScope {
	return viewerUserId && rowSecurityUserId ? { ...scope, ownerRowsBorrowerId: viewerUserId } : scope;
}

export async function resolveChatQueryScope(chatId: string): Promise<StoryQueryScope> {
	const [projectId, ownerId] = await Promise.all([requireChatProjectId(chatId), chatQueries.getChatOwnerId(chatId)]);
	if (!ownerId) {
		throw new Error('Chat owner not found');
	}
	return {
		projectId,
		ownerId,
		chatId,
		loadSqlQueries: (queryIds) => storyQueries.getSqlQueriesByIds(chatId, queryIds),
		loadStoredQueryData: (queryIds) => executeSqlQueries.getLatestSqlQueryDataByIds(chatId, queryIds),
	};
}

/** A story's queries run as its owner, never as the viewer, whether the story lives in a chat or stands alone. */
export async function resolveStoryQueryScope(story: StoryQueryOrigin): Promise<StoryQueryScope> {
	const [projectId, ownerId] = await Promise.all([
		storyQueries.getStoryProjectId(story.id),
		storyQueries.getStoryOwnerId(story.id),
	]);
	if (!projectId || !ownerId) {
		throw new Error('Story owner not found');
	}
	return {
		projectId,
		ownerId,
		chatId: story.chatId,
		loadSqlQueries: (queryIds) => loadStorySqlQueries(story, queryIds),
		loadStoredQueryData: (queryIds) => loadStoredStoryQueryData(story, queryIds),
	};
}

/** The rows saved with the story, or else the ones its chat stored when the queries ran there. */
async function loadStoredStoryQueryData(story: StoryQueryOrigin, queryIds: Set<string>): Promise<StoryQueryData> {
	const cache = await storyQueries.getStoryDataCacheByStoryId(story.id);
	const saved = cache ? pickQueryData(cache.queryData, queryIds) : {};
	const missingIds = new Set([...queryIds].filter((id) => !(id in saved)));
	if (!story.chatId || missingIds.size === 0) {
		return saved;
	}
	return { ...(await executeSqlQueries.getLatestSqlQueryDataByIds(story.chatId, missingIds)), ...saved };
}

interface RawSqlExecutionOptions {
	executionContext: Pick<StoryExecutionContext, 'toolContext' | 'enforceExcludedColumns'> &
		Partial<Pick<StoryExecutionContext, 'isViewerScoped'>>;
	databaseId?: string;
	billingAccessVerifiedProjectId?: string;
}

export async function executeRawSql(sqlQuery: string, options: RawSqlExecutionOptions): Promise<QueryResult> {
	const projectId = options.executionContext.toolContext.projectId;
	if (options.billingAccessVerifiedProjectId !== projectId) {
		await assertProjectCloudBillingAccess(projectId);
	}
	return executeBillingValidatedRawSql(sqlQuery, options);
}

async function executeBillingValidatedRawSql(
	sqlQuery: string,
	options: RawSqlExecutionOptions,
): Promise<ExecutedQueryResult> {
	const context = options.executionContext.toolContext;
	if (options.databaseId === LOCAL_DATABASE_ID) {
		return executeLocalSql(sqlQuery, context);
	}

	try {
		const data = await executeWarehouseSql(
			sqlQuery,
			buildWarehouseSqlOptions(options.executionContext, options.databaseId),
		);
		return { data: data.data, columns: data.columns };
	} catch (error) {
		if (options.executionContext.isViewerScoped && error instanceof WarehouseSqlError && error.status === 403) {
			return ACCESS_DENIED_RESULT;
		}
		throw error;
	}
}

/** The type of the database a raw query on `databaseId` runs against, as resolved by the warehouse executor. */
export async function resolveRawSqlDatabaseType(
	executionContext: StoryExecutionContext,
	databaseId: string | undefined,
): Promise<string> {
	if (databaseId === LOCAL_DATABASE_ID) {
		return 'duckdb';
	}
	const { dialect } = await validateWarehouseSql('SELECT 1', buildWarehouseSqlOptions(executionContext, databaseId));
	return dialect.toLowerCase();
}

function memoizeCatalog(executionContext: StoryExecutionContext): CatalogLoader {
	let catalog: ReturnType<CatalogLoader> | null = null;
	return () => {
		catalog ??= describeSemanticLayerCached(executionContext.toolContext).catch(() => null);
		return catalog;
	};
}

/** Compiled again on every run, so the story follows the semantic layer's current metric definitions. */
async function compileAndExecuteSemanticQuery(
	semanticQuery: SemanticQuery,
	executionContext: StoryExecutionContext,
): Promise<QueryResult> {
	const compiled = await compileSemanticQuery(semanticQuery, executionContext.toolContext);
	return executeBillingValidatedRawSql(compiled.sql, { executionContext, databaseId: compiled.database_id });
}

async function executeLocalSql(sqlQuery: string, context: ToolContext | ChatlessToolContext): Promise<QueryResult> {
	const { result } = await runQueryOnLocalFiles(sqlQuery, context);
	return { data: result.data, columns: result.columns };
}

/** Queries run with the access of `viewerUserId` when given, of the chat owner otherwise. */
export async function createStoryExecutionContext(
	chatId: string,
	viewerUserId: string,
	rowSecurityUserId?: string,
): Promise<ViewerExecutionContext>;
export async function createStoryExecutionContext(
	chatId: string,
	viewerUserId?: string,
	rowSecurityUserId?: string,
): Promise<StoryExecutionContext>;
export async function createStoryExecutionContext(
	chatId: string,
	viewerUserId?: string,
	rowSecurityUserId?: string,
): Promise<StoryExecutionContext> {
	const projectId = await requireChatProjectId(chatId);
	if (viewerUserId) {
		return createViewerExecutionContext({ projectId, chatId }, viewerUserId, rowSecurityUserId);
	}
	const ownerId = await chatQueries.getChatOwnerId(chatId);
	if (!ownerId) {
		throw new Error('Chat owner not found');
	}
	return createOwnerExecutionContext({ projectId, ownerId, chatId });
}

export async function createOwnerExecutionContext(principal: StoryExecutionPrincipal): Promise<StoryExecutionContext> {
	return buildExecutionContext(principal, false);
}

/**
 * The project revision is read before the viewer's access, so access that changes in between yields a revision no
 * later read computes again, rather than rows of the old access filed under the new one. With `rowSecurityUserId`,
 * only the rows follow that user: tables and columns stay the viewer's.
 */
export async function createViewerExecutionContext(
	story: Pick<StoryExecutionPrincipal, 'projectId' | 'chatId'>,
	viewerUserId: string,
	rowSecurityUserId?: string,
): Promise<ViewerExecutionContext> {
	const { projectId, chatId } = story;
	const viewerCacheRevision = await storyViewerDataCacheQueries.getProjectViewerCacheRevision(projectId);
	const viewerContext = await buildExecutionContext({ projectId, chatId, ownerId: viewerUserId }, true);
	const context = rowSecurityUserId
		? {
				...viewerContext,
				toolContext: {
					...viewerContext.toolContext,
					warehouseRowSecurity: await resolveMemberRowSecurity(projectId, rowSecurityUserId),
				},
			}
		: viewerContext;
	const permissions = [
		context.toolContext.warehouseTableAccess,
		context.toolContext.warehouseColumnSecurity,
		context.toolContext.warehouseRowSecurity,
		context.enforceExcludedColumns,
		viewerCacheRevision,
	];
	return { ...context, permissionRevision: createHash('sha256').update(JSON.stringify(permissions)).digest('hex') };
}

async function buildExecutionContext(
	principal: StoryExecutionPrincipal,
	isViewerScoped: boolean,
): Promise<StoryExecutionContext> {
	const { projectId, ownerId: userId, chatId } = principal;
	const toolContext = chatId
		? await buildToolContext({ projectId, userId, chatId, querySource: 'story' })
		: await buildChatlessToolContext({ projectId, userId, querySource: 'story' });
	const enforceExcludedColumns = await resolveExcludedColumnEnforcement(projectId, toolContext.agentSettings);
	return { toolContext, enforceExcludedColumns, isViewerScoped };
}

async function requireChatProjectId(chatId: string): Promise<string> {
	const projectId = await chatQueries.getChatProjectId(chatId);
	if (!projectId) {
		throw new Error('Chat project not found');
	}
	return projectId;
}

export async function requireStoryById(storyId: string) {
	const story = await storyQueries.getStoryById(storyId);
	if (!story) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Story not found.' });
	}
	return story;
}

export async function requireStoryByChatAndSlug(chatId: string, slug: string) {
	const story = await storyQueries.getStoryByChatAndSlug(chatId, slug);
	if (!story) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Story not found.' });
	}
	return story;
}

async function executeAppDatabaseSql(projectId: string, sqlQuery: string): Promise<QueryResult> {
	const { columns, rows } = await queryAppDb(projectId, sqlQuery);
	return { data: rows, columns };
}

export function isCacheExpired(cachedAt: Date, cacheSchedule: string | null): boolean {
	if (!cacheSchedule) {
		return false;
	}

	try {
		const interval = CronExpressionParser.parse(cacheSchedule, { currentDate: new Date() });
		const prevScheduledTime = interval.prev().toDate();
		return cachedAt.getTime() < prevScheduledTime.getTime();
	} catch {
		return false;
	}
}

async function generateDynamicStoryCode(
	target: StoryRefreshTarget,
	title: string,
	originalCode: string,
	queryData: Record<string, { data: unknown[]; columns: string[] }>,
	allowDisplayCopyChanges = false,
): Promise<string | null> {
	const liveStoryModel = await resolveLiveStoryModel(target);
	if (!liveStoryModel) {
		return null;
	}

	const querySummaries = buildQueryDataSummary(queryData);
	const systemPrompt = renderToMarkdown(
		LiveStoryRefreshPrompt({ title, originalCode, querySummaries, allowDisplayCopyChanges }),
	);

	const output = await generateLiveStoryOutput(
		target,
		liveStoryModel,
		systemPrompt,
		'Refresh the story narrative with the latest query results.',
		z.object({ code: z.string().min(1) }),
	);

	const candidate = stripCodeFence(output.code.trim());
	if (!candidate || !preservesStoryStructure(originalCode, candidate, allowDisplayCopyChanges)) {
		return null;
	}

	return candidate;
}

/** The fresh data is worth more than rewritten text: a model that fails to rewrite it must not fail the whole refresh. */
async function keepCurrentTextOnFailure<T>(
	target: StoryRefreshTarget,
	rewriteText: () => Promise<T>,
	currentText: () => Promise<T>,
): Promise<T> {
	const startedAt = Date.now();
	const step = { id: 'narrative', kind: 'narrative' as const };
	try {
		const text = await rewriteText();
		target.onStep?.({ ...step, status: 'completed', durationMs: Date.now() - startedAt });
		return text;
	} catch (error) {
		target.onStep?.({ ...step, status: 'failed', durationMs: Date.now() - startedAt, error: describeError(error) });
		logger.warn(`Live story text refresh failed, keeping the current text: ${describeError(error)}`, {
			source: 'system',
			projectId: target.projectId,
			context: { chatId: target.chatId },
		});
		return currentText();
	}
}

/** Narratives of the last successful refresh, which the cache upsert would otherwise replace. */
async function getCachedNarratives(storyId: string): Promise<StoryNarratives> {
	const cache = await storyQueries.getStoryDataCacheByStoryId(storyId);
	return cache?.analysisResults ?? {};
}

/** Narratives are rewritten from the text in the published source, never from a previous refresh, so they cannot drift. */
async function regenerateCustomStoryNarratives(
	target: StoryRefreshTarget,
	version: { id: string; title: string },
	queryData: StoryQueryData,
): Promise<StoryNarratives> {
	const sources = extractStoryNarratives(await storyFileQueries.listVersionFiles(version.id));
	return rewriteNarratives(target, version.title, sources, queryData);
}

async function rewriteNarratives(
	target: StoryRefreshTarget,
	title: string,
	sources: StoryNarrativeSource[],
	queryData: StoryQueryData,
): Promise<StoryNarratives> {
	if (sources.length === 0) {
		return {};
	}
	const liveStoryModel = await resolveLiveStoryModel(target);
	if (!liveStoryModel) {
		return {};
	}

	const systemPrompt = renderToMarkdown(
		LiveCustomStoryNarrativesPrompt({
			title,
			narratives: sources,
			querySummaries: buildQueryDataSummary(queryData),
		}),
	);
	const output = await generateLiveStoryOutput(
		target,
		liveStoryModel,
		systemPrompt,
		'Rewrite every narrative with the latest query results.',
		z.object({ narratives: z.array(z.object({ id: z.string(), text: z.string() })) }),
	);
	return keepKnownNarratives(sources, output.narratives);
}

function keepKnownNarratives(sources: StoryNarrativeSource[], rewritten: StoryNarrativeSource[]): StoryNarratives {
	const knownIds = new Set(sources.map((source) => source.id));
	const narratives: StoryNarratives = {};
	for (const { id, text } of rewritten) {
		const trimmed = text.trim();
		if (knownIds.has(id) && trimmed) {
			narratives[id] = trimmed;
		}
	}
	return narratives;
}

/** The pinned live story model, otherwise the user's default chat model, so a refresh never lands on a model the chat cannot use. */
function resolveLiveStoryModel(target: StoryRefreshTarget): Promise<BackgroundModel | null> {
	return resolveUserBackgroundModel({
		projectId: target.projectId,
		userId: target.userId,
		defaultCategory: 'live_story',
		applyUserSettings: true,
		usageContext: {
			userId: target.userId,
			projectId: target.projectId,
			chatId: target.chatId ?? undefined,
			category: 'story',
		},
	});
}

async function generateLiveStoryOutput<T>(
	target: StoryRefreshTarget,
	{ provider, model, llmConfigId }: BackgroundModel,
	systemPrompt: string,
	instruction: string,
	schema: z.ZodType<T>,
): Promise<T> {
	const { output, usage } = await generateText({
		...model,
		system: systemPrompt,
		messages: [{ role: 'user', content: instruction }],
		output: Output.object({ schema }),
		maxOutputTokens: MAX_OUTPUT_TOKENS,
		experimental_telemetry: llmTelemetry('nao-live-story', { projectId: target.projectId, tags: [provider] }),
	});

	scheduleSaveLlmInferenceRecord({
		type: 'live_story_refresh',
		projectId: target.projectId,
		userId: target.userId,
		chatId: target.chatId,
		storyId: target.storyId,
		activityId: target.activityId,
		llmProvider: provider,
		llmModelId: model.model.modelId,
		llmConfigId,
		...convertToTokenUsage(usage),
	});

	return output;
}

function buildQueryDataSummary(queryData: Record<string, { data: unknown[]; columns: string[] }>) {
	return Object.entries(queryData).map(([queryId, result]) => {
		const rows = result.data.filter((row): row is Record<string, unknown> => isRecord(row));
		const rowsForModel = rows.length <= MAX_RENDERED_ROWS ? rows : rows.slice(0, MAX_RENDERED_ROWS);

		return {
			queryId,
			columns: result.columns,
			rowCount: rows.length,
			rows: rowsForModel,
			truncated: rowsForModel.length !== rows.length,
			numericSummaries: buildNumericSummaries(rows, result.columns),
		};
	});
}

function buildNumericSummaries(rows: Record<string, unknown>[], columns: string[]) {
	const summaries: Record<string, { min: number; max: number; avg: number; sum: number; count: number }> = {};

	for (const column of columns) {
		const values = rows
			.map((row) => toFiniteNumber(row[column]))
			.filter((value): value is number => value !== null);

		if (!values.length) {
			continue;
		}

		let min = Infinity;
		let max = -Infinity;
		let sum = 0;
		for (const v of values) {
			if (v < min) {
				min = v;
			}
			if (v > max) {
				max = v;
			}
			sum += v;
		}
		summaries[column] = {
			min,
			max,
			avg: sum / values.length,
			sum,
			count: values.length,
		};
	}

	return summaries;
}

function toFiniteNumber(value: unknown): number | null {
	if (typeof value === 'number' && Number.isFinite(value)) {
		return value;
	}

	if (typeof value === 'string') {
		const normalized = value.replaceAll(',', '').trim();
		if (!normalized) {
			return null;
		}

		const parsed = Number(normalized);
		return Number.isFinite(parsed) ? parsed : null;
	}

	return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stripCodeFence(value: string): string {
	return value
		.replace(/^```(?:markdown)?\s*/i, '')
		.replace(/\s*```$/, '')
		.trim();
}

function preservesStoryStructure(
	originalCode: string,
	candidateCode: string,
	allowDisplayCopyChanges = false,
): boolean {
	const normalizeStructureToken = allowDisplayCopyChanges ? stripViewerSensitiveTagCopy : (token: string) => token;
	const originalStructure = extractStructureTokens(originalCode).map(normalizeStructureToken);
	const candidateStructure = extractStructureTokens(candidateCode).map(normalizeStructureToken);
	const originalHeadings = allowDisplayCopyChanges
		? extractHeadingLevels(originalCode)
		: extractHeadingTokens(originalCode);
	const candidateHeadings = allowDisplayCopyChanges
		? extractHeadingLevels(candidateCode)
		: extractHeadingTokens(candidateCode);
	return (
		JSON.stringify(originalStructure) === JSON.stringify(candidateStructure) &&
		JSON.stringify(originalHeadings) === JSON.stringify(candidateHeadings) &&
		(allowDisplayCopyChanges || keepsOwnerProse(originalCode, candidateCode))
	);
}

/**
 * The owner's text was written or approved by a person: a refresh may update its figures, but not add paragraphs,
 * move them, or put figures into a paragraph that had none. Any other rewrite keeps the current text.
 */
function keepsOwnerProse(originalCode: string, candidateCode: string): boolean {
	if (JSON.stringify(extractStoryLayout(originalCode)) !== JSON.stringify(extractStoryLayout(candidateCode))) {
		return false;
	}
	const candidateBlocks = extractProseBlocks(candidateCode);
	return extractProseBlocks(originalCode).every((block, index) => !addsFigures(block, candidateBlocks[index]));
}

function addsFigures(original: ProseBlock, candidate: ProseBlock): boolean {
	return !containsDigit(original.text) && containsDigit(candidate.text);
}

function containsDigit(text: string): boolean {
	return /\d/.test(text);
}

function extractHeadingTokens(code: string): string[] {
	return code
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => /^#{1,6}\s+\S/.test(line));
}

function extractHeadingLevels(code: string): number[] {
	return extractHeadingTokens(code).map((heading) => heading.match(/^#+/)![0].length);
}
