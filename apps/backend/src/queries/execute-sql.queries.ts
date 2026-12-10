import { executeSemanticQuery, executeSql } from '@nao/shared/tools';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';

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
	const [row] = await db
		.select({
			toolCallId: s.messagePart.toolCallId,
			toolName: s.messagePart.toolName,
			toolInput: s.messagePart.toolInput,
			toolOutput: s.messagePart.toolOutput,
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

/**
 * Extracts only `columns` and the final row of `data` in SQL so KPI card previews never transfer
 * multi-MB query outputs over the wire.
 */
export async function getLatestSqlQueryLastRowByChats(
	queryIdsByChat: Map<string, Set<string>>,
): Promise<Map<string, Record<string, { data: unknown[]; columns: string[] }>>> {
	const allQueryIds = new Set([...queryIdsByChat.values()].flatMap((ids) => [...ids]));
	if (allQueryIds.size === 0) {
		return new Map();
	}
	const isPg = dbConfig.dialect === Dialect.Postgres;
	const columnsExpr = isPg
		? sql<unknown>`CASE WHEN ${s.messagePart.toolOutputPreview} IS NOT NULL THEN ${s.messagePart.toolOutputPreview}->'columns' ELSE ${s.messagePart.toolOutput}->'columns' END`
		: sql<unknown>`CASE WHEN ${s.messagePart.toolOutputPreview} IS NOT NULL THEN json_extract(${s.messagePart.toolOutputPreview}, '$.columns') ELSE json_extract(${s.messagePart.toolOutput}, '$.columns') END`;
	const lastRowExpr = isPg
		? sql<unknown>`(${s.messagePart.toolOutput}->'data')->-1`
		: sql<unknown>`json_extract(${s.messagePart.toolOutput}, '$.data[#-1]')`;

	const parts = await db
		.select({
			chatId: s.chatMessage.chatId,
			outputId: outputJsonTextField('id'),
			columns: columnsExpr,
			lastRow: lastRowExpr,
		})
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
		if (!part.outputId || !queryIdsByChat.get(part.chatId)?.has(part.outputId)) {
			continue;
		}
		const columns = parseJsonArray<string>(part.columns) ?? [];
		const lastRow = parseJsonValue(part.lastRow);
		const chatData = dataByChat.get(part.chatId) ?? {};
		chatData[part.outputId] = { data: lastRow === undefined || lastRow === null ? [] : [lastRow], columns };
		dataByChat.set(part.chatId, chatData);
	}
	return dataByChat;
}

function outputJsonTextField(field: 'id' | 'dialect' | 'compiled_sql' | 'database_id') {
	if (dbConfig.dialect === Dialect.Postgres) {
		return sql<
			string | null
		>`CASE WHEN ${s.messagePart.toolOutputPreview} IS NOT NULL THEN ${s.messagePart.toolOutputPreview}->>${sql.raw(`'${field}'`)} ELSE ${s.messagePart.toolOutput}->>${sql.raw(`'${field}'`)} END`;
	}
	return sql<
		string | null
	>`CASE WHEN ${s.messagePart.toolOutputPreview} IS NOT NULL THEN json_extract(${s.messagePart.toolOutputPreview}, ${sql.raw(`'$.${field}'`)}) ELSE json_extract(${s.messagePart.toolOutput}, ${sql.raw(`'$.${field}'`)}) END`;
}

function parseJsonValue(value: unknown): unknown {
	if (typeof value !== 'string') {
		return value;
	}
	try {
		return JSON.parse(value);
	} catch {
		return value;
	}
}

function parseJsonArray<T>(value: unknown): T[] | null {
	const parsed = parseJsonValue(value);
	return Array.isArray(parsed) ? (parsed as T[]) : null;
}

async function loadLatestExecuteSqlMetadata(chatIds: string[], queryIds: Set<string>) {
	return db
		.select({
			chatId: s.chatMessage.chatId,
			toolName: s.messagePart.toolName,
			toolInput: s.messagePart.toolInput,
			messageSource: s.chatMessage.source,
			outputId: outputJsonTextField('id'),
			dialect: outputJsonTextField('dialect'),
			compiledSql: outputJsonTextField('compiled_sql'),
			outputDatabaseId: outputJsonTextField('database_id'),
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

export async function getLatestSqlQueriesByIds(
	chatId: string,
	queryIds: Set<string>,
): Promise<Record<string, StoredSqlQuery>> {
	const queriesByChat = await getLatestSqlQueriesByChats(new Map([[chatId, queryIds]]));
	return queriesByChat.get(chatId) ?? {};
}

/** Load SQL templates for the given query ids from several chats at once without fetching row payloads. */
export async function getLatestSqlQueriesByChats(
	queryIdsByChat: Map<string, Set<string>>,
): Promise<Map<string, Record<string, StoredSqlQuery>>> {
	const chatIds = [...queryIdsByChat.keys()];
	const allQueryIds = [...new Set([...queryIdsByChat.values()].flatMap((ids) => [...ids]))];
	if (allQueryIds.length === 0) {
		return new Map();
	}
	const partBatches = await Promise.all(
		chunk(allQueryIds, MAX_QUERY_IDS_PER_LOOKUP).map((queryIds) =>
			loadLatestExecuteSqlMetadata(chatIds, new Set(queryIds)),
		),
	);

	const queriesByChat = new Map<string, Record<string, StoredSqlQuery>>();
	for (const part of partBatches.flat()) {
		if (!part.outputId || !queryIdsByChat.get(part.chatId)?.has(part.outputId) || !part.toolName) {
			continue;
		}
		const { sqlQuery, databaseId, semanticQuery } = readStoredSql(part.toolName, part.toolInput, {
			compiled_sql: part.compiledSql ?? undefined,
			database_id: part.outputDatabaseId ?? undefined,
		});
		if (sqlQuery || semanticQuery) {
			const chatQueries = queriesByChat.get(part.chatId) ?? {};
			chatQueries[part.outputId] = {
				sqlQuery: sqlQuery ?? '',
				...(databaseId && { databaseId }),
				...(part.dialect && { dialect: part.dialect }),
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
	const dataByChat = await getLatestSqlQueryDataByChats(new Map([[chatId, queryIds]]));
	return dataByChat.get(chatId) ?? {};
}
