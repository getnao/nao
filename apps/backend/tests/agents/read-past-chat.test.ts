import '../../src/env';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import readPastChatTool from '../../src/agents/tools/read-past-chat';
import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { upsertMessage } from '../../src/queries/chat.queries';
import { createToolContext, executeTool } from '../helpers/tool-context';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const PROJECT_ID = 'read-past-project';
const ME = 'read-past-me';
const ALICE = 'read-past-alice';
const SQL = 'SELECT region, SUM(revenue) AS revenue FROM sales GROUP BY region';
const ANSWER = 'EMEA led the quarter.';
const CHART_SETTINGS = { chart_type: 'bar', x_axis_key: 'region' };
const context = createToolContext({ userId: ME, projectId: PROJECT_ID, chatId: 'read-past-current' });

beforeAll(seed);

afterAll(() => {
	db.$client.close();
});

describe('read_past_chat', () => {
	it.each([
		{ chatId: 'read-past-own', author: 'the user', path: '/read-past-own' },
		{ chatId: 'read-past-shared', author: 'Alice', path: '/shared-chat/read-past-share' },
	])('reads the questions, answers, queries and charts of $chatId', async ({ chatId, author, path }) => {
		const output = await executeTool(readPastChatTool, { chat_id: chatId }, context);

		expect(output.author).toBe(author);
		expect(new URL(output.url).pathname).toBe(path);
		expect(output.messages).toEqual([
			{ role: 'user', text: 'What was revenue by region?', queries: [], charts: [] },
			{
				role: 'assistant',
				text: ANSWER,
				queries: [
					{
						query_id: 'query_rev',
						name: 'Revenue',
						database_id: 'warehouse',
						sql: SQL,
						semantic_query: null,
					},
				],
				charts: [{ query_id: 'query_rev', settings: CHART_SETTINGS }],
			},
		]);
	});

	it('never returns the rows of past queries nor the thoughts of the agent', async () => {
		const output = await executeTool(readPastChatTool, { chat_id: 'read-past-shared' }, context);

		expect(JSON.stringify(output)).not.toMatch(/ROW-ONLY-REGION|987654321|THOUGHT-ONLY/);
	});

	it('turns past citations into plain text, as their query ids only exist in the past chat', async () => {
		const output = await executeTool(readPastChatTool, { chat_id: 'read-past-citation' }, context);

		expect(output.messages.at(-1)?.text).toBe('Last year EMEA led too, with 4M.');
	});

	it.each(['read-past-private', 'read-past-missing'])(
		'refuses %s without telling whether it exists',
		async (chatId) => {
			await expect(executeTool(readPastChatTool, { chat_id: chatId }, context)).rejects.toThrow(
				`There is no chat "${chatId}" the user can open in this project.`,
			);
		},
	);

	it('reads the 20 latest messages', async () => {
		const output = await executeTool(readPastChatTool, { chat_id: 'read-past-long' }, context);

		expect(output.messages.map((message) => message.text)).toEqual(
			range(6, 25).map((number) => `Question ${number}`),
		);
	});

	it('shortens long SQL and caps what the model reads', async () => {
		const output = await executeTool(readPastChatTool, { chat_id: 'read-past-many-queries' }, context);
		const modelOutput = readPastChatTool.toModelOutput!({ toolCallId: 'call-1', input: { chat_id: '' }, output });

		const queries = output.messages.flatMap((message) => message.queries);
		expect(queries).toHaveLength(15);
		for (const query of queries) {
			expect(query.sql).toMatch(/^SELECT \d+ AS first_.* \[truncated\] .*AS last_\d+$/);
			expect(query.sql!.length).toBeLessThanOrEqual(4_000);
		}
		expect((modelOutput as { value: string }).value.length).toBeLessThanOrEqual(40_000);
	});
});

function range(first: number, last: number): number[] {
	return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

function longSql(number: number): string {
	return `SELECT ${number} AS first_${number}, ${'1 + '.repeat(2_250)}1 AS last_${number}`;
}

async function seed() {
	await import('../../src/services/user-group-availability.service');
	await db.insert(s.user).values([
		{ id: ME, name: 'Me', email: 'read-past-me@example.com' },
		{ id: ALICE, name: 'Alice', email: 'read-past-alice@example.com' },
	]);
	await db.insert(s.project).values({ id: PROJECT_ID, name: 'Past chats', type: 'local', path: '/tmp/read-past' });
	await db.insert(s.projectMember).values([
		{ projectId: PROJECT_ID, userId: ME, role: 'user' },
		{ projectId: PROJECT_ID, userId: ALICE, role: 'user' },
	]);
	await db.insert(s.chat).values([
		{ id: 'read-past-own', userId: ME, projectId: PROJECT_ID, title: 'Revenue' },
		{ id: 'read-past-shared', userId: ALICE, projectId: PROJECT_ID, title: 'Revenue' },
		{ id: 'read-past-private', userId: ALICE, projectId: PROJECT_ID, title: 'Private' },
		{ id: 'read-past-citation', userId: ME, projectId: PROJECT_ID, title: 'Citation' },
		{ id: 'read-past-long', userId: ME, projectId: PROJECT_ID, title: 'Long' },
		{ id: 'read-past-many-queries', userId: ME, projectId: PROJECT_ID, title: 'Many queries' },
	]);
	await db.insert(s.sharedChat).values({ id: 'read-past-share', chatId: 'read-past-shared', visibility: 'project' });

	for (const chatId of ['read-past-own', 'read-past-shared', 'read-past-private']) {
		await insertRevenueAnswer(chatId);
	}
	await insertMessageAt(1, {
		chatId: 'read-past-citation',
		role: 'assistant',
		parts: [
			{
				type: 'text',
				text: 'Last year EMEA led too, with <citation-number id="query_old" column="revenue">4</citation-number>M.',
			},
		],
	});
	for (let minute = 1; minute <= 25; minute++) {
		await insertMessageAt(minute, {
			chatId: 'read-past-long',
			role: 'user',
			parts: [{ type: 'text', text: `Question ${minute}` }],
		});
	}
	await insertMessageAt(1, {
		chatId: 'read-past-many-queries',
		role: 'assistant',
		parts: range(1, 15).map((number) => ({
			type: 'tool-execute_sql' as const,
			toolCallId: `many-queries-${number}`,
			state: 'output-available' as const,
			input: { sql_query: longSql(number), database_id: 'warehouse' },
			output: { _version: '1' as const, id: `query_${number}`, columns: [], data: [], row_count: 0 },
		})),
	});
}

/** `upsertMessage` stamps the current time, which can tie between quick inserts: each message gets its own minute. */
async function insertMessageAt(minute: number, message: Parameters<typeof upsertMessage>[0]) {
	const { messageId } = await upsertMessage(message);
	await db
		.update(s.chatMessage)
		.set({ createdAt: new Date(Date.UTC(2026, 10, 1, 0, minute)) })
		.where(eq(s.chatMessage.id, messageId));
}

async function insertRevenueAnswer(chatId: string) {
	await insertMessageAt(1, {
		chatId,
		role: 'user',
		parts: [{ type: 'text', text: 'What was revenue by region?' }],
	});
	await insertMessageAt(2, {
		chatId,
		role: 'assistant',
		parts: [
			{ type: 'reasoning', text: 'THOUGHT-ONLY: the EMEA row is the largest.' },
			{
				type: 'tool-execute_sql',
				toolCallId: `${chatId}-sql`,
				state: 'output-available',
				input: { sql_query: SQL, database_id: 'warehouse', name: 'Revenue' },
				output: {
					_version: '1',
					id: 'query_rev',
					columns: ['region', 'revenue'],
					data: [{ region: 'ROW-ONLY-REGION', revenue: 987654321 }],
					row_count: 1,
				},
			},
			{
				type: 'tool-display_chart',
				toolCallId: `${chatId}-chart`,
				state: 'output-available',
				input: { query_id: 'query_rev', ...CHART_SETTINGS },
				output: { _version: '1', success: true },
			},
			{ type: 'text', text: ANSWER },
		],
	});
}
