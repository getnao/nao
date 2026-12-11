import { createHash } from 'node:crypto';

import {
	quoteSqlString,
	renderFilterSqlValue,
	renderSqlTemplate,
	type StoryFilterSelection,
	type StoryFilterSelections,
	type StoryFilterSpecById,
	stripSqlFilterBlocks,
} from '@nao/shared/sql-template';
import { resolveSemanticQueryParameters } from '@nao/shared/story-parameter-template';
import { extractQueryIds, getStoryFiltersFromCode, type ParsedFilterBlock } from '@nao/shared/story-segments';
import { LOCAL_DATABASE_ID } from '@nao/shared/tools';
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import type { DBStory } from '../db/abstractSchema';
import dbConfig from '../db/dbConfig';
import type { StoredSqlQuery } from '../queries/execute-sql.queries';
import * as storyQueries from '../queries/story.queries';
import * as filterOptionsCacheQueries from '../queries/story-filter-options-cache.queries';
import { logger } from '../utils/logger';
import { toSafeSqlIdentifier } from '../utils/sql-identifiers';
import {
	createOwnerExecutionContext,
	createStoryExecutionContext,
	executeRawSql,
	executeStoryQueries,
	isCacheExpired,
	lendOwnerRows,
	resolveChatQueryScope,
	resolveRawSqlDatabaseType,
	resolveRestrictedViewerId,
	resolveStoryQueryScope,
	runBy,
	type StoryExecutionContext,
	type StoryQueryScope,
	type StoryViewerOptions,
} from './live-story';
import { compileSemanticQuery, describeSemanticLayerCached, type SemanticQuery } from './semantic-layer.service';
import { canFilterMetrics, dimensionExpression, semanticBindingsFromCode } from './semantic-story-bindings';
import { loadStorySqlQueries } from './story-sql-queries';

const FILTER_OPTIONS_LIMIT = 100;
/** A search pattern can match in SQL what the exact text filter then drops, so the pages read to fill a result are capped. */
const MAX_OPTIONS_SEARCH_PAGES = 10;
const FILTER_OPTIONS_MAX_AGE_MS = 60 * 60 * 1000;
const FILTER_OPTIONS_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const PARENT_FILTER_TYPES = new Set<ParsedFilterBlock['filterType']>(['select', 'multi_select', 'text']);
const DIMENSION_NAME_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;
const STRING_CAST_TYPE_BY_DATABASE_TYPE: Record<string, string> = {
	bigquery: 'STRING',
	databricks: 'STRING',
	mysql: 'CHAR',
	mssql: 'NVARCHAR(MAX)',
	oracle: 'VARCHAR2(4000)',
	fabric: 'VARCHAR(8000)',
};

const pendingRefreshes = new Map<string, Promise<FilterOptionsResult>>();

export const filterOptionsRequestSchema = z.object({
	search: z.string().max(200).optional(),
	parentSelection: z.union([z.string(), z.array(z.string())]).optional(),
});

export type FilterOptionsRequest = z.infer<typeof filterOptionsRequestSchema>;

export interface FilterOptionsResult {
	options: string[];
	/** False when the list was truncated at the limit, so the client must search on the server. */
	isComplete: boolean;
}

interface FilterOptionsExecutionOptions extends StoryViewerOptions {
	billingAccessVerifiedProjectId?: string;
}

interface StoryFilterContext {
	chatId: string | null;
	story: DBStory;
	code: string;
	filters: ParsedFilterBlock[];
	sqlQueries: Record<string, StoredSqlQuery>;
	/** Option queries run with the access of the story owner. */
	createExecutionContext: (viewerUserId?: string, rowSecurityUserId?: string) => Promise<StoryExecutionContext>;
	resolveScope: () => Promise<StoryQueryScope>;
}

type FilterOptionsSource = QueryOptionsSource | WarehouseOptionsSource | SemanticOptionsSource;

interface QueryOptionsSource {
	kind: 'query';
	queryId: string;
	selections: StoryFilterSelections;
}

interface WarehouseOptionsSource {
	kind: 'warehouse';
	table: string;
	column: string;
	databaseId?: string;
	parentCondition: string | null;
}

interface SemanticOptionsSource {
	kind: 'semantic';
	dimension: string;
	/** Explicit `metric` from the filter tag; null picks a story metric that supports the dimension. */
	metric: string | null;
	parentCondition: string | null;
}

export async function getStoryFilterOptions(
	chatId: string,
	storySlug: string,
	filterId: string,
	request: FilterOptionsRequest = {},
	executionOptions: FilterOptionsExecutionOptions = {},
): Promise<FilterOptionsResult> {
	const context = await loadStoryFilterContext(chatId, storySlug);
	return getFilterOptions(context, filterId, request, executionOptions);
}

export async function getStoryFilterOptionsByStoryId(
	storyId: string,
	filterId: string,
	request: FilterOptionsRequest = {},
	executionOptions: FilterOptionsExecutionOptions = {},
): Promise<FilterOptionsResult> {
	const context = await loadStoryFilterContextByStoryId(storyId);
	return getFilterOptions(context, filterId, request, executionOptions);
}

/** Precomputes option lists of filters without a parent so the first visitor after a refresh doesn't wait. */
export async function warmStoryFilterOptionsByStoryId(
	storyId: string,
	executionOptions: FilterOptionsExecutionOptions = {},
): Promise<void> {
	await warmFilterOptions(await loadStoryFilterContextByStoryId(storyId), executionOptions);
}

async function getFilterOptions(
	context: StoryFilterContext,
	filterId: string,
	request: FilterOptionsRequest,
	requestOptions: FilterOptionsExecutionOptions,
): Promise<FilterOptionsResult> {
	const filter = context.filters.find((candidate) => candidate.id === filterId);
	if (!filter) {
		throw new TRPCError({ code: 'NOT_FOUND', message: `Filter "${filterId}" not found in story.` });
	}

	const viewerUserId = context.chatId ? await resolveRestrictedViewerId(context.chatId, requestOptions) : undefined;
	const executionOptions = { ...requestOptions, viewerUserId };
	if (filter.options?.length && !viewerUserId && !filter.optionsQueryId) {
		return { options: [...new Set(filter.options)], isComplete: true };
	}
	if (viewerUserId && !hasRemoteOptions(filter)) {
		return { options: [], isComplete: true };
	}

	const source = buildOptionsSource(filter, context, request.parentSelection);
	const searchText = request.search?.trim().toLocaleLowerCase();
	const searchPattern = normalizeSearchTerm(request.search);
	if (viewerUserId) {
		const executionContext = await context.createExecutionContext(viewerUserId, requestOptions.rowSecurityUserId);
		const result = await queryFilterOptions(
			context,
			filter.id,
			source,
			executionContext,
			executionOptions,
			searchPattern,
			searchText,
		);
		return restrictConfiguredOptions(result, filter.options);
	}
	if (searchText) {
		const executionContext = await context.createExecutionContext();
		return queryFilterOptions(
			{ ...context, resolveScope: async () => lendOwnerRows(await context.resolveScope(), requestOptions) },
			filter.id,
			source,
			executionContext,
			executionOptions,
			searchPattern,
			searchText,
		);
	}

	return getCachedFilterOptions(context, filter.id, source, executionOptions);
}

async function warmFilterOptions(
	context: StoryFilterContext,
	executionOptions: FilterOptionsExecutionOptions,
): Promise<void> {
	const topLevelFilters = context.filters.filter(
		(filter) => !filter.options?.length && hasRemoteOptions(filter) && !filter.dependsOn,
	);

	for (const filter of topLevelFilters) {
		await refreshFilterOptions(context, filter.id, buildOptionsSource(filter, context), executionOptions).catch(
			(error) => logFilterOptionsError(context, filter.id, error),
		);
	}

	const retentionCutoff = new Date(Date.now() - FILTER_OPTIONS_RETENTION_MS);
	await filterOptionsCacheQueries.deleteFilterOptionsCacheOlderThan(context.story.id, retentionCutoff);
}

/** Serves cached options immediately and refreshes stale entries in the background (stale-while-revalidate). */
async function getCachedFilterOptions(
	context: StoryFilterContext,
	filterId: string,
	source: FilterOptionsSource,
	executionOptions: FilterOptionsExecutionOptions,
): Promise<FilterOptionsResult> {
	const cached = await filterOptionsCacheQueries.getFilterOptionsCache(context.story.id, buildCacheKey(source));
	if (!cached) {
		return refreshFilterOptions(context, filterId, source, executionOptions);
	}

	if (isFilterOptionsCacheStale(cached.cachedAt, context.story.cacheSchedule)) {
		refreshFilterOptions(context, filterId, source, executionOptions).catch((error) =>
			logFilterOptionsError(context, filterId, error),
		);
	}
	return { options: cached.options, isComplete: cached.isComplete };
}

/**
 * Deduplicates concurrent refreshes within this pod. Pods share the cache through the app database,
 * so a refresh racing on another pod only costs one extra warehouse query and an idempotent upsert.
 */
function refreshFilterOptions(
	context: StoryFilterContext,
	filterId: string,
	source: FilterOptionsSource,
	executionOptions: FilterOptionsExecutionOptions,
): Promise<FilterOptionsResult> {
	const cacheKey = buildCacheKey(source);
	const pendingKey = `${context.story.id}:${cacheKey}`;
	const pending = pendingRefreshes.get(pendingKey);
	if (pending) {
		return pending;
	}

	const refresh = queryAndCacheFilterOptions(context, filterId, source, cacheKey, executionOptions).finally(() =>
		pendingRefreshes.delete(pendingKey),
	);
	pendingRefreshes.set(pendingKey, refresh);
	return refresh;
}

async function queryAndCacheFilterOptions(
	context: StoryFilterContext,
	filterId: string,
	source: FilterOptionsSource,
	cacheKey: string,
	executionOptions: FilterOptionsExecutionOptions,
): Promise<FilterOptionsResult> {
	const executionContext = await context.createExecutionContext();
	const result = await queryFilterOptions(context, filterId, source, executionContext, executionOptions);
	await filterOptionsCacheQueries.upsertFilterOptionsCache(
		context.story.id,
		cacheKey,
		result.options,
		result.isComplete,
	);
	return result;
}

async function queryFilterOptions(
	context: StoryFilterContext,
	filterId: string,
	source: FilterOptionsSource,
	executionContext: StoryExecutionContext,
	executionOptions: FilterOptionsExecutionOptions,
	searchPattern?: string,
	searchText?: string,
): Promise<FilterOptionsResult> {
	const rawValues = await fetchOptionValues(
		context,
		filterId,
		source,
		executionContext,
		executionOptions,
		searchPattern,
		searchText,
	);
	const values = [
		...new Set(
			rawValues.filter(
				(value): value is string =>
					value !== null &&
					(!searchText || source.kind !== 'query' || value.toLocaleLowerCase().includes(searchText)),
			),
		),
	];

	return {
		options: values.slice(0, FILTER_OPTIONS_LIMIT).sort((a, b) => a.localeCompare(b)),
		isComplete: values.length <= FILTER_OPTIONS_LIMIT,
	};
}

function fetchOptionValues(
	context: StoryFilterContext,
	filterId: string,
	source: FilterOptionsSource,
	executionContext: StoryExecutionContext,
	executionOptions: FilterOptionsExecutionOptions,
	search?: string,
	searchText?: string,
): Promise<Array<string | null>> {
	switch (source.kind) {
		case 'query':
			return fetchQueryOptionValues(context, source, executionContext, executionOptions, search, searchText);
		case 'warehouse':
			return fetchWarehouseOptionValues(source, executionContext, executionOptions, search);
		case 'semantic':
			return fetchDimensionValues(context, filterId, source, executionContext, executionOptions, search);
	}
}

async function fetchQueryOptionValues(
	context: StoryFilterContext,
	source: QueryOptionsSource,
	executionContext: StoryExecutionContext,
	executionOptions: FilterOptionsExecutionOptions,
	search?: string,
	searchText?: string,
): Promise<Array<string | null>> {
	const query = context.sqlQueries[source.queryId];
	if (!query) {
		throw new TRPCError({ code: 'NOT_FOUND', message: `Options query "${source.queryId}" was not found.` });
	}
	if (executionOptions.viewerUserId && query.adminMode) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Admin-mode options queries are not available to viewers.' });
	}
	const renderedSql =
		Object.keys(source.selections).length > 0
			? renderSqlTemplate(query.sqlQuery, source.selections, filterSpecs(context.filters))
			: stripSqlFilterBlocks(query.sqlQuery);
	const databaseType =
		query.dialect ??
		(query.adminMode ? dbConfig.dialect : await resolveRawSqlDatabaseType(executionContext, query.databaseId));
	const ownerScope = await context.resolveScope();
	const scope = executionOptions.viewerUserId ? runBy(ownerScope, executionOptions.viewerUserId) : ownerScope;
	const values: Array<string | null> = [];
	for (let page = 0; page < MAX_OPTIONS_SEARCH_PAGES; page++) {
		const optionsQuery = {
			...query,
			sqlQuery: buildQueryOptionsSql(renderedSql, databaseType, search, page * (FILTER_OPTIONS_LIMIT + 1)),
			semanticQuery: undefined,
		};
		const queryData = await executeStoryQueries(
			scope,
			{ [source.queryId]: optionsQuery },
			{
				executionContext,
				renderSql: stripSqlFilterBlocks,
				semanticBindings: semanticBindingsFromCode(context.code, source.selections),
				billingAccessVerifiedProjectId: executionOptions.billingAccessVerifiedProjectId,
			},
		);
		const result = queryData[source.queryId];
		if (!result || result.accessDenied) {
			return [];
		}
		if (!result.columns.some((column) => column.toLowerCase() === 'value')) {
			throw new TRPCError({
				code: 'BAD_REQUEST',
				message: `Options query "${source.queryId}" must return a column named "value".`,
			});
		}

		const pageValues = result.data.map((row) => readOptionValue(row, 'value'));
		values.push(
			...pageValues.filter(
				(value) => value !== null && (!searchText || value.toLocaleLowerCase().includes(searchText)),
			),
		);
		if (!searchText || values.length > FILTER_OPTIONS_LIMIT || result.data.length <= FILTER_OPTIONS_LIMIT) {
			return values;
		}
	}
	return values;
}

async function fetchWarehouseOptionValues(
	source: WarehouseOptionsSource,
	executionContext: StoryExecutionContext,
	executionOptions: FilterOptionsExecutionOptions,
	search?: string,
): Promise<Array<string | null>> {
	const databaseType = await resolveRawSqlDatabaseType(executionContext, source.databaseId);
	const result = await executeRawSql(buildOptionsSql(source, databaseType, search), {
		executionContext,
		databaseId: source.databaseId,
		billingAccessVerifiedProjectId: executionOptions.billingAccessVerifiedProjectId,
	});
	if (result.accessDenied) {
		return [];
	}
	return result.data.map((row) => readOptionValue(row, 'value'));
}

/** Lists a dimension's values through the semantic layer, grouped by a metric that supports it. */
async function fetchDimensionValues(
	context: StoryFilterContext,
	filterId: string,
	source: SemanticOptionsSource,
	executionContext: StoryExecutionContext,
	executionOptions: FilterOptionsExecutionOptions,
	search?: string,
): Promise<Array<string | null>> {
	const metric =
		source.metric ?? (await pickMetricForDimension(context, filterId, source.dimension, executionContext));
	const compiled = await compileSemanticQuery(
		buildDimensionValuesQuery(source, metric, search),
		executionContext.toolContext,
	);
	const result = await executeRawSql(compiled.sql, {
		executionContext,
		databaseId: compiled.database_id,
		billingAccessVerifiedProjectId: executionOptions.billingAccessVerifiedProjectId,
	});
	if (result.accessDenied) {
		return [];
	}
	return result.data.map((row) => readOptionValue(row, source.dimension));
}

function buildDimensionValuesQuery(source: SemanticOptionsSource, metric: string, search?: string): SemanticQuery {
	const where = [
		...(source.parentCondition ? [source.parentCondition] : []),
		...(search ? [`LOWER(${dimensionExpression(source.dimension)}) LIKE ${quoteSqlString(`%${search}%`)}`] : []),
	];
	return {
		metrics: [metric],
		group_by: [source.dimension],
		order_by: [source.dimension],
		limit: FILTER_OPTIONS_LIMIT + 1,
		...(where.length > 0 && { where }),
	};
}

async function pickMetricForDimension(
	context: StoryFilterContext,
	filterId: string,
	dimension: string,
	executionContext: StoryExecutionContext,
): Promise<string> {
	const metrics = listStorySemanticMetrics(context.sqlQueries);
	if (metrics.length === 0) {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: `Filter "${filterId}" is bound to dimension "${dimension}" but the story has no semantic-layer query to list its values. Set metric="<metric>" on the filter.`,
		});
	}
	const catalog = await describeSemanticLayerCached(executionContext.toolContext).catch(() => null);
	return metrics.find((metric) => canFilterMetrics(catalog, [metric], dimension)) ?? metrics[0];
}

function listStorySemanticMetrics(sqlQueries: Record<string, StoredSqlQuery>): string[] {
	const metrics = Object.values(sqlQueries).flatMap((query) => {
		if (!query.semanticQuery) {
			return [];
		}
		try {
			return resolveSemanticQueryParameters(query.semanticQuery).metrics;
		} catch {
			return [];
		}
	});
	return [...new Set(metrics)];
}

function buildQueryOptionsSql(sqlQuery: string, databaseType: string, search?: string, offset = 0): string {
	const sourceSql = sqlQuery.trim().replace(/;+\s*$/, '');
	const normalizedDatabaseType = databaseType.toLowerCase();
	const castType =
		Object.entries(STRING_CAST_TYPE_BY_DATABASE_TYPE).find(([type]) =>
			normalizedDatabaseType.includes(type),
		)?.[1] ?? 'VARCHAR';
	const conditions = ['value IS NOT NULL'];
	if (search) {
		conditions.push(`LOWER(CAST(value AS ${castType})) LIKE ${quoteSqlString(`%${search}%`)}`);
	}
	const isOracle = normalizedDatabaseType.includes('oracle');
	const subqueryAlias = isOracle ? 'nao_filter_options' : 'AS nao_filter_options';
	const from = `FROM (${sourceSql}) ${subqueryAlias} WHERE ${conditions.join(' AND ')} ORDER BY value`;
	const isTSql = ['mssql', 'fabric', 'tsql'].some((type) => normalizedDatabaseType.includes(type));
	if (isTSql) {
		return offset === 0
			? `SELECT DISTINCT TOP (${FILTER_OPTIONS_LIMIT + 1}) value ${from}`
			: `SELECT DISTINCT value ${from} OFFSET ${offset} ROWS FETCH NEXT ${FILTER_OPTIONS_LIMIT + 1} ROWS ONLY`;
	}
	if (isOracle) {
		const skippedRows = offset > 0 ? ` OFFSET ${offset} ROWS` : '';
		return `SELECT DISTINCT value ${from}${skippedRows} FETCH NEXT ${FILTER_OPTIONS_LIMIT + 1} ROWS ONLY`;
	}
	return `SELECT DISTINCT value ${from} LIMIT ${FILTER_OPTIONS_LIMIT + 1}${offset > 0 ? ` OFFSET ${offset}` : ''}`;
}

function buildOptionsSql(source: WarehouseOptionsSource, databaseType: string | undefined, search?: string): string {
	const conditions = [`${source.column} IS NOT NULL`];
	if (source.parentCondition) {
		conditions.push(source.parentCondition);
	}
	if (search) {
		const castType = STRING_CAST_TYPE_BY_DATABASE_TYPE[databaseType ?? ''] ?? 'VARCHAR';
		conditions.push(`LOWER(CAST(${source.column} AS ${castType})) LIKE ${quoteSqlString(`%${search}%`)}`);
	}

	const limit =
		databaseType === 'oracle'
			? `FETCH FIRST ${FILTER_OPTIONS_LIMIT + 1} ROWS ONLY`
			: `LIMIT ${FILTER_OPTIONS_LIMIT + 1}`;
	return `SELECT DISTINCT ${source.column} AS value FROM ${source.table} WHERE ${conditions.join(' AND ')} ORDER BY ${source.column} ${limit}`;
}

function buildOptionsSource(
	filter: ParsedFilterBlock,
	context: StoryFilterContext,
	parentSelection?: StoryFilterSelection,
): FilterOptionsSource {
	if (filter.optionsQueryId) {
		return {
			kind: 'query',
			queryId: filter.optionsQueryId,
			selections: buildParentSelections(filter, context.filters, parentSelection),
		};
	}
	if (filter.table && filter.column) {
		const databaseId = filter.databaseId ?? findDefaultDatabaseId(context.sqlQueries);
		return {
			kind: 'warehouse',
			table: toSafeSqlIdentifier(filter.table, 'table'),
			column: toSafeSqlIdentifier(filter.column, 'column'),
			databaseId,
			parentCondition: buildParentCondition(filter, context.filters, parentSelection, 'warehouse'),
		};
	}

	if (filter.dimension && DIMENSION_NAME_REGEX.test(filter.dimension)) {
		return {
			kind: 'semantic',
			dimension: filter.dimension,
			metric: filter.metric ?? null,
			parentCondition: buildParentCondition(filter, context.filters, parentSelection, 'semantic'),
		};
	}

	throw new TRPCError({
		code: 'BAD_REQUEST',
		message: `Filter "${filter.id}" has no hardcoded options, table/column or semantic layer dimension.`,
	});
}

function buildParentSelections(
	filter: ParsedFilterBlock,
	filters: ParsedFilterBlock[],
	parentSelection: StoryFilterSelection | undefined,
): StoryFilterSelections {
	const resolved = resolveParentSelection(filter, filters, parentSelection);
	return resolved ? { [resolved.parent.id]: resolved.selection } : {};
}

function buildParentCondition(
	filter: ParsedFilterBlock,
	filters: ParsedFilterBlock[],
	parentSelection: StoryFilterSelection | undefined,
	kind: FilterOptionsSource['kind'],
): string | null {
	const resolved = resolveParentSelection(filter, filters, parentSelection);
	if (!resolved) {
		return null;
	}
	const { parent, selection } = resolved;
	const target = parentTargetExpression(parent, kind);
	if (!target) {
		return null;
	}

	const values = renderFilterSqlValue(parent.filterType, selection, parent.valueType);
	return values === null ? null : `${target} IN (${values})`;
}

function resolveParentSelection(
	filter: ParsedFilterBlock,
	filters: ParsedFilterBlock[],
	parentSelection: StoryFilterSelection | undefined,
): { parent: ParsedFilterBlock; selection: StoryFilterSelection } | null {
	const parent = filters.find((candidate) => candidate.id === filter.dependsOn);
	if (!parent || !PARENT_FILTER_TYPES.has(parent.filterType) || parentSelection === undefined) {
		return null;
	}
	return {
		parent,
		selection: Array.isArray(parentSelection) ? [...parentSelection].sort() : parentSelection,
	};
}

function parentTargetExpression(parent: ParsedFilterBlock, kind: FilterOptionsSource['kind']): string | null {
	if (kind === 'warehouse') {
		return parent.column ? toSafeSqlIdentifier(parent.column, 'column') : null;
	}
	return parent.dimension && DIMENSION_NAME_REGEX.test(parent.dimension)
		? dimensionExpression(parent.dimension)
		: null;
}

function hasRemoteOptions(filter: ParsedFilterBlock): boolean {
	return Boolean(filter.optionsQueryId || (filter.table && filter.column) || filter.dimension);
}

function filterSpecs(filters: ParsedFilterBlock[]): StoryFilterSpecById {
	return Object.fromEntries(
		filters.map((filter) => [filter.id, { type: filter.filterType, valueType: filter.valueType }]),
	);
}

async function loadStoryFilterContext(chatId: string, storySlug: string): Promise<StoryFilterContext> {
	const [story, version] = await Promise.all([
		storyQueries.getStoryByChatAndSlug(chatId, storySlug),
		storyQueries.getLatestVersionByChatAndSlug(chatId, storySlug),
	]);
	if (!story || !version) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Story not found.' });
	}

	return {
		chatId,
		story,
		code: version.code,
		filters: getStoryFiltersFromCode(version.code),
		sqlQueries: await storyQueries.getSqlQueriesFromCode(chatId, version.code),
		createExecutionContext: (viewerUserId, rowSecurityUserId) =>
			createStoryExecutionContext(chatId, viewerUserId, rowSecurityUserId),
		resolveScope: () => resolveChatQueryScope(chatId),
	};
}

async function loadStoryFilterContextByStoryId(storyId: string): Promise<StoryFilterContext> {
	const [story, version] = await Promise.all([
		storyQueries.getStoryById(storyId),
		storyQueries.getLatestVersionByStoryId(storyId),
	]);
	if (!story || !version) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Story not found.' });
	}

	return {
		chatId: story.chatId,
		story,
		code: version.code,
		filters: getStoryFiltersFromCode(version.code),
		sqlQueries: await loadStorySqlQueries(story, extractQueryIds(version.code)),
		createExecutionContext: async () => createOwnerExecutionContext(await resolveStoryQueryScope(story)),
		resolveScope: () => resolveStoryQueryScope(story),
	};
}

function restrictConfiguredOptions(result: FilterOptionsResult, configuredOptions?: string[]): FilterOptionsResult {
	if (!configuredOptions?.length) {
		return result;
	}
	const allowed = new Set(configuredOptions);
	return { ...result, options: result.options.filter((option) => allowed.has(option)) };
}

function isFilterOptionsCacheStale(cachedAt: Date, cacheSchedule: string | null): boolean {
	return Date.now() - cachedAt.getTime() > FILTER_OPTIONS_MAX_AGE_MS || isCacheExpired(cachedAt, cacheSchedule);
}

function buildCacheKey(source: FilterOptionsSource): string {
	return createHash('sha256').update(JSON.stringify(source)).digest('hex');
}

/**
 * Quotes and backslashes become the single-character wildcard because their escaping differs between
 * warehouses (BigQuery rejects doubled quotes). `%` and `_` stay: as wildcards they still match themselves.
 */
function normalizeSearchTerm(search: string | undefined): string {
	return (search ?? '').trim().toLowerCase().replace(/['\\]/g, '_');
}

function findDefaultDatabaseId(sqlQueries: Record<string, StoredSqlQuery>): string | undefined {
	const databaseIds = Object.values(sqlQueries).flatMap((query) => (query.databaseId ? [query.databaseId] : []));
	return databaseIds.find((id) => id !== LOCAL_DATABASE_ID) ?? databaseIds[0];
}

/** Column names are matched case-insensitively because some warehouses upper-case unquoted aliases. */
function readOptionValue(row: unknown, column: string): string | null {
	if (!row || typeof row !== 'object') {
		return null;
	}
	const record = row as Record<string, unknown>;
	const key = Object.keys(record).find((candidate) => candidate.toLowerCase() === column.toLowerCase());
	const value = key === undefined ? undefined : record[key];
	if (value === null || value === undefined) {
		return null;
	}
	const text = String(value);
	return text.trim() === '' ? null : text;
}

function logFilterOptionsError(context: StoryFilterContext, filterId: string, error: unknown) {
	logger.warn(`Failed to refresh story filter options for "${filterId}": ${String(error)}`, {
		source: 'system',
		projectId: context.story.projectId ?? undefined,
		context: { storyId: context.story.id },
	});
}
