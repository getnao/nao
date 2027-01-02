import { chartTypeSupportsBreakdown } from '@nao/shared/chart-series';
import { isBuiltinChartType } from '@nao/shared/chart-types';
import { resolveColumnName } from '@nao/shared/map';
import { extractSqlFilterIds, findUnreferencedStoryFilters, validateSqlFilterTemplate } from '@nao/shared/sql-template';
import {
	collectMapBlocks,
	extractQueryIds,
	getStoryFiltersFromCode,
	mapBlockToInput,
	type ParsedMapBlock,
	type Segment,
	splitCodeIntoSegments,
} from '@nao/shared/story-segments';
import { displayMap, QueryIdSchema } from '@nao/shared/tools';

import * as executeSqlQueries from '../queries/execute-sql.queries';
import * as storyQueries from '../queries/story.queries';
import type { QueryResult } from '../types/tools';
import type { SemanticQuery } from './semantic-layer.service';
import type { CatalogLoader } from './semantic-story-bindings';
import { getSemanticStoryWarnings } from './story-semantic-validation';
import { loadStorySqlQueries, type StoryQueryOrigin } from './story-sql-queries';

export type SqlQueryMap = Record<
	string,
	{ sqlQuery: string; databaseId?: string; semanticQuery?: SemanticQuery; columns?: string[] }
>;

/**
 * Queries run earlier in the current agent turn are not persisted until the turn ends,
 * so callers inside a run pass them as `sameTurnQueries` on top of the DB lookup.
 */
export async function getStoryTemplateWarnings(
	chatId: string,
	code: string,
	sameTurnQueries: SqlQueryMap = {},
	loadCatalog?: CatalogLoader,
): Promise<string[]> {
	return collectStoryTemplateWarnings(code, (queryIds) => resolveSqlQueries(chatId, queryIds, sameTurnQueries), {
		loadCatalog,
		missingQueryReason:
			'was not produced by any execute_sql call in this chat. Run execute_sql first and use the exact id returned in its output (the "id" field)',
	});
}

/**
 * For a saved story, which may have no chat: its SQL is read from its chat, then from the story.
 * Queries whose rows were saved without their SQL, like `ask_nao` results, still count as known.
 */
export async function getSavedStoryTemplateWarnings(
	story: StoryQueryOrigin,
	code: string,
	loadCatalog?: CatalogLoader,
): Promise<string[]> {
	const cache = await storyQueries.getStoryDataCacheByStoryId(story.id);
	return collectStoryTemplateWarnings(code, (queryIds) => loadStorySqlQueries(story, queryIds), {
		loadCatalog,
		knownQueryIds: new Set(Object.keys(cache?.queryData ?? {})),
		missingQueryReason:
			'is not the query_id of any execute_sql or ask_nao result. Use the exact query_id one of them returned',
	});
}

async function collectStoryTemplateWarnings(
	code: string,
	loadSqlQueries: (queryIds: Set<string>) => Promise<SqlQueryMap>,
	options: { missingQueryReason: string; knownQueryIds?: Set<string>; loadCatalog?: CatalogLoader },
): Promise<string[]> {
	const warnings: string[] = [];
	const { wellFormedIds, malformedWarnings } = partitionReferencedQueryIds(code);
	warnings.push(...malformedWarnings);

	const sqlQueries = await loadSqlQueries(wellFormedIds);

	warnings.push(...getMissingQueryWarnings(wellFormedIds, sqlQueries, options));
	warnings.push(...getIncompleteMapWarnings(code));
	warnings.push(...getChartWarnings(splitCodeIntoSegments(code), sqlQueries));

	warnings.push(...getFilterWarnings(code, sqlQueries));
	warnings.push(
		...(await getSemanticStoryWarnings(code, collectSemanticQueries(sqlQueries), {
			loadCatalog: options.loadCatalog,
			sqlFilterIds: collectSqlFilterIds(sqlQueries),
		})),
	);

	return warnings;
}

export function sqlQueriesFromResults(queryResults: ReadonlyMap<string, QueryResult>): SqlQueryMap {
	const sqlQueries: SqlQueryMap = {};
	for (const [queryId, result] of queryResults) {
		if (result.sqlQuery !== undefined) {
			sqlQueries[queryId] = {
				sqlQuery: result.sqlQuery,
				...(result.databaseId && { databaseId: result.databaseId }),
				...(result.columns.length > 0 && { columns: result.columns }),
				...(result.semanticQuery && { semanticQuery: result.semanticQuery }),
			};
		}
	}
	return sqlQueries;
}

/** Same-turn queries are the freshest version of an id, so they win over persisted ones. */
async function resolveSqlQueries(
	chatId: string,
	referencedIds: Set<string>,
	sameTurnQueries: SqlQueryMap,
): Promise<SqlQueryMap> {
	const sameTurn: SqlQueryMap = {};
	const persistedIds = new Set<string>();
	for (const queryId of referencedIds) {
		if (queryId in sameTurnQueries) {
			sameTurn[queryId] = sameTurnQueries[queryId];
		} else {
			persistedIds.add(queryId);
		}
	}
	const persisted =
		persistedIds.size > 0 ? await executeSqlQueries.getLatestSqlQueriesByIds(chatId, persistedIds, true) : {};
	return { ...persisted, ...sameTurn };
}

function partitionReferencedQueryIds(code: string): { wellFormedIds: Set<string>; malformedWarnings: string[] } {
	const wellFormedIds = new Set<string>();
	const malformedWarnings: string[] = [];
	for (const queryId of extractQueryIds(code)) {
		if (QueryIdSchema.safeParse(queryId).success) {
			wellFormedIds.add(queryId);
		} else {
			malformedWarnings.push(
				`Story references query_id "${queryId}", which is not a valid query id. Use the exact id returned in an execute_sql tool output (the "id" field, which looks like "query_..."); a chart/table/map block with an invalid query_id renders empty.`,
			);
		}
	}
	return { wellFormedIds, malformedWarnings };
}

function getMissingQueryWarnings(
	wellFormedIds: Set<string>,
	sqlQueries: SqlQueryMap,
	{ missingQueryReason, knownQueryIds }: { missingQueryReason: string; knownQueryIds?: Set<string> },
): string[] {
	const warnings: string[] = [];
	for (const queryId of wellFormedIds) {
		if (!sqlQueries[queryId] && !knownQueryIds?.has(queryId)) {
			warnings.push(
				`Story references query_id "${queryId}", which ${missingQueryReason}; a chart/table/map block with an unknown query_id renders empty.`,
			);
		}
	}
	return warnings;
}

function getChartWarnings(segments: Segment[], sqlQueries: SqlQueryMap): string[] {
	return segments.flatMap((segment) => {
		if (segment.type === 'grid') {
			return getChartWarnings(segment.children, sqlQueries);
		}
		if (segment.type !== 'chart') {
			return [];
		}
		const { chart } = segment;
		const name = `Chart "${chart.title || chart.queryId}"`;
		const warnings: string[] = [];
		if (isBuiltinChartType(chart.chartType)) {
			const rightSeries = chart.series.some((series) => series.y_axis === 'right');
			const rightAxisSettings =
				chart.yAxisRightLabel !== undefined ||
				chart.yAxisRightMin !== undefined ||
				chart.yAxisRightMax !== undefined;
			if ((rightSeries || rightAxisSettings) && chart.chartType !== 'mixed') {
				warnings.push(`${name} needs chart_type="mixed" to render a right Y-axis.`);
			} else if (rightAxisSettings && !rightSeries) {
				warnings.push(`${name} configures a right Y-axis but has no series with y_axis="right".`);
			}
		}
		const columns = sqlQueries[chart.queryId]?.columns;
		if (columns?.length) {
			const keys = new Set([
				chart.xAxisKey,
				...chart.series.map((series) => series.data_key),
				chartTypeSupportsBreakdown(chart.chartType) ? chart.breakdownKey : undefined,
			]);
			const missing = [...keys].filter((key) => key && !columns.includes(resolveColumnName(columns, key)));
			if (missing.length > 0) {
				warnings.push(
					`${name} references columns absent from the saved query result: ${missing.join(', ')}. Check the query output and correct the chart bindings before claiming the edit worked.`,
				);
			}
		}
		return warnings;
	});
}

/** Checks the maps as they render, with `{{ params.<id> }}` placeholders replaced by their defaults. */
function getIncompleteMapWarnings(code: string): string[] {
	return collectMapBlocks(splitCodeIntoSegments(code)).flatMap((map) => {
		const missingAttributes = displayMap.getMissingMapAttributes(mapBlockToInput(map));
		return missingAttributes.length > 0 ? [incompleteMapWarning(map, missingAttributes)] : [];
	});
}

function incompleteMapWarning(map: ParsedMapBlock, missingAttributes: string[]): string {
	return `<map query_id="${map.queryId}" map_type="${map.mapType}"> is missing ${missingAttributes.join(', ')}. Add the columns display_map requires for this map_type to the tag; until then the map may not render.`;
}

function getFilterWarnings(code: string, sqlQueries: SqlQueryMap): string[] {
	const filters = getStoryFiltersFromCode(code);
	const knownFilterIds = filters.map((filter) => filter.id);
	const filterTypes = Object.fromEntries(filters.map((filter) => [filter.id, filter.filterType]));
	const warnings: string[] = [];

	for (const duplicateId of findDuplicateFilterIds(knownFilterIds)) {
		warnings.push(
			`Story declares multiple <filter> tags with id "${duplicateId}". Filter ids must be unique — rename or remove the duplicates so selections and SQL rendering use the same definition.`,
		);
	}

	for (const [queryId, { sqlQuery }] of Object.entries(sqlQueries)) {
		for (const issue of validateSqlFilterTemplate(sqlQuery, { knownFilterIds, filterTypes })) {
			warnings.push(`[${queryId}] ${issue}`);
		}
	}

	const hasSemanticQueries = Object.values(sqlQueries).some((query) => query.semanticQuery);
	const sqlBoundFilterIds = filters
		.filter((filter) => !(filter.dimension && hasSemanticQueries))
		.map((filter) => filter.id);
	if (sqlBoundFilterIds.length > 0) {
		const sqlList = Object.values(sqlQueries).map((query) => query.sqlQuery);
		for (const filterId of findUnreferencedStoryFilters(sqlBoundFilterIds, sqlList)) {
			warnings.push(
				`Story filter "${filterId}" is declared but not referenced in any chart/table SQL. Add {% filter ${filterId} %} ... {{ filters.${filterId}.sql }} ... {% endfilter %} to the relevant queries, or remove the unused <filter> tag.`,
			);
		}
	}

	return warnings;
}

function collectSqlFilterIds(sqlQueries: SqlQueryMap): Set<string> {
	return new Set(Object.values(sqlQueries).flatMap((query) => extractSqlFilterIds(query.sqlQuery)));
}

function collectSemanticQueries(sqlQueries: SqlQueryMap): Record<string, SemanticQuery> {
	return Object.fromEntries(
		Object.entries(sqlQueries).flatMap(([queryId, query]) =>
			query.semanticQuery ? [[queryId, query.semanticQuery]] : [],
		),
	);
}

function findDuplicateFilterIds(filterIds: string[]): string[] {
	const seen = new Set<string>();
	const duplicates = new Set<string>();
	for (const filterId of filterIds) {
		if (seen.has(filterId)) {
			duplicates.add(filterId);
		}
		seen.add(filterId);
	}
	return [...duplicates];
}
