import { NO_CACHE_SCHEDULE } from '@nao/shared';
import {
	extractStoryMapBoundaryKeys,
	STORY_QUERY_ACCESS_DENIED_MESSAGE,
	type StoryApp,
	type StoryNarratives,
	type StoryQueryResult,
} from '@nao/shared/story-app';
import { hasStoryQueryInputs, type StoryQueryInputs } from '@nao/shared/story-query-inputs';
import type { StoryThemePair } from '@nao/shared/story-theme';

import type { DBStory, DBStoryDataCache, DBStoryVersion } from '../db/abstractSchema';
import { env } from '../env';
import * as activityQueries from '../queries/activity.queries';
import * as executeSqlQueries from '../queries/execute-sql.queries';
import * as storyQueries from '../queries/story.queries';
import * as storyFileQueries from '../queries/story-file.queries';
import * as storyThemeQueries from '../queries/story-theme.queries';
import { isViewableStoryFile } from '../utils/story-file-path';
import { extractStoryNarrativeIds } from '../utils/story-kit-narratives';
import { extractCustomStoryQueryIds } from '../utils/story-query-data';
import { storyHasLocalState, storyUsesState } from '../utils/story-state-usage';
import { CustomStoryQueryNotAllowedError, listCustomStoryQueryIds } from './custom-story-query-access';
import type { RefreshResult, StoryViewerOptions, ViewerStoryRequest } from './live-story';
import {
	blankViewerNarratives,
	createOwnerExecutionContext,
	executeStoryLiveQuery,
	isCacheExpired,
	loadViewerStorySnapshot,
	refreshStoryById,
	refreshStoryData,
	resolveRestrictedViewerId,
	resolveStoryQueryScope,
} from './live-story';
import { compileSemanticQuery, type SemanticQuery } from './semantic-layer.service';
import { executeSavedStoryQueryWithInputs, executeStoryQueryWithInputs } from './story-query-inputs';
import { loadStorySqlQueries, type StoryQueryOrigin } from './story-sql-queries';

export interface CustomStoryVersionView {
	storyId: string;
	title: string;
	archivedAt: Date | null;
	version: { id: string; number: number; createdAt: Date };
	app: StoryApp | null;
	bundleError: string | null;
	styles: { path: string; content: string }[];
	files: CustomStoryFileSummary[];
	queryIds: string[];
	mapBoundaryKeys: string[];
	theme: StoryThemePair | null;
	isLive: boolean;
	cachedAt: Date | null;
	lastRefreshFailure: { errorMessage: string; failedAt: Date } | null;
	/** The live story was never cached or its last refresh failed: its viewer refreshes it in the background. */
	needsRefresh: boolean;
	usesState: boolean;
	hasLocalState: boolean;
}

interface CustomStoryDataOptions extends StoryViewerOptions {
	/** Serve the stored data of a story awaiting its background refresh, instead of refreshing inline. */
	deferRefresh?: boolean;
	rerun?: StoryQueryRerun;
	storyVersionId?: string;
}

/** Filters and parameters a viewer chose: the query re-runs with them, as that viewer, instead of reading stored rows. */
export interface StoryQueryRerun {
	inputs?: StoryQueryInputs;
	viewerId: string;
	rowSecurityUserId?: string;
}

export interface CustomStoryFileSummary {
	path: string;
	size: number;
}

export class CustomStoryNotFoundError extends Error {
	constructor() {
		super('Custom story not found.');
	}
}

export class CustomStoryFileNotFoundError extends Error {
	constructor(path: string) {
		super(`File ${path} is not part of this story version.`);
	}
}

export class CustomStoryQueryNotFoundError extends Error {
	constructor(queryId: string) {
		super(`Query ${queryId} was not found.`);
	}
}

/** The query itself failing is story content its viewer should read; any other failure stays an internal error. */
export class CustomStoryQueryExecutionError extends Error {}

const STANDALONE_INPUTS_UNAVAILABLE =
	'This story keeps the rows of its queries but not their SQL, so it cannot re-run them with filters or parameters.';

const pendingRefreshes = new Map<string, Promise<RefreshResult>>();

export async function getCustomStoryVersion(
	chatId: string,
	storySlug: string,
	versionNumber?: number,
): Promise<CustomStoryVersionView> {
	const story = await getCustomStory(chatId, storySlug);
	const version = await getCustomStoryVersionRow(chatId, storySlug, versionNumber);
	return buildCustomStoryVersionView(story, version);
}

export async function getLatestCustomStoryVersionByStoryId(storyId: string): Promise<CustomStoryVersionView> {
	const story = await getCustomStoryById(storyId);
	const version = await storyQueries.getLatestVersionByStoryId(storyId);
	if (!version) {
		throw new CustomStoryNotFoundError();
	}
	return buildCustomStoryVersionView(story, version);
}

export async function getStandaloneCustomStoryVersion(
	storyId: string,
	versionNumber?: number,
): Promise<CustomStoryVersionView> {
	const story = await getStandaloneCustomStory(storyId);
	return buildCustomStoryVersionView(story, await getStandaloneVersionRow(storyId, versionNumber));
}

export async function getStandaloneCustomStoryFile(
	storyId: string,
	path: string,
	versionNumber?: number,
): Promise<CustomStoryFileSummary & { content: string }> {
	await getStandaloneCustomStory(storyId);
	const version = await getStandaloneVersionRow(storyId, versionNumber);
	return readVersionFile(version.id, path);
}

/** A standalone story serves the rows saved in its data cache; once live, rows refreshed from the SQL saved with it. */
export async function getStandaloneCustomStoryQueryData(
	storyId: string,
	queryId: string,
	versionNumber?: number,
	options: CustomStoryDataOptions = {},
): Promise<StoryQueryResult> {
	const story = await getStandaloneCustomStory(storyId);
	const version = await getStandaloneVersionRow(storyId, versionNumber);
	await assertQueryReferencedByVersion(version.id, queryId);
	if (options.rerun && hasStoryQueryInputs(options.rerun.inputs)) {
		return runSavedStoryQueryWithInputs(story, queryId, options.rerun.inputs, options.rerun);
	}
	if (!story.isLive) {
		return requireCachedQueryData(await storyQueries.getStoryDataCacheByStoryId(storyId), queryId);
	}
	return getLiveCustomStoryQueryData(story, queryId, {
		deferRefresh: options.deferRefresh,
		readFallback: async () => undefined,
		runQuery: () => runSavedStoryQuery(story, queryId),
		refresh: (cache) => refreshStandaloneStoryOnce(story, cache),
	});
}

/**
 * Once live is off, a standalone story keeps showing the rows of its last refresh, so it keeps the narratives
 * written for them too; a chat story goes back to its chat's rows and drops them.
 */
export async function getStandaloneCustomStoryNarratives(
	storyId: string,
	options: CustomStoryDataOptions = {},
): Promise<StoryNarratives> {
	const story = await getStandaloneCustomStory(storyId);
	if (!story.isLive) {
		return (await storyQueries.getStoryDataCacheByStoryId(storyId))?.analysisResults ?? {};
	}
	return getLiveCustomStoryNarratives(story, (cache) => refreshStandaloneStoryOnce(story, cache), options);
}

async function buildCustomStoryVersionView(story: DBStory, version: DBStoryVersion): Promise<CustomStoryVersionView> {
	const [bundle, files, theme, cache, lastRefreshFailure] = await Promise.all([
		storyFileQueries.getVersionBundle(version.id),
		storyFileQueries.listVersionFiles(version.id),
		getActiveThemeForStory(story.id),
		story.isLive ? storyQueries.getStoryDataCacheByStoryId(story.id) : null,
		story.isLive ? activityQueries.getLatestStoryRefreshFailure(story.id) : null,
	]);
	const queryIds = [...extractCustomStoryQueryIds(files)];
	return {
		storyId: story.id,
		title: story.title,
		archivedAt: story.archivedAt,
		version: { id: version.id, number: version.version, createdAt: version.createdAt },
		app: storyFileQueries.storyAppOfBundle(bundle),
		bundleError: bundle?.bundleError ?? (bundle ? null : 'This version was never built. Publish the story again.'),
		styles: files
			.filter((file) => file.path.toLowerCase().endsWith('.css'))
			.map((file) => ({ path: file.path, content: file.content })),
		files: files
			.filter((file) => isViewableStoryFile(file.path))
			.map((file) => ({ path: file.path, size: Buffer.byteLength(file.content, 'utf8') })),
		queryIds,
		mapBoundaryKeys: extractStoryMapBoundaryKeys(files.map((file) => file.content)),
		theme,
		isLive: story.isLive,
		cachedAt: cache?.cachedAt ?? null,
		lastRefreshFailure,
		needsRefresh:
			usesStoryCache(story) &&
			queryIds.length > 0 &&
			!isCacheFresh(story, cache) &&
			(cache === null || lastRefreshFailure !== null),
		usesState: storyUsesState(files),
		hasLocalState: storyHasLocalState(files),
	};
}

/** Viewer-scoped stories read their RLS cache; owner views keep the existing live-cache or chat-result behavior. */
export async function getCustomStoryQueryData(
	chatId: string,
	storySlug: string,
	queryId: string,
	options: CustomStoryDataOptions = {},
): Promise<StoryQueryResult> {
	const story = await getCustomStory(chatId, storySlug);
	if (options.rerun && hasStoryQueryInputs(options.rerun.inputs)) {
		return runStoryQueryWithInputs({ id: story.id, chatId }, queryId, options.rerun.inputs, options.rerun);
	}
	const viewerUserId = await resolveRestrictedViewerId(chatId, options);
	if (viewerUserId) {
		return getViewerCustomStoryQueryData(story, queryId, {
			chatId,
			slug: storySlug,
			storyVersionId: options.storyVersionId,
			viewerUserId,
			rowSecurityUserId: options.rowSecurityUserId,
		});
	}
	if (!story.isLive) {
		return (await getChatQueryData(chatId, queryId)) ?? runStoryQuery(story, queryId, options);
	}
	return getLiveCustomStoryQueryData(story, queryId, {
		deferRefresh: options.deferRefresh,
		readFallback: () => getChatQueryData(chatId, queryId),
		runQuery: () => runStoryQuery(story, queryId, options),
		refresh: () => refreshOnce(`${chatId}:${storySlug}`, () => refreshStoryData(chatId, storySlug)),
	});
}

interface LiveCustomQuerySource {
	deferRefresh?: boolean;
	/** Rows to show when the cache has none while a background refresh is pending. */
	readFallback: () => Promise<StoryQueryResult | undefined>;
	runQuery: () => Promise<StoryQueryResult>;
	refresh: (cache: DBStoryDataCache | null) => Promise<RefreshResult>;
}

async function getLiveCustomStoryQueryData(
	story: DBStory,
	queryId: string,
	source: LiveCustomQuerySource,
): Promise<StoryQueryResult> {
	if (story.cacheSchedule === NO_CACHE_SCHEDULE) {
		return source.runQuery();
	}

	const cache = await storyQueries.getStoryDataCacheByStoryId(story.id);
	if (isCacheFresh(story, cache)) {
		return cache?.queryData?.[queryId] ?? source.runQuery();
	}
	if (source.deferRefresh && (await isAwaitingBackgroundRefresh(story.id, cache))) {
		const stored = cache?.queryData?.[queryId] ?? (await source.readFallback());
		return stored ?? source.runQuery();
	}
	const queryData = await source.refresh(cache).then(
		(result) => result.queryData,
		() => cache?.queryData,
	);
	return queryData?.[queryId] ?? source.runQuery();
}

async function getViewerCustomStoryQueryData(
	story: DBStory,
	queryId: string,
	request: ViewerStoryRequest,
): Promise<StoryQueryResult> {
	const snapshot =
		story.cacheSchedule === NO_CACHE_SCHEDULE
			? null
			: await loadViewerStorySnapshot(request, (cache) => isCacheFresh(story, cache)).catch(() => null);
	const result = snapshot?.queryData[queryId];
	return result ? requireAccessibleStoryQuery(result) : runStoryQuery(story, queryId, request);
}

function requireAccessibleStoryQuery(result: StoryQueryResult & { accessDenied?: true }): StoryQueryResult {
	if (result.accessDenied) {
		throw new CustomStoryQueryExecutionError(STORY_QUERY_ACCESS_DENIED_MESSAGE);
	}
	return result;
}

async function getChatQueryData(chatId: string, queryId: string): Promise<StoryQueryResult | undefined> {
	const stored = await executeSqlQueries.getLatestSqlQueryDataByIds(chatId, new Set([queryId]));
	return stored[queryId];
}

/** A chat story reads its query from its chat, or else from the SQL saved with it, like its live refresh. */
async function runStoryQuery(
	story: DBStory,
	queryId: string,
	{ viewerUserId, rowSecurityUserId }: StoryViewerOptions = {},
): Promise<StoryQueryResult> {
	try {
		return await executeStoryLiveQuery(story, queryId, { viewerUserId, rowSecurityUserId });
	} catch (error) {
		throw toQueryExecutionError(error);
	}
}

/** A query whose SQL the standalone story did not keep serves its saved rows. */
async function runSavedStoryQuery(story: DBStory, queryId: string): Promise<StoryQueryResult> {
	const { [queryId]: query } = await loadStorySqlQueries(story, [queryId]);
	if (!query) {
		return requireCachedQueryData(await storyQueries.getStoryDataCacheByStoryId(story.id), queryId);
	}
	try {
		const { data, columns } = await executeStoryLiveQuery(story, queryId);
		return { data, columns };
	} catch (error) {
		throw toQueryExecutionError(error);
	}
}

async function runSavedStoryQueryWithInputs(
	story: DBStory,
	queryId: string,
	inputs: StoryQueryInputs,
	{ viewerId, rowSecurityUserId }: StoryQueryRerun,
): Promise<StoryQueryResult> {
	let result: Awaited<ReturnType<typeof executeSavedStoryQueryWithInputs>>;
	try {
		result = await executeSavedStoryQueryWithInputs(story, queryId, inputs, { viewerId, rowSecurityUserId });
	} catch (error) {
		throw toQueryExecutionError(error);
	}
	if (!result) {
		throw new CustomStoryQueryExecutionError(STANDALONE_INPUTS_UNAVAILABLE);
	}
	return { data: result.data, columns: result.columns };
}

function requireCachedQueryData(cache: DBStoryDataCache | null, queryId: string): StoryQueryResult {
	const result = cache?.queryData?.[queryId];
	if (!result) {
		throw new CustomStoryQueryNotFoundError(queryId);
	}
	return result;
}

/** Filtered rows are the viewer's own exploration: they are never written to the story's data cache. */
async function runStoryQueryWithInputs(
	story: { id: string; chatId: string },
	queryId: string,
	inputs: StoryQueryInputs,
	{ viewerId, rowSecurityUserId }: StoryQueryRerun,
): Promise<StoryQueryResult> {
	try {
		const { data, columns } = await executeStoryQueryWithInputs(story, queryId, inputs, {
			viewerId,
			rowSecurityUserId,
		});
		return { data, columns };
	} catch (error) {
		throw toQueryExecutionError(error);
	}
}

function toQueryExecutionError(error: unknown): CustomStoryQueryExecutionError {
	return new CustomStoryQueryExecutionError(error instanceof Error ? error.message : String(error));
}

export async function getCustomStoryNarratives(
	chatId: string,
	storySlug: string,
	options: CustomStoryDataOptions = {},
): Promise<StoryNarratives> {
	const story = await getCustomStory(chatId, storySlug);
	const viewerUserId = await resolveRestrictedViewerId(chatId, options);
	if (viewerUserId) {
		return getViewerCustomStoryNarratives(story, {
			chatId,
			slug: storySlug,
			storyVersionId: options.storyVersionId,
			viewerUserId,
			rowSecurityUserId: options.rowSecurityUserId,
		});
	}
	if (!story.isLive) {
		return getFrozenNarratives(story.id);
	}
	return getLiveCustomStoryNarratives(
		story,
		() => refreshOnce(`${chatId}:${storySlug}`, () => refreshStoryData(chatId, storySlug)),
		options,
	);
}

async function getLiveCustomStoryNarratives(
	story: DBStory,
	refresh: (cache: DBStoryDataCache | null) => Promise<RefreshResult>,
	options: CustomStoryDataOptions,
): Promise<StoryNarratives> {
	if (!story.isLiveTextDynamic) {
		return {};
	}

	const cache = await storyQueries.getStoryDataCacheByStoryId(story.id);
	const cachedNarratives = cache?.analysisResults ?? {};
	const isCacheUsable = cache && (story.cacheSchedule === NO_CACHE_SCHEDULE || isCacheFresh(story, cache));
	if (isCacheUsable) {
		return cachedNarratives;
	}
	if (options.deferRefresh && (await isAwaitingBackgroundRefresh(story.id, cache))) {
		return cachedNarratives;
	}
	return refresh(cache).then(
		(result) => result.narratives,
		() => cachedNarratives,
	);
}

/** The owner's narratives may quote rows the viewer cannot read: static ones are blanked, dynamic ones rewritten. */
async function getViewerCustomStoryNarratives(story: DBStory, request: ViewerStoryRequest): Promise<StoryNarratives> {
	const storyVersionId = request.storyVersionId ?? (await storyQueries.getLatestVersionByStoryId(story.id))?.id;
	if (!storyVersionId) {
		throw new CustomStoryNotFoundError();
	}
	if (!story.isLiveTextDynamic) {
		return blankViewerNarratives(storyVersionId);
	}
	const isUsable = (cache: { cachedAt: Date }) =>
		story.cacheSchedule === NO_CACHE_SCHEDULE || isCacheFresh(story, cache);
	const snapshot = await loadViewerStorySnapshot({ ...request, storyVersionId }, isUsable).catch(() => null);
	return snapshot?.narratives ?? blankViewerNarratives(storyVersionId);
}

/** The results already saved for the story (its data cache, else the chat's own), without running any query. */
export async function getStoredCustomStoryQueryDataByStoryId(
	storyId: string,
	queryIds: string[],
): Promise<Record<string, StoryQueryResult>> {
	const story = await getCustomStoryById(storyId);
	const usesCache = !story.chatId || usesStoryCache(story);
	const cached = usesCache ? ((await storyQueries.getStoryDataCacheByStoryId(story.id))?.queryData ?? {}) : {};
	const uncachedIds = new Set(queryIds.filter((queryId) => !cached[queryId]));
	const fromChat =
		story.chatId && uncachedIds.size > 0
			? await executeSqlQueries.getLatestSqlQueryDataByIds(story.chatId, uncachedIds)
			: {};
	return Object.fromEntries(
		queryIds.flatMap((queryId) => {
			const result = cached[queryId] ?? fromChat[queryId];
			return result ? [[queryId, result]] : [];
		}),
	);
}

/** The saved rows of one query the story's latest version uses, without running or refreshing anything. */
export async function getStoredCustomStoryQueryData(storyId: string, queryId: string): Promise<StoryQueryResult> {
	const version = await storyQueries.getLatestVersionByStoryId(storyId);
	if (!version) {
		throw new CustomStoryNotFoundError();
	}
	await assertQueryReferencedByVersion(version.id, queryId);
	const { [queryId]: result } = await getStoredCustomStoryQueryDataByStoryId(storyId, [queryId]);
	if (!result) {
		throw new CustomStoryQueryNotFoundError(queryId);
	}
	return result;
}

/**
 * The narratives already saved for the story, without refreshing it. Publishing leaves a live story's cache untouched,
 * so a narrative removed from the latest version is dropped here rather than served until the next refresh.
 */
export async function getStoredCustomStoryNarrativesByStoryId(storyId: string): Promise<StoryNarratives> {
	const story = await getCustomStoryById(storyId);
	return keepLatestVersionNarratives(story.id, await readStoredNarratives(story));
}

async function readStoredNarratives(story: DBStory): Promise<StoryNarratives> {
	if (story.chatId && !story.isLive) {
		return getFrozenNarratives(story.id);
	}
	if (story.isLive && !story.isLiveTextDynamic) {
		return {};
	}
	return (await storyQueries.getStoryDataCacheByStoryId(story.id))?.analysisResults ?? {};
}

async function keepLatestVersionNarratives(storyId: string, narratives: StoryNarratives): Promise<StoryNarratives> {
	if (Object.keys(narratives).length === 0) {
		return narratives;
	}
	const version = await storyQueries.getLatestVersionByStoryId(storyId);
	if (!version) {
		return {};
	}
	const narrativeIds = new Set(extractStoryNarrativeIds(await storyFileQueries.listVersionFiles(version.id)));
	return Object.fromEntries(Object.entries(narratives).filter(([id]) => narrativeIds.has(id)));
}

async function getFrozenNarratives(storyId: string): Promise<StoryNarratives> {
	const cache = await storyQueries.getStoryDataCacheByStoryId(storyId);
	return cache && cache.querySources === null ? (cache.analysisResults ?? {}) : {};
}

/** A shared custom story only serves the queries its own sources reference, never any other query of the chat. */
export async function getSharedCustomStoryQueryData(
	chatId: string,
	storySlug: string,
	queryId: string,
	versionNumber: number | undefined,
	viewerUserId: string,
	inputs?: StoryQueryInputs,
	rowSecurityUserId?: string,
): Promise<StoryQueryResult> {
	const version = await getCustomStoryVersionRow(chatId, storySlug, versionNumber);
	await assertQueryReferencedByVersion(version.id, queryId);
	return getCustomStoryQueryData(chatId, storySlug, queryId, {
		rerun: { inputs, viewerId: viewerUserId, rowSecurityUserId },
		storyVersionId: version.id,
		viewerUserId,
		rowSecurityUserId,
	});
}

export function getSharedCustomStoryNarratives(
	chatId: string,
	storySlug: string,
	viewer: StoryViewerOptions,
): Promise<StoryNarratives> {
	return getCustomStoryNarratives(chatId, storySlug, viewer);
}

export async function getCustomStoryQuerySql(chatId: string, storySlug: string, queryId: string): Promise<string> {
	const story = await getCustomStory(chatId, storySlug);
	return readStoryQuerySql(story, queryId);
}

/** Like its data, a shared custom story only reveals the SQL of queries its own sources reference. */
export async function getSharedCustomStoryQuerySql(
	chatId: string,
	storySlug: string,
	queryId: string,
	versionNumber?: number,
): Promise<string> {
	const version = await getCustomStoryVersionRow(chatId, storySlug, versionNumber);
	await assertQueryReferencedByVersion(version.id, queryId);
	return getCustomStoryQuerySql(chatId, storySlug, queryId);
}

/** A story without a chat shows the SQL saved with it, only for queries its own sources reference. */
export async function getStandaloneCustomStoryQuerySql(
	storyId: string,
	queryId: string,
	versionNumber?: number,
): Promise<string> {
	const version = await getStandaloneVersionRow(storyId, versionNumber);
	await assertQueryReferencedByVersion(version.id, queryId);
	return readStoryQuerySql({ id: storyId, chatId: null }, queryId);
}

/** The SQL a query of the story runs, from its chat or else saved with it. */
async function readStoryQuerySql(story: StoryQueryOrigin, queryId: string): Promise<string> {
	const { [queryId]: query } = await loadStorySqlQueries(story, [queryId]);
	if (!query) {
		throw new CustomStoryQueryNotFoundError(queryId);
	}
	return query.sqlQuery || (await compileSavedSemanticQuery(story, query.semanticQuery));
}

/** MCP saves a semantic query without its compiled SQL, so the layer compiles it again to show it. */
async function compileSavedSemanticQuery(
	story: StoryQueryOrigin,
	semanticQuery: SemanticQuery | undefined,
): Promise<string> {
	if (!semanticQuery) {
		return '';
	}
	const { toolContext } = await createOwnerExecutionContext(await resolveStoryQueryScope(story));
	const compiled = await compileSemanticQuery(semanticQuery, toolContext).catch(() => null);
	return compiled?.sql ?? '';
}

/** An editor who does not own the chat only reads the queries the story itself references, never the rest of the chat. */
export async function getEditorCustomStoryQueryData(
	chatId: string,
	storySlug: string,
	queryId: string,
	options: CustomStoryDataOptions & { versionNumber?: number } = {},
): Promise<StoryQueryResult> {
	const { versionNumber, ...dataOptions } = options;
	await assertQueryReferencedByStory(chatId, storySlug, queryId, versionNumber);
	return getCustomStoryQueryData(chatId, storySlug, queryId, dataOptions);
}

export async function getEditorCustomStoryQuerySql(
	chatId: string,
	storySlug: string,
	queryId: string,
	versionNumber?: number,
): Promise<string> {
	await assertQueryReferencedByStory(chatId, storySlug, queryId, versionNumber);
	return getCustomStoryQuerySql(chatId, storySlug, queryId);
}

export async function getCustomStoryFile(
	chatId: string,
	storySlug: string,
	path: string,
	versionNumber?: number,
): Promise<CustomStoryFileSummary & { content: string }> {
	await getCustomStory(chatId, storySlug);
	const version = await getCustomStoryVersionRow(chatId, storySlug, versionNumber);
	return readVersionFile(version.id, path);
}

async function readVersionFile(versionId: string, path: string): Promise<CustomStoryFileSummary & { content: string }> {
	const file = isViewableStoryFile(path) ? await storyFileQueries.getVersionFile(versionId, path) : null;
	if (!file) {
		throw new CustomStoryFileNotFoundError(path);
	}
	return { path: file.path, size: Buffer.byteLength(file.content, 'utf8'), content: file.content };
}

async function assertQueryReferencedByVersion(versionId: string, queryId: string): Promise<void> {
	const referencedIds = extractCustomStoryQueryIds(await storyFileQueries.listVersionFiles(versionId));
	if (!referencedIds.has(queryId)) {
		throw new CustomStoryQueryNotAllowedError(queryId);
	}
}

async function assertQueryReferencedByStory(
	chatId: string,
	storySlug: string,
	queryId: string,
	versionNumber?: number,
): Promise<void> {
	await getCustomStory(chatId, storySlug);
	if (versionNumber !== undefined) {
		const version = await getCustomStoryVersionRow(chatId, storySlug, versionNumber);
		await assertQueryReferencedByVersion(version.id, queryId);
		return;
	}
	if (!(await listCustomStoryQueryIds(chatId, storySlug)).has(queryId)) {
		throw new CustomStoryQueryNotAllowedError(queryId);
	}
}

function usesStoryCache(story: DBStory): boolean {
	return story.isLive && story.cacheSchedule !== NO_CACHE_SCHEDULE;
}

function isCacheFresh(story: DBStory, cache: { cachedAt: Date } | null): boolean {
	return cache !== null && !isCacheExpired(cache.cachedAt, story.cacheSchedule);
}

/** Mirrors `needsRefresh`: a stale story waits on its viewer's refresh when it was never cached or its last refresh failed. */
async function isAwaitingBackgroundRefresh(storyId: string, cache: DBStoryDataCache | null): Promise<boolean> {
	return cache === null || (await activityQueries.getLatestStoryRefreshFailure(storyId)) !== null;
}

export async function assertCustomStoryExists(chatId: string, storySlug: string): Promise<void> {
	await getCustomStory(chatId, storySlug);
}

export async function getCustomStoryId(chatId: string, storySlug: string): Promise<string> {
	return (await getCustomStory(chatId, storySlug)).id;
}

async function getCustomStory(chatId: string, storySlug: string): Promise<DBStory> {
	const story = await storyQueries.getStoryByChatAndSlug(chatId, storySlug);
	if (!story || story.format !== 'custom') {
		throw new CustomStoryNotFoundError();
	}
	return story;
}

async function getCustomStoryById(storyId: string): Promise<DBStory> {
	const story = await storyQueries.getStoryById(storyId);
	if (!story || story.format !== 'custom') {
		throw new CustomStoryNotFoundError();
	}
	return story;
}

async function getStandaloneCustomStory(storyId: string): Promise<DBStory> {
	const story = await getCustomStoryById(storyId);
	if (story.chatId) {
		throw new CustomStoryNotFoundError();
	}
	return story;
}

async function getStandaloneVersionRow(storyId: string, versionNumber?: number) {
	const version =
		versionNumber === undefined
			? await storyQueries.getLatestVersionByStoryId(storyId)
			: await storyQueries.getVersionByStoryIdAndNumber(storyId, versionNumber);
	if (!version) {
		throw new CustomStoryNotFoundError();
	}
	return version;
}

async function getCustomStoryVersionRow(chatId: string, storySlug: string, versionNumber?: number) {
	const version =
		versionNumber === undefined
			? await storyQueries.getLatestVersionByChatAndSlug(chatId, storySlug)
			: await storyQueries.getVersionByNumber(chatId, storySlug, versionNumber);
	if (!version) {
		throw new CustomStoryNotFoundError();
	}
	return version;
}

/** Every block and narrative of a story asks at once; they share one refresh instead of each starting its own. */
function refreshOnce(key: string, refresh: () => Promise<RefreshResult>): Promise<RefreshResult> {
	const pending = pendingRefreshes.get(key);
	if (pending) {
		return pending;
	}
	const running = refresh().finally(() => pendingRefreshes.delete(key));
	pendingRefreshes.set(key, running);
	return running;
}

/** A standalone story without any SQL saved has nothing to refresh, so it keeps showing its saved rows and narratives. */
async function refreshStandaloneStoryOnce(story: DBStory, cache: DBStoryDataCache | null): Promise<RefreshResult> {
	const result = await refreshOnce(story.id, () => refreshStoryById(story.id));
	if (result.queriesRefreshed > 0) {
		return result;
	}
	return { ...result, narratives: cache?.analysisResults ?? {} };
}

export async function getActiveThemeForStory(storyId: string): Promise<StoryThemePair | null> {
	if (!env.CUSTOM_STORIES_ENABLED) {
		return null;
	}
	const projectId = await storyQueries.getStoryProjectId(storyId);
	return projectId ? getActiveThemeForProject(projectId) : null;
}

export async function getActiveThemeForProject(projectId: string): Promise<StoryThemePair | null> {
	return env.CUSTOM_STORIES_ENABLED ? storyThemeQueries.getActiveStoryTheme(projectId) : null;
}
