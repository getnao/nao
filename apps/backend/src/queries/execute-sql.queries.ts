import { executeSemanticQuery, executeSql } from '@nao/shared/tools';
import { and, asc, desc, eq, inArray, isNull, max, sql } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';
import { takeFirstOrThrow } from '../utils/queries';
import { toQueryPartColumns } from '../utils/query-result-preview';
import { chunk } from '../utils/utils';

export const EXECUTE_SQL_TOOL_NAME = 'execute_sql';
export const EXECUTE_SEMANTIC_QUERY_TOOL_NAME = 'execute_semantic_query';

/** Tools whose output is a query result addressable by `query_id` (charts, stories, page_query_result). */
export const QUERY_TOOL_NAMES = [EXECUTE_SQL_TOOL_NAME, EXECUTE_SEMANTIC_QUERY_TOOL_NAME] as const;
export type QueryToolName = (typeof QUERY_TOOL_NAMES)[number];

const MAX_QUERY_IDS_PER_LOOKUP = 500;

export function isQueryToolPart() {
	return inArray(s.messagePart.toolName, [...QUERY_TOOL_NAMES]);
}

type QueryPart = {
	toolInput: executeSql.Input;
	toolOutput: executeSql.Output;
	semanticQuery?: executeSemanticQuery.SemanticQuery;
};

export type StoredSqlQuery = {
	sqlQuery: string;
	databaseId?: string;
	dialect?: string;
	adminMode: boolean;
	/** The metric query to compile again before running, so the semantic layer's current definitions apply. */
	semanticQuery?: executeSemanticQuery.SemanticQuery;
};

/**
 * Reads a stored query part as plain SQL whichever tool produced it: a semantic query
 * resolves to the SQL the layer compiled, on the database the layer chose, and keeps
 * the metric query it was compiled from.
 */
function readQueryPart(toolName: string, toolInput: unknown, toolOutput: unknown): QueryPart {
	if (toolName === EXECUTE_SEMANTIC_QUERY_TOOL_NAME) {
		const { name, ...semanticQuery } = executeSemanticQuery.InputSchema.parse(toolInput);
		const output = executeSemanticQuery.OutputSchema.parse(toolOutput);
		return {
			toolInput: { sql_query: output.compiled_sql, database_id: output.database_id, name },
			toolOutput: output,
			semanticQuery,
		};
	}
	return {
		toolInput: executeSql.InputSchema.parse(toolInput),
		toolOutput: executeSql.OutputSchema.parse(toolOutput),
	};
}

function toQueryToolName(toolName: string): QueryToolName {
	return toolName === EXECUTE_SEMANTIC_QUERY_TOOL_NAME ? EXECUTE_SEMANTIC_QUERY_TOOL_NAME : EXECUTE_SQL_TOOL_NAME;
}

export function messagePartQueryIdEquals(queryId: string) {
	return eq(s.messagePart.queryId, queryId);
}

function messagePartQueryIdIn(queryIds: Set<string>) {
	return inArray(s.messagePart.queryId, [...queryIds]);
}

export type LatestExecuteSqlRow = {
	projectId: string;
	userId: string;
	chatId: string;
	toolCallId: string;
	toolName: QueryToolName;
	toolInput: executeSql.Input;
	toolOutput: executeSql.Output;
	semanticQuery?: executeSemanticQuery.SemanticQuery;
	adminMode: boolean;
};

/** Latest non-superseded query part for a query id (global), read as SQL. */
export async function getLatestExecuteSqlByQueryId(queryId: string): Promise<LatestExecuteSqlRow | null> {
	const [row] = await db
		.select({
			projectId: s.chat.projectId,
			userId: s.chat.userId,
			chatId: s.chat.id,
			toolCallId: s.messagePart.toolCallId,
			toolName: s.messagePart.toolName,
			toolInput: s.messagePart.toolInput,
			toolOutput: s.messagePart.toolOutput,
			messageSource: s.chatMessage.source,
		})
		.from(s.messagePart)
		.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
		.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
		.where(and(isQueryToolPart(), isNull(s.chatMessage.supersededAt), messagePartQueryIdEquals(queryId)))
		.orderBy(desc(s.chatMessage.createdAt), desc(s.messagePart.createdAt), desc(s.messagePart.order))
		.limit(1)
		.execute();

	if (!row?.toolCallId || !row.toolName || !row.toolInput || !row.toolOutput) {
		return null;
	}

	return {
		projectId: row.projectId,
		userId: row.userId,
		chatId: row.chatId,
		toolCallId: row.toolCallId,
		toolName: toQueryToolName(row.toolName),
		...readQueryPart(row.toolName, row.toolInput, row.toolOutput),
		adminMode: row.messageSource === 'admin',
	};
}

export async function getExecuteSqlOwnerByQueryId(
	queryId: string,
): Promise<{ projectId: string; userId: string; chatId: string; toolCallId: string } | null> {
	const [row] = await db
		.select({
			projectId: s.chat.projectId,
			userId: s.chat.userId,
			chatId: s.chat.id,
			toolCallId: s.messagePart.toolCallId,
		})
		.from(s.messagePart)
		.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
		.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
		.where(and(isQueryToolPart(), isNull(s.chatMessage.supersededAt), messagePartQueryIdEquals(queryId)))
		.orderBy(desc(s.chatMessage.createdAt), desc(s.messagePart.createdAt), desc(s.messagePart.order))
		.limit(1)
		.execute();

	return row?.toolCallId ? { ...row, toolCallId: row.toolCallId } : null;
}

/** Latest non-superseded query part for a query id within a chat, read as SQL. */
export async function getExecuteSqlPartByQueryIdInChat(
	chatId: string,
	queryId: string,
): Promise<{
	toolCallId: string;
	toolName: QueryToolName;
	toolInput: executeSql.Input;
	toolOutput: executeSql.Output;
	semanticQuery?: executeSemanticQuery.SemanticQuery;
	adminMode: boolean;
} | null> {
	const [row] = await selectLatestQueryPartInChat(chatId, queryId);
	if (!row?.toolCallId || !row.toolName || !row.toolInput || !row.toolOutput) {
		return null;
	}

	return {
		toolCallId: row.toolCallId,
		toolName: toQueryToolName(row.toolName),
		...readQueryPart(row.toolName, row.toolInput, row.toolOutput),
		adminMode: row.messageSource === 'admin',
	};
}

export async function getStoredTableQuery(chatId: string, queryId: string) {
	const output = sql`coalesce(${s.messagePart.toolOutputPreview}, ${s.messagePart.toolOutput})`;
	const metadata = (
		dbConfig.dialect === Dialect.Postgres ? sql`${output} - 'data'` : sql`json_remove(${output}, '$.data')`
	).mapWith(s.messagePart.toolOutput);
	const [row] = await selectLatestQueryPartInChat(chatId, queryId, metadata);
	const result = row?.toolOutput as
		| Pick<executeSql.Output, 'id' | 'columns' | 'dialect' | 'revision'>
		| null
		| undefined;
	if (!row?.toolCallId || !row.toolName || result?.id !== queryId || !Array.isArray(result.columns)) {
		return null;
	}

	const { sqlQuery, databaseId } = readStoredSql(row.toolName, row.toolInput, result);
	return {
		toolCallId: row.toolCallId,
		revision: result.revision,
		sqlQuery,
		databaseId,
		columns: result.columns,
		dialect: result.dialect,
		isSemanticQuery: row.toolName === EXECUTE_SEMANTIC_QUERY_TOOL_NAME,
		adminMode: row.messageSource === 'admin',
	};
}

function selectLatestQueryPartInChat(
	chatId: string,
	queryId: string,
	toolOutput: typeof s.messagePart.toolOutput | ReturnType<typeof sql> = s.messagePart.toolOutput,
) {
	return db
		.select({
			toolCallId: s.messagePart.toolCallId,
			toolName: s.messagePart.toolName,
			toolInput: s.messagePart.toolInput,
			toolOutput,
			messageSource: s.chatMessage.source,
		})
		.from(s.messagePart)
		.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
		.where(
			and(
				eq(s.chatMessage.chatId, chatId),
				isNull(s.chatMessage.supersededAt),
				isQueryToolPart(),
				messagePartQueryIdEquals(queryId),
			),
		)
		.orderBy(desc(s.chatMessage.createdAt), desc(s.messagePart.createdAt), desc(s.messagePart.order))
		.limit(1)
		.execute();
}

/** The stored output of one query part, as is: it is only read for its rows, so it is not parsed. */
export async function getQueryToolOutputInChat(chatId: string, toolCallId: string): Promise<executeSql.Output | null> {
	const [row] = await db
		.select({ toolOutput: s.messagePart.toolOutput })
		.from(s.messagePart)
		.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
		.where(and(eq(s.chatMessage.chatId, chatId), eq(s.messagePart.toolCallId, toolCallId), isQueryToolPart()))
		.limit(1)
		.execute();

	return (row?.toolOutput as executeSql.Output | null | undefined) ?? null;
}

export async function updateExecuteSqlPart(
	toolCallId: string,
	toolInput: executeSql.Input,
	toolOutput: executeSql.Output,
): Promise<void> {
	await takeFirstOrThrow(
		db
			.update(s.messagePart)
			.set({ toolInput, toolOutput, ...toQueryPartColumns(EXECUTE_SQL_TOOL_NAME, toolOutput) })
			.where(and(eq(s.messagePart.toolCallId, toolCallId), eq(s.messagePart.toolName, EXECUTE_SQL_TOOL_NAME)))
			.returning({ toolCallId: s.messagePart.toolCallId })
			.execute(),
	);
}

export async function updateSemanticQueryPart(
	toolCallId: string,
	toolInput: executeSemanticQuery.Input,
	toolOutput: executeSemanticQuery.Output,
): Promise<void> {
	await takeFirstOrThrow(
		db
			.update(s.messagePart)
			.set({ toolInput, toolOutput, ...toQueryPartColumns(EXECUTE_SEMANTIC_QUERY_TOOL_NAME, toolOutput) })
			.where(
				and(
					eq(s.messagePart.toolCallId, toolCallId),
					eq(s.messagePart.toolName, EXECUTE_SEMANTIC_QUERY_TOOL_NAME),
				),
			)
			.returning({ toolCallId: s.messagePart.toolCallId })
			.execute(),
	);
}

/** Same as `getLatestSqlQueryDataByIds` for several chats at once, in a single query. */
export async function getLatestSqlQueryDataByChats(
	queryIdsByChat: Map<string, Set<string>>,
): Promise<Map<string, Record<string, { data: unknown[]; columns: string[] }>>> {
	const allQueryIds = new Set([...queryIdsByChat.values()].flatMap((ids) => [...ids]));
	if (allQueryIds.size === 0) {
		return new Map();
	}
	const parts = await db
		.select({ chatId: s.chatMessage.chatId, toolOutput: s.messagePart.toolOutput })
		.from(s.messagePart)
		.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
		.where(
			and(
				inArray(s.chatMessage.chatId, [...queryIdsByChat.keys()]),
				isNull(s.chatMessage.supersededAt),
				isQueryToolPart(),
				messagePartQueryIdIn(allQueryIds),
			),
		)
		.orderBy(asc(s.chatMessage.createdAt), asc(s.messagePart.createdAt), asc(s.messagePart.order))
		.execute();

	const dataByChat = new Map<string, Record<string, { data: unknown[]; columns: string[] }>>();
	for (const part of parts) {
		const output = part.toolOutput as { id?: string; data?: unknown[]; columns?: string[] } | null;
		if (!output?.id || !queryIdsByChat.get(part.chatId)?.has(output.id)) {
			continue;
		}
		const chatData = dataByChat.get(part.chatId) ?? {};
		chatData[output.id] = { data: output.data ?? [], columns: output.columns ?? [] };
		dataByChat.set(part.chatId, chatData);
	}
	return dataByChat;
}

/** When each query last ran in each chat; a forked copy counts as run when the chat was forked. */
export async function getLatestSqlQueryRunTimesByChats(
	queryIdsByChat: Map<string, Set<string>>,
): Promise<Map<string, Record<string, number>>> {
	const allQueryIds = new Set([...queryIdsByChat.values()].flatMap((ids) => [...ids]));
	if (allQueryIds.size === 0) {
		return new Map();
	}
	const rows = await db
		.select({ chatId: s.chatMessage.chatId, queryId: s.messagePart.queryId, ranAt: max(s.chatMessage.createdAt) })
		.from(s.messagePart)
		.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
		.where(
			and(
				inArray(s.chatMessage.chatId, [...queryIdsByChat.keys()]),
				isNull(s.chatMessage.supersededAt),
				isQueryToolPart(),
				messagePartQueryIdIn(allQueryIds),
			),
		)
		.groupBy(s.chatMessage.chatId, s.messagePart.queryId)
		.execute();

	const runTimesByChat = new Map<string, Record<string, number>>();
	for (const { chatId, queryId, ranAt } of rows) {
		if (!queryId || !ranAt || !queryIdsByChat.get(chatId)?.has(queryId)) {
			continue;
		}
		runTimesByChat.set(chatId, { ...runTimesByChat.get(chatId), [queryId]: ranAt.getTime() });
	}
	return runTimesByChat;
}

async function loadLatestExecuteSqlParts(chatIds: string[], queryIds: Set<string>) {
	return db
		.select({
			chatId: s.chatMessage.chatId,
			toolName: s.messagePart.toolName,
			toolInput: s.messagePart.toolInput,
			toolOutput: s.messagePart.toolOutput,
			messageSource: s.chatMessage.source,
		})
		.from(s.messagePart)
		.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
		.where(
			and(
				inArray(s.chatMessage.chatId, chatIds),
				isNull(s.chatMessage.supersededAt),
				isQueryToolPart(),
				messagePartQueryIdIn(queryIds),
			),
		)
		.orderBy(asc(s.chatMessage.createdAt), asc(s.messagePart.createdAt), asc(s.messagePart.order))
		.execute();
}

/** Whether an admin ran a query against the app database anywhere in the chat. */
export async function hasAppDatabaseQueryInChat(chatId: string): Promise<boolean> {
	const [part] = await db
		.select({ id: s.messagePart.id })
		.from(s.messagePart)
		.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
		.where(
			and(
				eq(s.chatMessage.chatId, chatId),
				eq(s.chatMessage.source, 'admin'),
				isNull(s.chatMessage.supersededAt),
				isQueryToolPart(),
			),
		)
		.limit(1)
		.execute();
	return part !== undefined;
}

export async function getLatestSqlQueriesByIds(
	chatId: string,
	queryIds: Set<string>,
): Promise<Record<string, StoredSqlQuery>> {
	const queriesByChat = await getLatestSqlQueriesByChats(new Map([[chatId, queryIds]]));
	return queriesByChat.get(chatId) ?? {};
}

/** Load SQL templates for the given query ids from several chats at once. */
export async function getLatestSqlQueriesByChats(
	queryIdsByChat: Map<string, Set<string>>,
): Promise<Map<string, Record<string, StoredSqlQuery>>> {
	const chatIds = [...queryIdsByChat.keys()];
	const allQueryIds = [...new Set([...queryIdsByChat.values()].flatMap((ids) => [...ids]))];
	const partBatches = await Promise.all(
		chunk(allQueryIds, MAX_QUERY_IDS_PER_LOOKUP).map((queryIds) =>
			loadLatestExecuteSqlParts(chatIds, new Set(queryIds)),
		),
	);

	const queriesByChat = new Map<string, Record<string, StoredSqlQuery>>();
	for (const part of partBatches.flat()) {
		const output = part.toolOutput as { id?: string; dialect?: string } | null;
		if (!output?.id || !queryIdsByChat.get(part.chatId)?.has(output.id) || !part.toolName) {
			continue;
		}
		const { sqlQuery, databaseId, semanticQuery } = readStoredSql(part.toolName, part.toolInput, part.toolOutput);
		if (sqlQuery || semanticQuery) {
			const chatQueries = queriesByChat.get(part.chatId) ?? {};
			chatQueries[output.id] = {
				sqlQuery: sqlQuery ?? '',
				...(databaseId && { databaseId }),
				...(output.dialect && { dialect: output.dialect }),
				adminMode: part.messageSource === 'admin',
				...(semanticQuery && { semanticQuery }),
			};
			queriesByChat.set(part.chatId, chatQueries);
		}
	}
	return queriesByChat;
}

/** Loose read of the SQL a stored part ran, tolerant of parts written by older versions. */
function readStoredSql(
	toolName: string,
	toolInput: unknown,
	toolOutput: unknown,
): { sqlQuery?: string; databaseId?: string; semanticQuery?: executeSemanticQuery.SemanticQuery } {
	if (toolName === EXECUTE_SEMANTIC_QUERY_TOOL_NAME) {
		const output = toolOutput as { compiled_sql?: string; database_id?: string } | null;
		const semanticQuery = executeSemanticQuery.SemanticQuerySchema.safeParse(toolInput);
		return {
			sqlQuery: output?.compiled_sql,
			databaseId: output?.database_id,
			...(semanticQuery.success && { semanticQuery: semanticQuery.data }),
		};
	}
	const input = toolInput as { sql_query?: string; database_id?: string } | null;
	return { sqlQuery: input?.sql_query, databaseId: input?.database_id };
}

/**
 * Load cached query result rows for the given query ids from a chat.
 * When duplicates exist, the latest non-superseded part wins.
 */
export async function getLatestSqlQueryDataByIds(
	chatId: string,
	queryIds: Set<string>,
): Promise<Record<string, { data: unknown[]; columns: string[] }>> {
	if (queryIds.size === 0) {
		return {};
	}

	const parts = await loadLatestExecuteSqlParts([chatId], queryIds);
	const data: Record<string, { data: unknown[]; columns: string[] }> = {};
	for (const part of parts) {
		const output = part.toolOutput as { id?: string; data?: unknown[]; columns?: string[] } | null;
		if (output?.id && queryIds.has(output.id)) {
			data[output.id] = {
				data: output.data ?? [],
				columns: output.columns ?? [],
			};
		}
	}
	return data;
}
