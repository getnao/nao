import '../../src/env';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { createForkedChat, getChatMessages } from '../../src/queries/chat.queries';
import {
	getExecuteSqlPartByQueryIdInChat,
	getLatestExecuteSqlByQueryId,
	getLatestSqlQueriesByChats,
	getLatestSqlQueriesByIds,
	hasAppDatabaseQueryInChat,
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

	it('reads admin mode from an automation run snapshot', async () => {
		const chatId = 'batch-chat-c';
		const queryId = 'query_admin_automation';

		await expect(getLatestExecuteSqlByQueryId(queryId)).resolves.toMatchObject({ adminMode: true });
		await expect(getExecuteSqlPartByQueryIdInChat(chatId, queryId)).resolves.toMatchObject({ adminMode: true });
		await expect(getLatestSqlQueriesByIds(chatId, new Set([queryId]))).resolves.toMatchObject({
			[queryId]: { adminMode: true },
		});
	});

	it('reads admin mode persisted on an automation editor message', async () => {
		const chatId = 'batch-chat-a';
		const queryId = 'query_admin_automation_editor';

		await expect(getLatestExecuteSqlByQueryId(queryId)).resolves.toMatchObject({ adminMode: true });
		await expect(getExecuteSqlPartByQueryIdInChat(chatId, queryId)).resolves.toMatchObject({ adminMode: true });
		await expect(getLatestSqlQueriesByIds(chatId, new Set([queryId]))).resolves.toMatchObject({
			[queryId]: { adminMode: true },
		});
	});

	it('preserves the stored admin mode when forking query history', async () => {
		const messages = await getChatMessages('batch-chat-a');
		const fork = await createForkedChat(
			{
				id: 'batch-chat-admin-fork',
				userId: 'batch-user',
				projectId: 'batch-project',
				title: 'Admin query fork',
			},
			messages,
		);

		expect(messages[0]?.adminMode).toBe(true);
		await expect(
			getLatestSqlQueriesByIds(fork.id, new Set(['query_admin_automation_editor'])),
		).resolves.toMatchObject({
			query_admin_automation_editor: { adminMode: true },
		});
	});
});

describe('hasAppDatabaseQueryInChat', () => {
	it.each([
		{ chatId: 'batch-chat-a', source: 'an admin-mode editor message', expected: true },
		{ chatId: 'batch-chat-b', source: 'a regular automation run', expected: false },
		{ chatId: 'batch-chat-c', source: 'an admin-mode automation run', expected: true },
		{ chatId: 'batch-chat-legacy', source: 'a legacy admin message', expected: true },
	])('returns $expected for $source', async ({ chatId, expected }) => {
		await expect(hasAppDatabaseQueryInChat(chatId)).resolves.toBe(expected);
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
	for (const chatId of [...CHAT_IDS, 'batch-chat-legacy']) {
		const legacy = chatId === 'batch-chat-legacy';
		await db.insert(s.chat).values({ id: chatId, userId: 'batch-user', projectId: 'batch-project' });
		const messageId = `${chatId}-message`;
		await db.insert(s.chatMessage).values({
			id: messageId,
			chatId,
			role: 'assistant',
			source: legacy ? 'admin' : chatId === 'batch-chat-a' ? 'automationEditor' : 'automation',
			adminMode: chatId === 'batch-chat-a',
		});
		const queryIds = queryIdsOf(chatId);
		await db.insert(s.messagePart).values(
			(legacy ? queryIds.slice(0, 1) : queryIds).map(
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
	await db.insert(s.messagePart).values([
		{
			messageId: 'batch-chat-c-message',
			order: QUERIES_PER_CHAT,
			type: 'tool-execute_sql',
			toolName: 'execute_sql',
			toolCallId: 'admin-automation-call',
			toolState: 'output-available',
			toolInput: { sql_query: 'select count(*) from v_messages' },
			toolOutput: {
				_version: '1',
				id: 'query_admin_automation',
				columns: ['count'],
				data: [{ count: 1 }],
				row_count: 1,
			},
			queryId: 'query_admin_automation',
		},
		{
			messageId: 'batch-chat-a-message',
			order: QUERIES_PER_CHAT,
			type: 'tool-execute_sql',
			toolName: 'execute_sql',
			toolCallId: 'admin-automation-editor-call',
			toolState: 'output-available',
			toolInput: { sql_query: 'select count(*) from v_messages' },
			toolOutput: {
				_version: '1',
				id: 'query_admin_automation_editor',
				columns: ['count'],
				data: [{ count: 1 }],
				row_count: 1,
			},
			queryId: 'query_admin_automation_editor',
		},
	] as (typeof s.messagePart.$inferInsert)[]);
	await db.insert(s.automation).values([
		{
			id: 'batch-regular-automation',
			projectId: 'batch-project',
			userId: 'batch-user',
			title: 'Regular',
			prompt: 'Run',
		},
		{
			id: 'batch-admin-automation',
			projectId: 'batch-project',
			userId: 'batch-user',
			title: 'Admin',
			prompt: 'Run',
			adminMode: true,
		},
	]);
	await db.insert(s.automationRun).values([
		{ automationId: 'batch-regular-automation', chatId: 'batch-chat-b', adminMode: false },
		{ automationId: 'batch-admin-automation', chatId: 'batch-chat-c', adminMode: true },
	]);
}
