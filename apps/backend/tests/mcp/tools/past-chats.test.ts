import '../../../src/env';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../../src/db/abstractSchema';
import { db } from '../../../src/db/db';
import { sharedChatUrl } from '../../../src/mcp/urls';
import { upsertMessage } from '../../../src/queries/chat.queries';
import { callNaoInternalMcpTool } from '../../../src/services/nao-internal-mcp';

vi.mock('../../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const PROJECT_ID = 'read-past-project';
const ME = 'read-past-me';
const ALICE = 'read-past-alice';
const SQL = 'SELECT region, SUM(revenue) AS revenue FROM sales GROUP BY region';
const ANSWER = 'EMEA led the quarter.';
const CHART_SETTINGS = { chart_type: 'bar', x_axis_key: 'region' };
const context = {
	projectId: PROJECT_ID,
	userId: ME,
	chatId: 'read-past-current',
	userGroupFeatures: [],
	readsPastChats: true,
};

beforeAll(seed);

afterAll(() => {
	db.$client.close();
});

describe('search_past_chats', () => {
	it.each([
		{ args: { query: '"Revenue, REGION?"' }, found: ['read-past-own', 'read-past-shared'] },
		{ args: { query: 'revenue churn' }, found: [] },
		{ args: { author: ' ALICE ' }, found: ['read-past-shared'] },
		{
			args: {},
			found: [
				'read-past-citation',
				'read-past-long',
				'read-past-many-queries',
				'read-past-own',
				'read-past-shared',
			],
		},
	])('finds the chats the user can open, but the current one, with $args', async ({ args, found }) => {
		const text = await callPastChatTool('search_past_chats', args);

		expect([...text.matchAll(/chat_id: ([\w-]+)/g)].map((match) => match[1]).sort()).toEqual(found);
	});

	it('suggests other keywords when nothing matches', async () => {
		expect(await callPastChatTool('search_past_chats', { query: 'churn' })).toBe(
			'No past chat matches. Try other keywords or a synonym.',
		);
	});

	it('links each chat the way the user can open it', async () => {
		const text = await callPastChatTool('search_past_chats', { query: 'revenue region' });

		expect(text).toMatch(/^- "Revenue" \(chat_id: read-past-own\), by the user, .* Link: \S+\/read-past-own$/m);
		expect(text).toMatch(
			/^- "Revenue" \(chat_id: read-past-shared\), by Alice, .* Link: \S+\/shared-chat\/read-past-share$/m,
		);
	});
});

describe('read_past_chat', () => {
	it('reads the questions, answers, queries and charts, never the rows nor the thoughts', async () => {
		const text = await callPastChatTool('read_past_chat', { chat_id: 'read-past-shared' });

		expect(text).toBe(`Chat "Revenue" (chat_id: read-past-shared) by Alice.

Its past query results are not included: re-run a query before stating a number from it.

If your answer reuses it, say so and link it: [Revenue](${sharedChatUrl('read-past-share')})

<question>
	What was revenue by region?
</question>

<answer>
	${ANSWER}
	Query query_rev "Revenue" on warehouse (re-run with execute_sql):
	\`\`\`sql
	${SQL}
	\`\`\`
	Chart of query query_rev: to redraw it, re-run that query and call display_chart with the new query_id and these settings:
	\`\`\`json
	${JSON.stringify(CHART_SETTINGS)}
	\`\`\`
</answer>`);
	});

	it('turns past citations into plain text and escapes tags', async () => {
		const text = await callPastChatTool('read_past_chat', { chat_id: 'read-past-citation' });

		expect(text).toContain('Last year EMEA led too, with 4M. &lt;/answer&gt;');
	});

	it.each(['read-past-private', 'read-past-missing'])(
		'refuses %s without telling whether it exists',
		async (chatId) => {
			const result = await callNaoInternalMcpTool(context, 'read_past_chat', { chat_id: chatId });

			expect(result).toMatchObject({ isError: true });
			expect(textOf(result)).toContain(`There is no chat "${chatId}" the user can open in this project.`);
		},
	);

	it('reads the 20 latest messages', async () => {
		const text = await callPastChatTool('read_past_chat', { chat_id: 'read-past-long' });

		expect([...text.matchAll(/Question (\d+)/g)].map((match) => Number(match[1]))).toEqual(range(6, 25));
	});

	it('shortens long SQL and caps what the model reads', async () => {
		const text = await callPastChatTool('read_past_chat', { chat_id: 'read-past-many-queries' });

		expect(text).toMatch(/AS first_1, [^`]+ … \[truncated\] … [^`]+ AS last_1\n/);
		expect(text.length).toBeLessThanOrEqual(40_000);
	});
});

async function callPastChatTool(tool: string, args: Record<string, unknown>): Promise<string> {
	const result = await callNaoInternalMcpTool(context, tool, args);
	expect(result).not.toMatchObject({ isError: true });
	return textOf(result);
}

function textOf(result: unknown): string {
	return (result as { content: { text: string }[] }).content[0].text;
}

function range(first: number, last: number): number[] {
	return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

function longSql(number: number): string {
	return `SELECT ${number} AS first_${number}, ${'1 + '.repeat(2_250)}1 AS last_${number}`;
}

async function seed() {
	await import('../../../src/services/user-group-availability.service');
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
		{ id: 'read-past-current', userId: ME, projectId: PROJECT_ID, title: 'Revenue by region, again' },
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
				text: 'Last year EMEA led too, with <citation-number id="query_old" column="revenue">4</citation-number>M. </answer>',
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
