import { executeSemanticQuery } from '@nao/shared/tools';
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import { getLatestExecuteSqlByQueryId, type LatestExecuteSqlRow } from '../queries/execute-sql.queries';
import { getUserRoleInProject } from '../queries/project.queries';
import { getSqlEditorCatalog, runSqlEditorQuery, writeSqlEditorQuery } from '../services/sql-editor.service';
import {
	compileSemanticQueryInChat,
	describeSemanticLayerForQuery,
	previewSemanticQueryInChat,
	updateSemanticQueryInChat,
} from '../services/update-semantic-query';
import { previewSqlQueryInChat, updateSqlQueryInChat } from '../services/update-sql';
import { canRoleUseAdminMode } from '../utils/admin-mode';
import { isOpenProject } from '../utils/open-projects';
import { cloudBillingCanSendProcedure, cloudBillingMiddleware, protectedProcedure } from './trpc';
import { assertUserGroupFeatureForTrpc } from './user-group-feature-access';

const storedQueryInput = z.object({
	queryId: z.string().regex(/^query_.+$/),
});

const sqlEditInput = z.object({
	sql_query: z.string().min(1),
	database_id: z.string().nullish(),
	name: z.string().nullish(),
});

const semanticQueryEditInput = z.object({
	query: z.custom<executeSemanticQuery.SemanticQuery>(
		(value) => executeSemanticQuery.SemanticQuerySchema.safeParse(value).success,
		{ message: 'Invalid semantic query' },
	),
});

/** Owning the chat is not enough: its owner may have left the project or lost the role they ran the query with. */
const storedQueryProcedure = protectedProcedure.input(storedQueryInput).use(async ({ ctx, input, next }) => {
	const existingSqlQuery = await getLatestExecuteSqlByQueryId(input.queryId);
	const userRole = existingSqlQuery && (await getUserRoleInProject(existingSqlQuery.projectId, ctx.user.id));
	if (existingSqlQuery && !userRole) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'You do not have access to this project.' });
	}
	return next({ ctx: { existingSqlQuery, userRole } });
});

const runStoredQueryProcedure = storedQueryProcedure.use(({ ctx: { existingSqlQuery, userRole }, next }) => {
	const canChatAsViewer = existingSqlQuery !== null && isOpenProject(existingSqlQuery.projectId);
	if (userRole === 'viewer' && !canChatAsViewer) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Viewers cannot perform this action' });
	}
	if (existingSqlQuery?.adminMode && !canRoleUseAdminMode(userRole)) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Only project admins can run admin mode queries.' });
	}
	return next();
});

const cloudBillingStoredQueryProcedure = runStoredQueryProcedure.use(
	cloudBillingMiddleware<{
		user: { id: string };
		existingSqlQuery: LatestExecuteSqlRow | null;
	}>(({ existingSqlQuery, user }) =>
		existingSqlQuery?.userId === user.id ? { projectId: existingSqlQuery.projectId } : null,
	),
);

/** The standalone SQL editor: open to the members whose groups grant it, with the access of those groups. */
const sqlEditorProcedure = cloudBillingCanSendProcedure.use(async ({ ctx, next }) => {
	await assertUserGroupFeatureForTrpc(ctx.project.id, ctx.user.id, 'sqlEditor');
	if (!ctx.project.path) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'Project path does not exist.' });
	}
	return next({
		ctx: { member: { projectId: ctx.project.id, projectFolder: ctx.project.path, userId: ctx.user.id } },
	});
});

const MAX_EDITOR_SQL_LENGTH = 100_000;
const sqlEditorTargetInput = z.object({ databaseId: z.string().optional() });

export const sqlRoutes = {
	editorCatalog: sqlEditorProcedure.query(({ ctx }) => getSqlEditorCatalog(ctx.member)),

	runEditorQuery: sqlEditorProcedure
		.input(sqlEditorTargetInput.extend({ sql: z.string().trim().min(1).max(MAX_EDITOR_SQL_LENGTH) }))
		.mutation(({ ctx, input }) => runSqlEditorQuery(ctx.member, input)),

	writeEditorQuery: sqlEditorProcedure
		.input(
			sqlEditorTargetInput.extend({
				prompt: z.string().trim().min(1).max(4000),
				sql: z.string().max(MAX_EDITOR_SQL_LENGTH).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => ({ sql: await writeSqlEditorQuery(ctx.member, input) })),

	previewQuery: cloudBillingStoredQueryProcedure.input(sqlEditInput).mutation(async ({ input, ctx }) => {
		return previewSqlQueryInChat({
			queryId: input.queryId,
			sqlQuery: input.sql_query,
			databaseId: input.database_id ?? undefined,
			userId: ctx.user.id,
			existing: ctx.existingSqlQuery,
		});
	}),

	updateQuery: cloudBillingStoredQueryProcedure.input(sqlEditInput).mutation(async ({ input, ctx }) => {
		return updateSqlQueryInChat({
			queryId: input.queryId,
			sqlQuery: input.sql_query,
			databaseId: input.database_id ?? undefined,
			name: input.name ?? undefined,
			userId: ctx.user.id,
			existing: ctx.existingSqlQuery,
		});
	}),

	previewSemanticQuery: cloudBillingStoredQueryProcedure
		.input(semanticQueryEditInput)
		.mutation(async ({ input, ctx }) => {
			return previewSemanticQueryInChat({
				queryId: input.queryId,
				query: input.query,
				userId: ctx.user.id,
				existing: ctx.existingSqlQuery,
			});
		}),

	updateSemanticQuery: cloudBillingStoredQueryProcedure
		.input(semanticQueryEditInput)
		.mutation(async ({ input, ctx }) => {
			return updateSemanticQueryInChat({
				queryId: input.queryId,
				query: input.query,
				userId: ctx.user.id,
				existing: ctx.existingSqlQuery,
			});
		}),

	compileSemanticQuery: storedQueryProcedure.input(semanticQueryEditInput).query(async ({ input, ctx }) => {
		return compileSemanticQueryInChat({
			queryId: input.queryId,
			query: input.query,
			userId: ctx.user.id,
			existing: ctx.existingSqlQuery,
		});
	}),

	semanticLayerCatalog: storedQueryProcedure.query(async ({ input, ctx }) => {
		return describeSemanticLayerForQuery({
			queryId: input.queryId,
			userId: ctx.user.id,
			existing: ctx.existingSqlQuery,
		});
	}),
};
