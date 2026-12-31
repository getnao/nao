import type { StoryQueryResult } from '@nao/shared/story-app';
import { type SortDirection, sortTableRows } from '@nao/shared/story-table-utils';
import { pageRender } from '@nao/shared/tools';

import { getLatestSqlQueryDataByIds, getQueryToolOutputInChat } from '../queries/execute-sql.queries';
import type { QueryResult } from '../types/tools';
import { agentService } from './agent';

export interface QueryRowsRequest extends Pick<QueryResult, 'revision'> {
	chatId: string;
	toolCallId: string;
	queryId: string;
	offset: number;
	/** All rows from `offset` when omitted. */
	limit?: number;
	sort?: { column: string; direction: SortDirection };
}

export interface QueryRowsPage extends Pick<QueryResult, 'non_finite_row_indexes'> {
	columns: string[];
	rows: Record<string, unknown>[];
	totalRows: number;
}

export async function getQueryRowsPage(request: QueryRowsRequest): Promise<QueryRowsPage | null> {
	const result = await findQueryResult(request.chatId, request.toolCallId, request.queryId);
	if (!result || result.revision !== request.revision) {
		return null;
	}

	const rows = request.sort ? sortTableRows(result.data, request.sort.column, request.sort.direction) : result.data;
	const end = request.limit === undefined ? undefined : request.offset + request.limit;
	const hasFullResult = request.offset === 0 && !request.sort && request.limit === undefined;
	return {
		columns: result.columns,
		rows: rows.slice(request.offset, end),
		totalRows: rows.length,
		...(hasFullResult && result.non_finite_row_indexes?.length
			? { non_finite_row_indexes: result.non_finite_row_indexes }
			: {}),
	};
}

/** The rows an inline page reads of a chat query, up to its cap; the running turn's result wins over a saved one. */
export async function getChatQueryResult(chatId: string, queryId: string): Promise<StoryQueryResult | null> {
	const running = agentService.get(chatId)?.getQueryResult(queryId);
	const { [queryId]: result } = running
		? { [queryId]: running }
		: await getLatestSqlQueryDataByIds(chatId, new Set([queryId]));
	return result ? { columns: result.columns, data: result.data.slice(0, pageRender.MAX_INLINE_PAGE_ROWS) } : null;
}

/** A query from the turn still running is only in the agent's memory: its part is saved when the turn ends. */
async function findQueryResult(chatId: string, toolCallId: string, queryId: string): Promise<QueryResult | null> {
	const persisted = await getQueryToolOutputInChat(chatId, toolCallId);
	if (persisted?.id === queryId && Array.isArray(persisted.columns) && Array.isArray(persisted.data)) {
		return persisted;
	}
	return agentService.get(chatId)?.getQueryResult(queryId) ?? null;
}
