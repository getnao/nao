import { and, eq, inArray, sql } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db, type DBExecutor, type DBTransaction } from '../db/db';
import type { StoredSqlQuery } from './execute-sql.queries';

export async function listStoryQueries(
	storyId: string,
	queryIds?: Iterable<string>,
	executor: DBExecutor = db,
): Promise<Record<string, StoredSqlQuery>> {
	const ids = queryIds ? [...queryIds] : undefined;
	if (ids?.length === 0) {
		return {};
	}

	const rows = await executor
		.select()
		.from(s.storyQuery)
		.where(and(eq(s.storyQuery.storyId, storyId), ids ? inArray(s.storyQuery.queryId, ids) : undefined))
		.execute();

	return Object.fromEntries(rows.map((row) => [row.queryId, toStoredSqlQuery(row)]));
}

/** Whether SQL saved with the story, or with any story of the chat, reads the app database. */
export async function hasAppDatabaseStoryQuery(origin: { storyId: string } | { chatId: string }): Promise<boolean> {
	const [query] = await db
		.select({ storyId: s.storyQuery.storyId })
		.from(s.storyQuery)
		.innerJoin(s.story, eq(s.storyQuery.storyId, s.story.id))
		.where(
			and(
				eq(s.storyQuery.adminMode, true),
				'chatId' in origin ? eq(s.story.chatId, origin.chatId) : eq(s.story.id, origin.storyId),
			),
		)
		.limit(1)
		.execute();
	return query !== undefined;
}

export async function upsertStoryQueries(
	storyId: string,
	queries: Record<string, StoredSqlQuery>,
	executor: DBExecutor = db,
): Promise<void> {
	if (Object.keys(queries).length === 0) {
		return;
	}
	await upsertQueries(storyId, queries, executor).execute();
}

export function upsertStoryQueriesSqlite(
	storyId: string,
	queries: Record<string, StoredSqlQuery>,
	transaction: DBTransaction,
): void {
	if (Object.keys(queries).length === 0) {
		return;
	}
	upsertQueries(storyId, queries, transaction).run();
}

function upsertQueries(storyId: string, queries: Record<string, StoredSqlQuery>, executor: DBExecutor) {
	const rows = Object.entries(queries).map(([queryId, query]) => ({
		storyId,
		queryId,
		sqlQuery: query.sqlQuery,
		databaseId: query.databaseId ?? null,
		dialect: query.dialect ?? null,
		adminMode: query.adminMode,
		semanticQuery: query.semanticQuery ?? null,
	}));
	return executor
		.insert(s.storyQuery)
		.values(rows)
		.onConflictDoUpdate({
			target: [s.storyQuery.storyId, s.storyQuery.queryId],
			set: {
				sqlQuery: sql`excluded.sql_query`,
				databaseId: sql`excluded.database_id`,
				dialect: sql`excluded.dialect`,
				adminMode: sql`excluded.admin_mode`,
				semanticQuery: sql`excluded.semantic_query`,
				updatedAt: new Date(),
			},
		});
}

function toStoredSqlQuery(row: typeof s.storyQuery.$inferSelect): StoredSqlQuery {
	return {
		sqlQuery: row.sqlQuery,
		adminMode: row.adminMode,
		...(row.databaseId ? { databaseId: row.databaseId } : {}),
		...(row.dialect ? { dialect: row.dialect } : {}),
		...(row.semanticQuery ? { semanticQuery: row.semanticQuery } : {}),
	};
}
