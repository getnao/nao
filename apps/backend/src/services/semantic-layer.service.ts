import { resolveSemanticQueryParameters } from '@nao/shared/story-parameter-template';
import type { executeSemanticQuery } from '@nao/shared/tools';
import { DEFAULT_SEMANTIC_LAYER_MODE, type SemanticLayerMode } from '@nao/shared/types';

import { env } from '../env';
import type { AgentSettings } from '../types/agent-settings';
import type { ToolContext } from '../types/tools';
import { extractConfiguredSemanticLayer } from '../utils/nao-config';
import { serializeRunSqlQueryTag } from './sql-query-tag.service';
import {
	requestWarehouseSql,
	WarehouseSqlError,
	type WarehouseSqlOptions,
	type WarehouseSqlResult,
} from './warehouse-sql.service';

/** A metric query in semantic terms, mirroring the `/semantic_layer/compile` request body. */
export type SemanticQuery = executeSemanticQuery.SemanticQuery;

/** The semantic layer rejected the query (for example an unknown metric or dimension); its message is safe to show to the caller. */
export class SemanticQueryCompileError extends Error {}

export type CompiledSemanticQuery = {
	sql: string;
	database_id: string;
	dialect: string;
};

export type ExecutedSemanticQuery = WarehouseSqlResult & {
	compiled_sql: string;
	database_id: string;
};

type SemanticLayerContext = Pick<ToolContext, 'projectFolder' | 'envVars'>;

const CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;
const catalogCache = new Map<string, { expiresAt: number; catalog: Promise<executeSemanticQuery.Catalog> }>();

/**
 * The semantic layer routing mode in effect for a run, or null when the project
 * declares no `semantic_layer` in nao_config.yaml. The repo decides whether a layer
 * exists; the admin settings decide how the agent uses it.
 */
export function resolveSemanticLayerMode(
	projectFolder: string,
	agentSettings: AgentSettings | null,
	groupOverride: SemanticLayerMode | null = null,
): SemanticLayerMode | null {
	if (!extractConfiguredSemanticLayer(projectFolder)) {
		return null;
	}
	return groupOverride ?? agentSettings?.semanticLayer?.mode ?? DEFAULT_SEMANTIC_LAYER_MODE;
}

/** `execute_semantic_query` is only exposed when the layer exists and the admin lets the agent query it. */
export function isSemanticQueryToolEnabled(mode: SemanticLayerMode | null | undefined): boolean {
	return mode === 'prioritized' || mode === 'exclusive';
}

/**
 * In semantics-only mode the warehouse is only reachable through the layer: `execute_sql` stays
 * available but is restricted to nao's local DuckDB (files and earlier results).
 */
export function isWarehouseSqlEnabled(mode: SemanticLayerMode | null | undefined): boolean {
	return mode !== 'exclusive';
}

/**
 * Compiles metrics and dimensions to SQL with the project's semantic layer; execution stays with execute_sql.
 * `{{ params.<id> }}` placeholders are resolved from `parameterValues`, falling back to the query's own defaults.
 */
export async function compileSemanticQuery(
	query: SemanticQuery,
	context: SemanticLayerContext,
	parameterValues: Record<string, string> = {},
): Promise<CompiledSemanticQuery> {
	const response = await postToSemanticLayer('compile', resolveParameters(query, parameterValues), context);
	if (!response.ok) {
		const message = `Error compiling semantic query: ${await readErrorDetail(response)}`;
		throw response.status === 422 ? new SemanticQueryCompileError(message) : new Error(message);
	}
	return (await response.json()) as CompiledSemanticQuery;
}

export async function executeSemanticWarehouseQuery(
	query: SemanticQuery,
	options: WarehouseSqlOptions,
	parameterValues: Record<string, string> = {},
): Promise<ExecutedSemanticQuery> {
	const resolved = resolveParameters(query, parameterValues);
	const semanticDatabaseId = extractConfiguredSemanticLayer(options.projectFolder)?.database ?? undefined;
	try {
		return await requestWarehouseSql<ExecutedSemanticQuery>(
			'/semantic_layer/execute',
			{
				metrics: resolved.metrics,
				group_by: resolved.group_by ?? [],
				where: resolved.where ?? [],
				order_by: resolved.order_by ?? [],
				...(resolved.limit !== undefined && { limit: resolved.limit }),
				...(resolved.start_time !== undefined && { start_time: resolved.start_time }),
				...(resolved.end_time !== undefined && { end_time: resolved.end_time }),
				...(options.queryTag && { query_tag: serializeRunSqlQueryTag(options.queryTag, semanticDatabaseId) }),
			},
			{ ...options, queryTag: null },
		);
	} catch (error) {
		if (error instanceof WarehouseSqlError && error.status === 422) {
			throw new SemanticQueryCompileError(
				error.message.replace(/^Warehouse SQL request denied:\s*/, 'Error compiling semantic query: '),
			);
		}
		throw error;
	}
}

/** Lists the metrics and dimensions the project's semantic layer exposes. */
export async function describeSemanticLayer(context: SemanticLayerContext): Promise<executeSemanticQuery.Catalog> {
	const response = await postToSemanticLayer('catalog', {}, context);
	if (!response.ok) {
		throw new Error(`Error describing the semantic layer: ${await readErrorDetail(response)}`);
	}
	return (await response.json()) as executeSemanticQuery.Catalog;
}

function resolveParameters(query: SemanticQuery, parameterValues: Record<string, string>) {
	try {
		return resolveSemanticQueryParameters(query, parameterValues);
	} catch (error) {
		throw new SemanticQueryCompileError(error instanceof Error ? error.message : String(error));
	}
}

/**
 * `describeSemanticLayer` cached per project for a few minutes: story filters consult the catalog on every
 * filtered request, and it only changes when the project's semantic models do.
 */
export function describeSemanticLayerCached(context: SemanticLayerContext): Promise<executeSemanticQuery.Catalog> {
	const cached = catalogCache.get(context.projectFolder);
	if (cached && cached.expiresAt > Date.now()) {
		return cached.catalog;
	}
	const catalog = describeSemanticLayer(context);
	catalogCache.set(context.projectFolder, { expiresAt: Date.now() + CATALOG_CACHE_TTL_MS, catalog });
	catalog.catch(() => catalogCache.delete(context.projectFolder));
	return catalog;
}

function postToSemanticLayer(
	endpoint: 'compile' | 'catalog',
	body: object,
	context: SemanticLayerContext,
): Promise<Response> {
	return fetch(`http://localhost:${env.FASTAPI_PORT}/semantic_layer/${endpoint}`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'X-Nao-Internal-Secret': env.BETTER_AUTH_SECRET,
		},
		body: JSON.stringify({
			...body,
			nao_project_folder: context.projectFolder,
			...(Object.keys(context.envVars).length > 0 && { env_vars: context.envVars }),
		}),
	});
}

async function readErrorDetail(response: Response): Promise<string> {
	const errorData = await response.json().catch(() => ({ detail: response.statusText }));
	return typeof errorData.detail === 'string' ? errorData.detail : JSON.stringify(errorData.detail);
}
