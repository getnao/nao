import '../../src/env';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	getLatestSqlQueriesByChats,
	getLatestSqlQueryLastRowByChats,
	updateExecuteSqlPart,
} from '../../src/queries/execute-sql.queries';
import { QUERY_RESULT_PREVIEW_ROWS } from '../../src/utils/query-result-preview';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const CHAT_IDS = ['batch-chat-a', 'batch-chat-b', 'batch-chat-c'];
const QUERIES_PER_CHAT = 400;

beforeAll(seedQueries);

afterAll(() => {
	db.$client.close();
});

describe('getLatestSqlQueriesByChats', () => {
	it('looks up more query ids than SQLite accepts in one expression', async () => {
		const queryIdsByChat = new Map(CHAT_IDS.map((chatId) => [chatId, new Set(queryIdsOf(chatId))]));

		const queriesByChat = await getLatestSqlQueriesByChats(queryIdsByChat);

		for (const chatId of CHAT_IDS) {
			expect(Object.keys(queriesByChat.get(chatId) ?? {})).toHaveLength(QUERIES_PER_CHAT);
		}
		expect(queriesByChat.get('batch-chat-b')?.['batch-chat-b-q7']).toMatchObject({
			sqlQuery: 'select 7 from batch-chat-b',
			adminMode: false,
		});
	});

	it('only returns the queries asked for each chat', async () => {
		const queriesByChat = await getLatestSqlQueriesByChats(
			new Map([
				['batch-chat-a', new Set(['batch-chat-a-q1', 'batch-chat-b-q1'])],
				['batch-chat-b', new Set(['batch-chat-b-q2'])],
			]),
		);

		expect(Object.keys(queriesByChat.get('batch-chat-a') ?? {})).toEqual(['batch-chat-a-q1']);
		expect(Object.keys(queriesByChat.get('batch-chat-b') ?? {})).toEqual(['batch-chat-b-q2']);
	});

	it('reads last row and columns via getLatestSqlQueryLastRowByChats without loading intermediate rows', async () => {
		const toolCallId = 'batch-chat-c-q1-call';
		const data = Array.from({ length: QUERY_RESULT_PREVIEW_ROWS + 5 }, (_, index) => ({
			id: index,
			metric: index * 10,
		}));
		await updateExecuteSqlPart(
			toolCallId,
			{ sql_query: 'select id, metric from metrics' },
			{ _version: '1', id: 'batch-chat-c-q1', columns: ['id', 'metric'], data, row_count: data.length },
		);

		const lastRowsByChat = await getLatestSqlQueryLastRowByChats(
			new Map([['batch-chat-c', new Set(['batch-chat-c-q1'])]]),
		);
		expect(lastRowsByChat.get('batch-chat-c')?.['batch-chat-c-q1']).toEqual({
			columns: ['id', 'metric'],
			data: [{ id: QUERY_RESULT_PREVIEW_ROWS + 4, metric: (QUERY_RESULT_PREVIEW_ROWS + 4) * 10 }],
		});
	});
});

describe('updateExecuteSqlPart', () => {
	it.each([
		{ rowCount: QUERY_RESULT_PREVIEW_ROWS + 1, previewRows: QUERY_RESULT_PREVIEW_ROWS },
		{ rowCount: 3, previewRows: undefined },
	])('refreshes the stored preview of a query re-run with $rowCount rows', async ({ rowCount, previewRows }) => {
		const toolCallId = 'batch-chat-c-q0-call';
		const data = Array.from({ length: rowCount }, (_, index) => ({ id: index }));

		await updateExecuteSqlPart(
			toolCallId,
			{ sql_query: 'select id from orders' },
			{ _version: '1', id: 'batch-chat-c-q0', columns: ['id'], data, row_count: rowCount },
		);

		const [part] = await db
			.select({ queryId: s.messagePart.queryId, preview: s.messagePart.toolOutputPreview })
			.from(s.messagePart)
			.where(eq(s.messagePart.toolCallId, toolCallId));
		expect(part.queryId).toBe('batch-chat-c-q0');
		expect((part.preview as { data: unknown[] } | null)?.data.length).toBe(previewRows);
	});
});

function queryIdsOf(chatId: string): string[] {
	return Array.from({ length: QUERIES_PER_CHAT }, (_, index) => `${chatId}-q${index}`);
}

async function seedQueries() {
	await db.insert(s.user).values({ id: 'batch-user', name: 'User', email: 'batch-user@example.com' });
	await db.insert(s.project).values({ id: 'batch-project', name: 'Batch', type: 'local', path: '/tmp/batch' });
	for (const chatId of CHAT_IDS) {
		await db.insert(s.chat).values({ id: chatId, userId: 'batch-user', projectId: 'batch-project' });
		const messageId = `${chatId}-message`;
		await db.insert(s.chatMessage).values({ id: messageId, chatId, role: 'assistant' });
		await db.insert(s.messagePart).values(
			queryIdsOf(chatId).map(
				(queryId, index) =>
					({
						messageId,
						order: index,
						type: 'tool-execute_sql',
						toolName: 'execute_sql',
						toolCallId: `${queryId}-call`,
						toolState: 'output-available',
						toolInput: { sql_query: `select ${index} from ${chatId}` },
						toolOutput: { id: queryId },
						queryId,
					}) as typeof s.messagePart.$inferInsert,
			),
		);
	}
}
