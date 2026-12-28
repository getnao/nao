import { LOCAL_DATABASE_ID } from '@nao/shared/tools';

import { db, type DBExecutor } from '../db/db';
import type { StoredSqlQuery } from '../queries/execute-sql.queries';
import * as executeSqlQueries from '../queries/execute-sql.queries';
import * as mcpQueryDataQueries from '../queries/mcp-query-data.queries';
import * as storyQueryQueries from '../queries/story-query.queries';
import { referencedQueryIds } from '../utils/sql-file-paths';

export type StorySqlQueries = Record<string, StoredSqlQuery>;
export type SqlQueryLoader = (queryIds: Set<string>) => Promise<StorySqlQueries>;

export interface StoryQueryOrigin {
	id: string;
	chatId: string | null;
}

/** A story's chat is where its queries get edited, so it wins; the SQL saved with the story fills in the rest. */
export async function loadStorySqlQueries(
	story: StoryQueryOrigin,
	queryIds: Iterable<string>,
): Promise<StorySqlQueries> {
	const ids = new Set(queryIds);
	if (ids.size === 0) {
		return {};
	}

	const fromChat = story.chatId ? await executeSqlQueries.getLatestSqlQueriesByIds(story.chatId, ids) : {};
	const missing = new Set([...ids].filter((id) => !(id in fromChat)));
	if (missing.size === 0) {
		return fromChat;
	}
	return { ...(await storyQueryQueries.listStoryQueries(story.id, missing)), ...fromChat };
}

/** Rows read from the app database are for admins only. A chat story is judged by its whole chat, like its blocks. */
export function readsAppDatabase(story: StoryQueryOrigin): Promise<boolean> {
	return story.chatId
		? chatReadsAppDatabase(story.chatId)
		: storyQueryQueries.hasAppDatabaseStoryQuery({ storyId: story.id });
}

export async function chatReadsAppDatabase(chatId: string): Promise<boolean> {
	const [inChat, inStories] = await Promise.all([
		executeSqlQueries.hasAppDatabaseQueryInChat(chatId),
		storyQueryQueries.hasAppDatabaseStoryQuery({ chatId }),
	]);
	return inChat || inStories;
}

/** Queries the given local queries read from, recursively, which are not part of them. */
export async function loadUpstreamSqlQueries(
	sqlQueries: StorySqlQueries,
	loadSqlQueries: SqlQueryLoader,
): Promise<StorySqlQueries> {
	const upstream: StorySqlQueries = {};
	const requested = new Set(Object.keys(sqlQueries));
	let frontier = sqlQueries;

	while (true) {
		const missing = new Set(
			Object.values(frontier)
				.filter((query) => query.databaseId === LOCAL_DATABASE_ID)
				.flatMap((query) => referencedQueryIds(query.sqlQuery))
				.filter((id) => !requested.has(id)),
		);
		if (missing.size === 0) {
			return upstream;
		}
		missing.forEach((id) => requested.add(id));
		frontier = await loadSqlQueries(missing);
		Object.assign(upstream, frontier);
	}
}

export async function copyStoryQueries(
	source: StoryQueryOrigin,
	targetStoryId: string,
	queryIds: Iterable<string>,
	executor: DBExecutor = db,
): Promise<void> {
	await storyQueryQueries.upsertStoryQueries(targetStoryId, await loadStoryQueriesToCopy(source, queryIds), executor);
}

/** The queries `copyStoryQueries` writes, for callers that write them inside their own transaction. */
export async function loadStoryQueriesToCopy(
	source: StoryQueryOrigin,
	queryIds: Iterable<string>,
): Promise<StorySqlQueries> {
	return loadQueriesToCopy(queryIds, (ids) => loadStorySqlQueries(source, ids));
}

export async function copyChatQueriesToStory(
	storyId: string,
	chatId: string,
	queryIds: Set<string>,
): Promise<Set<string>> {
	const queries = await loadQueriesToCopy(queryIds, async (ids) =>
		withoutAdminQueries(await executeSqlQueries.getLatestSqlQueriesByIds(chatId, ids)),
	);
	await storyQueryQueries.upsertStoryQueries(storyId, queries, db);
	return new Set([...queryIds].filter((queryId) => queryId in queries));
}

/** A query run in admin mode reads the app database, so it never leaves the chat an admin ran it in. */
export function withoutAdminQueries<T extends { adminMode: boolean }>(queries: Record<string, T>): Record<string, T> {
	return Object.fromEntries(Object.entries(queries).filter(([, query]) => !query.adminMode));
}

/** MCP results older than the call log, or whose call is not logged, stay frozen. */
export async function copyMcpQueriesToStory(
	storyId: string,
	queryIds: Iterable<string>,
	owner: { projectId: string; userId: string },
): Promise<void> {
	const queries = await loadQueriesToCopy(queryIds, (ids) => mcpQueryDataQueries.getMcpSqlQueriesByIds(ids, owner));
	await storyQueryQueries.upsertStoryQueries(storyId, queries, db);
}

async function loadQueriesToCopy(queryIds: Iterable<string>, loadSqlQueries: SqlQueryLoader): Promise<StorySqlQueries> {
	const queries = await loadSqlQueries(new Set(queryIds));
	const upstream = await loadUpstreamSqlQueries(queries, loadSqlQueries);
	return withSql({ ...upstream, ...queries });
}

function withSql(queries: StorySqlQueries): StorySqlQueries {
	return Object.fromEntries(
		Object.entries(queries).filter(([, query]) => query.sqlQuery.trim() !== '' || query.semanticQuery),
	);
}
