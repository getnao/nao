import type { WarehouseColumnSecurity, WarehouseRowSecurity } from '@nao/shared';

import { env } from '../env';
import type { ChatlessToolContext, ToolContext } from '../types/tools';
import { assertWarehouseTableAccess, type WarehouseTableAccess } from './context-access';
import { type RunSqlQueryTag, serializeRunSqlQueryTag } from './sql-query-tag.service';

export interface WarehouseSqlOptions {
	projectFolder: string;
	databaseId?: string;
	envVars?: Record<string, string>;
	warehouseAccessToken?: string | null;
	enforceExcludedColumns: boolean;
	tableAccess: WarehouseTableAccess;
	columnSecurity: WarehouseColumnSecurity;
	rowSecurity: WarehouseRowSecurity;
	queryTag?: RunSqlQueryTag | null;
	signal?: AbortSignal;
}

/** Bun's fetch gives up on a response that stays silent for 300s, shorter than a long warehouse query. */
const WITHOUT_IDLE_TIMEOUT = { timeout: false };
/** Frees runs nobody can stop (automations, story refreshes, messaging apps) from a query that never returns. */
const MAX_QUERY_DURATION_MS = 30 * 60_000;

export interface WarehouseSqlResult {
	data: Record<string, unknown>[];
	row_count: number;
	columns: string[];
	dialect?: string;
}

export interface WarehouseSqlValidation {
	valid: true;
	dialect: string;
}

export class WarehouseSqlError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
		this.name = 'WarehouseSqlError';
	}
}

export async function executeWarehouseSql(sql: string, options: WarehouseSqlOptions): Promise<WarehouseSqlResult> {
	return requestWarehouseSql<WarehouseSqlResult>('/execute_sql', { sql }, options);
}

export async function validateWarehouseSql(sql: string, options: WarehouseSqlOptions): Promise<WarehouseSqlValidation> {
	return requestWarehouseSql<WarehouseSqlValidation>('/validate_sql', { sql }, options);
}

export async function validateWarehouseRowPredicate(
	predicate: string,
	constraintColumns: string[],
	databaseType: string,
): Promise<string> {
	const response = await fetch(`http://localhost:${env.FASTAPI_PORT}/validate_row_predicate`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'X-Nao-Internal-Secret': env.BETTER_AUTH_SECRET,
		},
		body: JSON.stringify({
			predicate,
			constraint_columns: constraintColumns,
			database_type: databaseType,
		}),
	});
	if (!response.ok) {
		const errorData = await response.json().catch(() => ({ detail: response.statusText }));
		throw new WarehouseSqlError(
			response.status,
			`Warehouse row predicate denied: ${describeError(errorData.detail)}`,
		);
	}
	const result = (await response.json()) as { normalized_predicate: string };
	return result.normalized_predicate;
}

/** The options of SQL that runs with the access of the run `toolContext` describes. */
export function buildWarehouseSqlOptions(
	{
		toolContext,
		enforceExcludedColumns,
	}: { toolContext: ToolContext | ChatlessToolContext; enforceExcludedColumns: boolean },
	databaseId: string | undefined,
): WarehouseSqlOptions {
	return {
		projectFolder: toolContext.projectFolder,
		databaseId,
		envVars: toolContext.envVars,
		warehouseAccessToken: toolContext.warehouseAccessToken,
		enforceExcludedColumns,
		tableAccess: toolContext.warehouseTableAccess,
		columnSecurity: toolContext.warehouseColumnSecurity,
		rowSecurity: toolContext.warehouseRowSecurity ?? { enforced: false },
		queryTag: toolContext.sqlQueryTag,
	};
}

/** Posts `payload` to a FastAPI route that runs SQL, together with the access that SQL runs under. */
export async function requestWarehouseSql<T>(
	path: '/execute_sql' | '/validate_sql' | '/dbt_charts/render',
	payload: Record<string, unknown>,
	options: WarehouseSqlOptions,
): Promise<T> {
	const deadline = AbortSignal.timeout(MAX_QUERY_DURATION_MS);
	const response = await fetch(`http://localhost:${env.FASTAPI_PORT}${path}`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'X-Nao-Internal-Secret': env.BETTER_AUTH_SECRET,
		},
		body: JSON.stringify({
			...payload,
			nao_project_folder: options.projectFolder,
			enforce_excluded_columns: options.enforceExcludedColumns,
			table_access: serializeTableAccess(assertWarehouseTableAccess(options.tableAccess)),
			column_security: serializeColumnSecurity(options.columnSecurity),
			row_security: serializeRowSecurity(options.rowSecurity),
			...(options.databaseId && { database_id: options.databaseId }),
			...(options.envVars && Object.keys(options.envVars).length > 0 && { env_vars: options.envVars }),
			...(options.warehouseAccessToken && { user_access_token: options.warehouseAccessToken }),
			...(options.queryTag && { query_tag: serializeRunSqlQueryTag(options.queryTag, options.databaseId) }),
		}),
		signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
		...WITHOUT_IDLE_TIMEOUT,
	}).catch((error: unknown) => {
		throw deadline.aborted
			? new Error(`The warehouse query was stopped after running for ${MAX_QUERY_DURATION_MS / 60_000} minutes.`)
			: error;
	});

	if (!response.ok) {
		const errorData = await response.json().catch(() => ({ detail: response.statusText }));
		throw new WarehouseSqlError(
			response.status,
			`Warehouse SQL request denied: ${describeError(errorData.detail)}`,
		);
	}

	return response.json() as Promise<T>;
}

function serializeColumnSecurity(columnSecurity: WarehouseColumnSecurity) {
	if (columnSecurity.enforced === false) {
		return { enforced: false as const };
	}
	return {
		enforced: true as const,
		tables: columnSecurity.tables.map((table) => ({
			database_type: table.databaseType,
			database: table.database,
			schema: table.schema,
			table: table.table,
			restricted_columns: table.restrictedColumns,
			access: table.access,
			...(table.access === 'restricted' ? { denied_columns: table.deniedColumns } : {}),
			...(table.access === 'blocked' ? { reason: table.reason } : {}),
		})),
	};
}

function serializeRowSecurity(rowSecurity: WarehouseRowSecurity) {
	if (rowSecurity.enforced === false) {
		return { enforced: false as const };
	}
	return {
		enforced: true as const,
		tables: rowSecurity.tables.map((table) => ({
			database_type: table.databaseType,
			database: table.database,
			schema: table.schema,
			table: table.table,
			constraint_columns: table.constraintColumns,
			access: table.access,
			...(table.access === 'predicate' ? { predicate: table.predicate } : {}),
			...(table.access === 'blocked' ? { reason: table.reason } : {}),
		})),
	};
}

function serializeTableAccess(access: WarehouseTableAccess) {
	const enforced = (access as { enforced: unknown }).enforced;
	if (enforced === false) {
		return { enforced: false as const };
	}
	if (
		enforced === true &&
		'strict' in access &&
		typeof access.strict === 'boolean' &&
		'tables' in access &&
		Array.isArray(access.tables)
	) {
		if (!access.strict) {
			return { enforced: false as const };
		}
		return {
			enforced: true as const,
			tables: access.tables.map((table) => ({
				database_type: table.databaseType,
				database: table.database,
				schema: table.schema,
				table: table.table,
			})),
		};
	}
	throw new Error('Warehouse table access has an invalid enforced discriminant.');
}

function describeError(detail: unknown): string {
	return typeof detail === 'string' ? detail : JSON.stringify(detail);
}
