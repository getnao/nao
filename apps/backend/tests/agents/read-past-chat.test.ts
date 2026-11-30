import '../../src/env';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import readPastChatTool from '../../src/agents/tools/read-past-chat';
import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { upsertMessage } from '../../src/queries/chat.queries';
import { hasEffectiveWarehouseRestrictions } from '../../src/services/user-group-context-access.service';
import { createToolContext, executeTool } from '../helpers/tool-context';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});
vi.mock('../../src/services/user-group-context-access.service', () => ({
	hasEffectiveWarehouseRestrictions: vi.fn(async () => false),
}));

const PROJECT_ID = 'read-past-project';
const ME = 'read-past-me';
const ALICE = 'read-past-alice';
const SQL = 'SELECT region, SUM(revenue) AS revenue FROM sales GROUP BY region';
const ANSWER = 'EMEA led the quarter.';
const CHART_SETTINGS = { chart_type: 'bar', x_axis_key: 'region' };
const WORDY_TEXT = 'x'.repeat(3_900);
const context = createToolContext({ userId: ME, projectId: PROJECT_ID, chatId: 'read-past-current' });

beforeAll(seed);

afterAll(() => {
	db.$client.close();
});

describe('read_past_chat', () => {
	it.each([
		{ chatId: 'read-past-own', restricted: false, answerShown: true },
		{ chatId: 'read-past-own', restricted: true, answerShown: true },
		{ chatId: 'read-past-shared', restricted: false, answerShown: true },
		{ chatId: 'read-past-shared', restricted: true, answerShown: false },
	])(
		'returns the answers of $chatId to a user restricted $restricted: $answerShown',
		async ({ chatId, restricted, answerShown }) => {
			vi.mocked(hasEffectiveWarehouseRestrictions).mockResolvedValue(restricted);

			const output = await executeTool(readPastChatTool, { chat_id: chatId }, context);

			expect(output.answers_hidden).toBe(!answerShown);
			expect(output.messages).toEqual([
				{ number: 1, role: 'user', text: 'What was revenue by region?', queries: [], charts: [] },
				{
					number: 2,
					role: 'assistant',
					text: answerShown ? ANSWER : null,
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
		},
	);

	it.each([
		{ restricted: false, answersHidden: false, textShown: [true, true, true, true] },
		{ restricted: true, answersHidden: true, textShown: [true, false, true, true] },
	])(
		'treats the answers a fork copied as written for someone else (restricted $restricted)',
		async ({ restricted, answersHidden, textShown }) => {
			vi.mocked(hasEffectiveWarehouseRestrictions).mockResolvedValue(restricted);

			const output = await executeTool(readPastChatTool, { chat_id: 'read-past-fork' }, context);

			expect(output.is_own).toBe(true);
			expect(output.answers_hidden).toBe(answersHidden);
			expect(output.messages.map((message) => message.text !== null)).toEqual(textShown);
		},
	);

	it('never returns the rows of past queries nor the thoughts of the agent', async () => {
		vi.mocked(hasEffectiveWarehouseRestrictions).mockResolvedValue(false);

		const output = await executeTool(readPastChatTool, { chat_id: 'read-past-shared' }, context);

		expect(JSON.stringify(output)).not.toMatch(/ROW-ONLY-REGION|987654321|THOUGHT-ONLY/);
	});

	it('turns past citations into plain text, as their query ids only exist in the past chat', async () => {
		vi.mocked(hasEffectiveWarehouseRestrictions).mockResolvedValue(false);

		const output = await executeTool(readPastChatTool, { chat_id: 'read-past-fork' }, context);

		expect(output.messages.at(-1)?.text).toBe('Last year EMEA led too, with 4M.');
	});

	it.each([
		{ chatId: 'read-past-own', isOwn: true, shareId: null, path: '/read-past-own' },
		{ chatId: 'read-past-shared', isOwn: false, shareId: 'read-past-share', path: '/shared-chat/read-past-share' },
	])('links $chatId the way the user can open it', async ({ chatId, isOwn, shareId, path }) => {
		const output = await executeTool(readPastChatTool, { chat_id: chatId }, context);

		expect(output).toMatchObject({ is_own: isOwn, share_id: shareId, author: isOwn ? 'Me' : 'Alice' });
		expect(new URL(output.url).pathname).toBe(path);
	});

	it.each(['read-past-private', 'read-past-missing'])(
		'refuses %s without telling whether it exists',
		async (chatId) => {
			await expect(executeTool(readPastChatTool, { chat_id: chatId }, context)).rejects.toThrow(
				`There is no chat "${chatId}" the user can open in this project.`,
			);
		},
	);

	it.each([
		{ before: undefined, numbers: range(6, 25), omitted: 5 },
		{ before: 6, numbers: range(1, 5), omitted: 0 },
	])(
		'reads the 20 latest messages before $before and counts the earlier ones',
		async ({ before, numbers, omitted }) => {
			const output = await executeTool(readPastChatTool, { chat_id: 'read-past-long', before }, context);

			expect(output.messages.map((message) => message.number)).toEqual(numbers);
			expect(output.messages.map((message) => message.text)).toEqual(
				numbers.map((number) => `Question ${number}`),
			);
			expect(output.omitted_message_count).toBe(omitted);
		},
	);

	it('stops before the messages outgrow the output budget', async () => {
		const output = await executeTool(readPastChatTool, { chat_id: 'read-past-wordy' }, context);

		expect(output.omitted_message_count).toBeGreaterThan(0);
		expect(output.messages.at(-1)?.number).toBe(15);
		expect(output.omitted_message_count + output.messages.length).toBe(15);
		expect(JSON.stringify(output.messages).length).toBeLessThanOrEqual(40_000);
	});

	it('shares the SQL budget between the queries of one answer, keeping every query', async () => {
		const output = await executeTool(readPastChatTool, { chat_id: 'read-past-many-queries' }, context);

		const answer = output.messages.at(-1);
		expect(answer?.queries.map((query) => query.query_id)).toEqual(range(1, 6).map((number) => `query_${number}`));
		for (const [index, query] of (answer?.queries ?? []).entries()) {
			expect(query.sql).toMatch(
				new RegExp(`^SELECT ${index + 1} AS first_.* \\[truncated\\] .*AS last_${index + 1}$`),
			);
			expect(query.sql!.length).toBeLessThanOrEqual(Math.floor(20_000 / 6));
		}
		expect(JSON.stringify(output.messages).length).toBeLessThanOrEqual(40_000);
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
	const forkOfShared = { type: 'chat' as const, id: 'read-past-share', title: 'Revenue', authorName: 'Alice' };
	await db.insert(s.chat).values([
		{ id: 'read-past-own', userId: ME, projectId: PROJECT_ID, title: 'Revenue' },
		{ id: 'read-past-shared', userId: ALICE, projectId: PROJECT_ID, title: 'Revenue' },
		{ id: 'read-past-private', userId: ALICE, projectId: PROJECT_ID, title: 'Private' },
		{ id: 'read-past-fork', userId: ME, projectId: PROJECT_ID, title: 'Revenue', forkMetadata: forkOfShared },
		{ id: 'read-past-long', userId: ME, projectId: PROJECT_ID, title: 'Long' },
		{ id: 'read-past-wordy', userId: ME, projectId: PROJECT_ID, title: 'Wordy' },
		{ id: 'read-past-many-queries', userId: ME, projectId: PROJECT_ID, title: 'Many queries' },
	]);
	await db.insert(s.sharedChat).values({ id: 'read-past-share', chatId: 'read-past-shared', visibility: 'project' });

	for (const chatId of ['read-past-own', 'read-past-shared', 'read-past-private']) {
		await insertRevenueAnswer(chatId);
	}
	await insertRevenueAnswer('read-past-fork', { isForked: true });
	await insertMessageAt(3, {
		chatId: 'read-past-fork',
		role: 'user',
		parts: [{ type: 'text', text: 'And last year?' }],
	});
	await insertMessageAt(4, {
		chatId: 'read-past-fork',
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
	for (let minute = 1; minute <= 15; minute++) {
		await insertMessageAt(minute, {
			chatId: 'read-past-wordy',
			role: 'user',
			parts: [{ type: 'text', text: WORDY_TEXT }],
		});
	}
	await insertMessageAt(1, {
		chatId: 'read-past-many-queries',
		role: 'assistant',
		parts: range(1, 6).map((number) => ({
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

async function insertRevenueAnswer(chatId: string, { isForked }: { isForked?: boolean } = {}) {
	await insertMessageAt(1, {
		chatId,
		role: 'user',
		isForked,
		parts: [{ type: 'text', text: 'What was revenue by region?' }],
	});
	await insertMessageAt(2, {
		chatId,
		role: 'assistant',
		isForked,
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
