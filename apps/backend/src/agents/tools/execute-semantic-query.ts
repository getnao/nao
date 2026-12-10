import type { executeSemanticQuery } from '@nao/shared/tools';
import { executeSemanticQuery as schemas } from '@nao/shared/tools';

import { ExecuteSemanticQueryOutput, renderToModelOutput } from '../../components/tool-outputs';
import { resolveExcludedColumnEnforcement } from '../../services/excluded-columns.service';
import { compileSemanticQuery, executeSemanticWarehouseQuery } from '../../services/semantic-layer.service';
import type { ToolContext } from '../../types/tools';
import { detectQueryRowLimit } from '../../utils/sql-filter';
import { createTool } from '../../utils/tools';
import { executeQuery } from './execute-sql';

const DESCRIPTION = [
	'Query the governed metrics of the semantic layer. nao compiles the metrics, dimensions and filters to SQL with the official definitions and runs it on the database the layer is configured for.',
	'Discover metrics in semantics/metrics/<metric>.md and dimensions in semantics/dimensions.md first.',
	'The result is a normal query result: its query id works with display_chart, stories, page_query_result and the local database.',
	'For story parameters (letting readers switch the metric or grain), write {{ params.<id> }} placeholders in metrics, group_by, order_by or where and give their defaults in "params"; the query runs with the defaults.',
].join(' ');

export default createTool<executeSemanticQuery.Input, executeSemanticQuery.Output>({
	description: DESCRIPTION,
	inputSchema: schemas.InputSchema,
	outputSchema: schemas.OutputSchema,
	execute: (input, context) => runSemanticQuery(input, context),
	toModelOutput: ({ output }) => renderToModelOutput(ExecuteSemanticQueryOutput({ output }), output),
});

/** Compiles and runs the metric query in one FastAPI round-trip under all warehouse guards. */
export async function runSemanticQuery(
	{ name, ...query }: executeSemanticQuery.Input,
	context: ToolContext,
	queryId?: `query_${string}`,
): Promise<executeSemanticQuery.Output> {
	if (context.adminMode) {
		const compiled = await compileSemanticQuery(query, context);
		const output = await executeQuery(
			{ sql_query: compiled.sql, database_id: compiled.database_id, name, query_id: queryId },
			context,
			{ semanticQuery: query },
		);
		return { ...output, compiled_sql: compiled.sql, database_id: compiled.database_id };
	}

	const enforceExcludedColumns = await resolveExcludedColumnEnforcement(context.projectId, context.agentSettings);
	const result = await executeSemanticWarehouseQuery(query, {
		projectFolder: context.projectFolder,
		envVars: context.envVars,
		warehouseAccessToken: context.warehouseAccessToken,
		enforceExcludedColumns,
		tableAccess: context.warehouseTableAccess,
		columnSecurity: context.warehouseColumnSecurity,
		rowSecurity: context.warehouseRowSecurity ?? { enforced: false },
		queryTag: context.sqlQueryTag,
	});
	const id = queryId ?? (`query_${crypto.randomUUID().slice(0, 8)}` as const);
	context.queryResults.set(id, {
		columns: result.columns,
		data: result.data,
		sqlQuery: result.compiled_sql,
		databaseId: result.database_id,
		semanticQuery: query,
	});
	const appliedLimit = detectQueryRowLimit(result.compiled_sql);
	return {
		_version: '1',
		data: result.data,
		row_count: result.row_count,
		columns: result.columns,
		...(result.dialect && { dialect: result.dialect }),
		id,
		...(appliedLimit !== null && { applied_limit: appliedLimit }),
		compiled_sql: result.compiled_sql,
		database_id: result.database_id,
	};
}
