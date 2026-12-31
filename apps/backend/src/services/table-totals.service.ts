import { stripSqlFilterBlocks } from '@nao/shared/sql-template';
import { executeSql, LOCAL_DATABASE_ID } from '@nao/shared/tools';
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import { env } from '../env';
import type { getStoredTableQuery } from '../queries/execute-sql.queries';
import { getProjectById } from '../queries/project.queries';
import { isReadOnlySqlQuery } from '../utils/sql-filter';
import { buildToolContext } from './agent';
import { assertProjectCloudBillingAccess } from './cloud-billing-access.service';
import { resolveExcludedColumnEnforcement } from './excluded-columns.service';
import { getProjectRuntimeEnvVars } from './project-runtime-env';
import { isWarehouseSqlEnabled } from './semantic-layer.service';
import { buildWarehouseSqlOptions, requestWarehouseSql, WarehouseSqlError } from './warehouse-sql.service';

type StoredTableQuery = NonNullable<Awaited<ReturnType<typeof getStoredTableQuery>>>;
const tableTotalsOptionsSchema = z.object({
	summable_columns: z.array(z.string()),
	can_total_all_matching_rows: z.boolean(),
});
const tableTotalsResultSchema = z.object({
	count: z.string().regex(/^(?:0|[1-9]\d*)$/),
	sums: z.array(z.tuple([z.string(), z.string().regex(executeSql.EXACT_DECIMAL_PATTERN).nullable()])),
	approximate_columns: z.array(z.string()).optional(),
});
const NO_TABLE_TOTALS_OPTIONS = { summable_columns: [], can_total_all_matching_rows: false };

export async function getTableTotalsOptions(
	projectId: string,
	query: StoredTableQuery,
): Promise<z.infer<typeof tableTotalsOptionsSchema>> {
	const payload = getTableTotalsPayload(query);
	if (!payload) {
		return NO_TABLE_TOTALS_OPTIONS;
	}
	const project = await getProjectById(projectId);
	if (!project?.path) {
		return NO_TABLE_TOTALS_OPTIONS;
	}
	const envVars = await getProjectRuntimeEnvVars(projectId, project);
	const response = await fetch(`http://localhost:${env.FASTAPI_PORT}/table_totals_options`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', 'X-Nao-Internal-Secret': env.BETTER_AUTH_SECRET },
		body: JSON.stringify({
			...payload,
			nao_project_folder: project.path,
			database_id: query.databaseId,
			env_vars: envVars,
		}),
	});

	if (!response.ok) {
		throw new Error(`Could not identify summable table columns (${response.status}).`);
	}
	const options = tableTotalsOptionsSchema.parse(await response.json());
	return {
		...options,
		can_total_all_matching_rows: !query.isSemanticQuery && options.can_total_all_matching_rows,
	};
}

export async function calculateTableTotals(
	target: { projectId: string; userId: string; chatId: string },
	query: StoredTableQuery,
) {
	const payload = getTableTotalsPayload(query);
	if (!payload || query.isSemanticQuery || !(await isReadOnlySqlQuery(payload.sql))) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'All matching rows is unavailable for this query.' });
	}

	await assertProjectCloudBillingAccess(target.projectId, target.userId);
	const toolContext = await buildToolContext({ ...target, querySource: 'sqlEditor' });
	if (!isWarehouseSqlEnabled(toolContext.semanticLayerMode)) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Raw warehouse SQL is disabled for this table.' });
	}
	const enforceExcludedColumns = await resolveExcludedColumnEnforcement(target.projectId, toolContext.agentSettings);
	const options = buildWarehouseSqlOptions({ toolContext, enforceExcludedColumns }, query.databaseId);

	try {
		const result = await requestWarehouseSql<unknown>('/table_totals', payload, options);
		return tableTotalsResultSchema.parse(result);
	} catch (error) {
		if (error instanceof WarehouseSqlError && (error.status === 400 || error.status === 403)) {
			throw new TRPCError({
				code: error.status === 403 ? 'FORBIDDEN' : 'BAD_REQUEST',
				message: error.message,
			});
		}
		throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Could not calculate totals.', cause: error });
	}
}

function getTableTotalsPayload(query: StoredTableQuery) {
	if (!query.sqlQuery || query.adminMode || query.databaseId === LOCAL_DATABASE_ID || !query.columns.length) {
		return null;
	}
	return {
		sql: stripSqlFilterBlocks(query.sqlQuery),
		columns: query.columns,
		dialect: query.dialect,
	};
}
