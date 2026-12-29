import { stripSqlFilterBlocks } from '@nao/shared/sql-template';
import type { executeSql } from '@nao/shared/tools';
import { TRPCError } from '@trpc/server';

import { canUseAdminAgent } from '../agents/profiles/admin-access';
import { executeQuery } from '../agents/tools/execute-sql';
import {
	EXECUTE_SEMANTIC_QUERY_TOOL_NAME,
	type LatestExecuteSqlRow,
	updateExecuteSqlPart,
} from '../queries/execute-sql.queries';
import * as projectQueries from '../queries/project.queries';
import { buildToolContext } from './agent';

type SqlEditOptions = {
	queryId: string;
	sqlQuery: string;
	databaseId?: string;
	name?: string;
	userId: string;
	existing: LatestExecuteSqlRow | null;
};

export async function updateSqlQueryInChat(
	opts: SqlEditOptions,
): Promise<{ input: executeSql.Input; output: executeSql.Output; toolCallId: string; chatId: string }> {
	const { existing, context, input } = await prepareSqlEditContext(opts);
	const output = await executeQuery({ ...input, query_id: opts.queryId as `query_${string}` }, context);
	await updateExecuteSqlPart(existing.toolCallId, input, output);

	return { input, output, toolCallId: existing.toolCallId, chatId: existing.chatId };
}

export async function previewSqlQueryInChat(opts: SqlEditOptions): Promise<executeSql.Output> {
	const { context, input } = await prepareSqlEditContext(opts);
	return executeQuery(input, context);
}

async function prepareSqlEditContext(opts: SqlEditOptions) {
	assertSqlQueryEditable(opts.sqlQuery);

	const existing = opts.existing;
	if (!existing) {
		throw new TRPCError({ code: 'NOT_FOUND', message: `Query ${opts.queryId} not found.` });
	}
	if (existing.userId !== opts.userId) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'You are not authorized to edit this query.' });
	}
	await assertCanEditAdminModeQuery(existing, opts.userId);
	if (existing.toolName === EXECUTE_SEMANTIC_QUERY_TOOL_NAME) {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: 'Semantic queries cannot be edited as SQL. Ask the agent to adjust the metrics or dimensions.',
		});
	}

	const context = await buildToolContext({
		projectId: existing.projectId,
		userId: opts.userId,
		chatId: existing.chatId,
		querySource: 'sqlEditor',
		adminMode: existing.adminMode,
	});

	const input: executeSql.Input = {
		sql_query: opts.sqlQuery,
		database_id: opts.databaseId ?? existing.toolInput.database_id ?? undefined,
		name: opts.name ?? existing.toolInput.name ?? undefined,
	};

	return { existing, context, input };
}

export async function assertCanEditAdminModeQuery(
	query: Pick<LatestExecuteSqlRow, 'adminMode' | 'projectId'>,
	userId: string,
): Promise<void> {
	if (!query.adminMode) {
		return;
	}
	const role = await projectQueries.getUserRoleInProject(query.projectId, userId);
	if (!canUseAdminAgent(role)) {
		throw new TRPCError({
			code: 'FORBIDDEN',
			message: 'Only admins and context admins can edit admin-mode queries.',
		});
	}
}

export function assertSqlQueryEditable(sqlQuery: string): void {
	if (!sqlQuery.trim()) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'SQL query cannot be empty.' });
	}
	if (stripSqlFilterBlocks(sqlQuery).trim() === '') {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: 'SQL query cannot be empty after removing filter blocks.',
		});
	}
}
