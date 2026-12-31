import '../../src/env';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { queryAllProvidersCostsSince } from '../../src/queries/budget.queries';
import {
	attachSlackThread,
	createChat,
	createForkedChat,
	getChat,
	getChatBySlackThread,
	getChatMessages,
	getFirstSavedSlackTsForLegacyChat,
	getLatestContextEditChatId,
	getPastChatSummary,
	getQueryResultByQueryId,
	getSavedSlackMessageKeys,
	getShownPage,
	listGroupedChats,
	type PastChatFilters,
	saveEditedMessage,
	searchPastChats,
	softDeleteChat,
	updateShownPage,
	upsertMessage,
} from '../../src/queries/chat.queries';
import type { UIMessagePart } from '../../src/types/chat';
import { QUERY_RESULT_PREVIEW_ROWS } from '../../src/utils/query-result-preview';
import { failInsertsInto } from '../helpers/in-memory-db';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const PROJECT_ID = 'context-hub-project';
const OTHER_PROJECT_ID = 'context-hub-other-project';
const USER_ID = 'context-hub-user';
const CONTEXT_EDIT = { type: 'context_edit' as const, id: PROJECT_ID, title: 'Context Hub', authorName: '' };

afterAll(() => {
	db.$client.close();
});

describe('Context Hub chats', () => {
	beforeAll(seed);

	it.each([
		{ projectId: PROJECT_ID, expected: 'latest-context-chat' },
		{ projectId: 'project-without-chat', expected: null },
	])('resumes the latest Context Hub chat of the project $projectId', async ({ projectId, expected }) => {
		await expect(getLatestContextEditChatId(USER_ID, projectId)).resolves.toBe(expected);
	});

	it('keeps Context Hub chats out of the chat history', async () => {
		const history = await listGroupedChats(USER_ID, 'ownership', []);
		const historyIds = history.groups.flatMap((group) => group.chats.map((chat) => chat.id));

		expect(historyIds).toContain('regular-chat');
		expect(historyIds).not.toContain('latest-context-chat');
	});
});

describe('large query results', () => {
	const chatId = 'large-result-chat';
	const queryId = 'query_large_result';
	const rowCount = 5_000;

	beforeAll(async () => {
		await db.insert(s.user).values({ id: 'large-result-user', name: 'User', email: 'large-result@example.com' });
		await db.insert(s.project).values({ id: 'large-result-project', name: 'Orders', type: 'local', path: '/tmp' });
		await db
			.insert(s.chat)
			.values({ id: chatId, userId: 'large-result-user', projectId: 'large-result-project', title: 'Orders' });
		await upsertMessage({
			chatId,
			role: 'assistant',
			parts: [
				{
					type: 'tool-execute_sql',
					toolCallId: 'large-result-call',
					state: 'output-available',
					input: { sql_query: 'select * from orders' },
					output: {
						_version: '1',
						id: queryId,
						columns: ['id'],
						data: Array.from({ length: rowCount }, (_, index) => ({ id: index })),
						row_count: rowCount,
					},
				},
			],
		});
	});

	it('loads only the first rows of a large result with the chat', async () => {
		const [chat] = await getChat(chatId, { includeFeedback: true, queryResultPreviews: true });
		const messages = await getChatMessages(chatId, { queryResultPreviews: true });

		for (const part of [chat?.messages[0].parts[0], messages[0].parts[0]]) {
			expect(part).toMatchObject({ output: { id: queryId, row_count: rowCount, is_preview: true } });
			expect(queryRows(part)).toHaveLength(QUERY_RESULT_PREVIEW_ROWS);
		}
	});

	it('keeps every row for the callers that need them', async () => {
		const [chat] = await getChat(chatId);
		const result = await getQueryResultByQueryId(chatId, queryId);

		expect(queryRows(chat?.messages[0].parts[0])).toHaveLength(rowCount);
		expect(result?.data).toHaveLength(rowCount);
	});
});

describe('a chat of several turns', () => {
	const chatId = 'several-turns-chat';

	beforeAll(async () => {
		await db.insert(s.user).values({ id: 'several-turns-user', name: 'User', email: 'several-turns@example.com' });
		await db.insert(s.project).values({ id: 'several-turns-project', name: 'Sales', type: 'local', path: '/tmp' });
		await db
			.insert(s.chat)
			.values({ id: chatId, userId: 'several-turns-user', projectId: 'several-turns-project', title: 'Sales' });
		const turns = [
			{ id: 'question', role: 'user', texts: ['How did sales do?'] },
			{ id: 'replaced-answer', role: 'assistant', texts: ['Replaced'] },
			{ id: 'answer', role: 'assistant', texts: ['Sales grew', 'by 4%'] },
		] as const;
		for (const [index, turn] of turns.entries()) {
			await upsertMessage({
				id: turn.id,
				chatId,
				role: turn.role,
				parts: turn.texts.map((text) => ({ type: 'text', text })),
			});
			await db
				.update(s.chatMessage)
				.set({ createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)) })
				.where(eq(s.chatMessage.id, turn.id));
		}
		await db.update(s.chatMessage).set({ supersededAt: new Date() }).where(eq(s.chatMessage.id, 'replaced-answer'));
		await db.insert(s.messageFeedback).values({ messageId: 'answer', vote: 'up' });
	});

	it('loads the active messages in order with their parts in order', async () => {
		const [chat] = await getChat(chatId, { includeFeedback: true });
		const messages = await getChatMessages(chatId);

		for (const loaded of [chat?.messages, messages]) {
			expect(loaded?.map((message) => [message.id, message.parts.map(textOf)])).toEqual([
				['question', ['How did sales do?']],
				['answer', ['Sales grew', 'by 4%']],
			]);
		}
		expect(chat?.messages[1].feedback).toMatchObject({ vote: 'up' });
	});

	it('leaves the feedback out unless asked for', async () => {
		const [chat] = await getChat(chatId);

		expect(chat?.messages[1].feedback).toBeUndefined();
	});
});

describe('a request that failed before any answer', () => {
	const chatId = 'failed-request-chat';

	beforeAll(async () => {
		await db
			.insert(s.user)
			.values({ id: 'failed-request-user', name: 'User', email: 'failed-request@example.com' });
		await db.insert(s.project).values({ id: 'failed-request-project', name: 'Sales', type: 'local', path: '/tmp' });
		await db
			.insert(s.chat)
			.values({ id: chatId, userId: 'failed-request-user', projectId: 'failed-request-project', title: 'Sales' });
		const turns = [
			{ id: 'image-question', role: 'user', parts: [{ type: 'text', text: 'whats this' }] },
			{ id: 'rejected', role: 'assistant', parts: [{ type: 'step-start' }], error: 'No image input' },
			{ id: 'tool-question', role: 'user', parts: [{ type: 'text', text: 'Sales?' }] },
			{ id: 'partial', role: 'assistant', parts: [{ type: 'text', text: 'Looking' }], error: 'Timed out' },
		] as const;
		for (const [index, turn] of turns.entries()) {
			await upsertMessage({
				id: turn.id,
				chatId,
				role: turn.role,
				parts: [...turn.parts],
				error: 'error' in turn ? turn.error : undefined,
			});
			await db
				.update(s.chatMessage)
				.set({ createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)) })
				.where(eq(s.chatMessage.id, turn.id));
		}
	});

	it('flags the user message that started it, not one whose answer had begun', async () => {
		const [chat] = await getChat(chatId);
		const messages = await getChatMessages(chatId);

		for (const loaded of [chat?.messages, messages]) {
			expect(loaded?.filter((message) => message.failedRequestError).map((message) => message.id)).toEqual([
				'image-question',
			]);
			expect(loaded?.[0].failedRequestError).toBe('No image input');
		}
	});

	it('stays flagged in a fork of the chat', async () => {
		const fork = await createForkedChat(
			{ userId: 'failed-request-user', projectId: 'failed-request-project', title: 'Fork' },
			await getChatMessages(chatId),
		);

		const forkedMessages = await getChatMessages(fork.id);

		expect(forkedMessages.map((message) => message.failedRequestError)).toEqual([
			'No image input',
			undefined,
			undefined,
			undefined,
		]);
	});
});

describe('a fork of a chat', () => {
	beforeAll(async () => {
		await db.insert(s.user).values({ id: 'fork-user', name: 'User', email: 'fork@example.com' });
		await db.insert(s.project).values({ id: 'fork-project', name: 'Sales', type: 'local', path: '/tmp' });
	});

	it('points a chart mention at the copy of the chart', async () => {
		const chart = {
			type: 'tool-display_chart',
			toolCallId: 'call_source_chart',
			state: 'output-available',
			input: { query_id: 'query_1', chart_type: 'bar' },
			output: { success: true },
		} as unknown as UIMessagePart;
		const fork = await createForkedChat({ userId: 'fork-user', projectId: 'fork-project', title: 'Fork' }, [
			{ role: 'assistant', parts: [chart] },
			{ role: 'user', parts: [{ type: 'text', text: 'Why does @[chart:call_source_chart] dip?' }] },
		]);

		const [answer, question] = await getChatMessages(fork.id);
		const copiedChartId = (answer.parts[0] as { toolCallId: string }).toolCallId;

		expect(copiedChartId).not.toBe('call_source_chart');
		expect(question.parts[0]).toMatchObject({ text: `Why does @[chart:${copiedChartId}] dip?` });
	});
});

describe('snapshots of an answer still streaming', () => {
	const chatId = 'snapshot-chat';

	beforeAll(async () => {
		await db.insert(s.user).values({ id: 'snapshot-user', name: 'User', email: 'snapshot@example.com' });
		await db.insert(s.project).values({ id: 'snapshot-project', name: 'Sales', type: 'local', path: '/tmp' });
		await db
			.insert(s.chat)
			.values({ id: chatId, userId: 'snapshot-user', projectId: 'snapshot-project', title: 'Sales' });
	});

	it.each([
		{ settled: false, expected: ['Snapshot'] },
		{ settled: true, expected: ['Final answer'] },
	])('saves a snapshot only while the answer is not settled ($settled)', async ({ settled, expected }) => {
		const id = `snapshot-answer-${settled}`;
		await upsertMessage({
			id,
			chatId,
			role: 'assistant',
			parts: [{ type: 'text', text: 'Final answer' }],
			stopReason: settled ? 'stop' : undefined,
		});

		await upsertMessage(
			{ id, chatId, role: 'assistant', parts: [{ type: 'text', text: 'Snapshot', state: 'streaming' }] },
			{ isSnapshot: true },
		);

		const messages = await getChatMessages(chatId);
		expect(messages.find((message) => message.id === id)?.parts.map(textOf)).toEqual(expected);
	});
});

describe('a page shown in a chat', () => {
	const chatId = 'shown-page-chat';
	const output = { _version: '1' as const, errors: [], code: 'first' };

	beforeAll(async () => {
		await db.insert(s.user).values({ id: 'shown-page-user', name: 'User', email: 'shown-page@example.com' });
		await db.insert(s.project).values({ id: 'shown-page-project', name: 'Sales', type: 'local', path: '/tmp' });
		await db
			.insert(s.chat)
			.values({ id: chatId, userId: 'shown-page-user', projectId: 'shown-page-project', title: 'Sales' });
		for (const id of ['first-page', 'second-page']) {
			const part = {
				type: 'tool-page_render',
				toolCallId: 'functions.page_render:0',
				state: 'output-available',
				input: { title: 'Sales', preview_id: id },
				output: { ...output, code: id },
			} as UIMessagePart;
			await upsertMessage({ id, chatId, role: 'assistant', parts: [part], stopReason: 'stop' });
		}
	});

	it.each(['first-page', 'second-page'])(
		'is found in its message %s when tool call ids repeat',
		async (messageId) => {
			const shown = await getShownPage({ chatId, messageId, toolCallId: 'functions.page_render:0' });

			expect(shown?.toolOutput).toMatchObject({ code: messageId });
		},
	);

	it('is replaced only by an edit made on its latest state', async () => {
		const page = { chatId, messageId: 'first-page', toolCallId: 'functions.page_render:0' };
		const shown = (await getShownPage(page))!;

		expect(await updateShownPage(shown, { ...output, code: 'edited' })).toBe(true);
		expect(await updateShownPage(shown, { ...output, code: 'overlapping edit' })).toBe(false);
		expect((await getShownPage(page))?.toolOutput).toMatchObject({ code: 'edited' });
	});

	it('lists the charts of a page saved before pages carried them when it is loaded', async () => {
		const code = `import { KpiCard } from '@nao/story-kit';
export default () => <KpiCard queryId="query_1" title="Revenue" />;`;
		const part = {
			type: 'tool-page_render',
			toolCallId: 'functions.page_render:1',
			state: 'output-available',
			input: { title: 'Sales', preview_id: 'page-without-charts' },
			output: { ...output, code },
		} as UIMessagePart;
		await upsertMessage({
			id: 'page-without-charts',
			chatId,
			role: 'assistant',
			parts: [part],
			stopReason: 'stop',
		});

		const [chat] = await getChat(chatId);
		for (const messages of [chat?.messages, await getChatMessages(chatId)]) {
			const page = messages?.find((message) => message.id === 'page-without-charts')?.parts[0];
			expect(page).toMatchObject({ output: { charts: [{ title: 'Revenue', kind: 'kpi_card' }] } });
		}
	});
});

describe('story calls saved without a story id', () => {
	const chatId = 'pinned-story-chat';

	beforeAll(async () => {
		await db.insert(s.user).values({ id: 'pinned-story-user', name: 'User', email: 'pinned-story@example.com' });
		await db.insert(s.project).values({ id: 'pinned-story-project', name: 'Sales', type: 'local', path: '/tmp' });
		await db
			.insert(s.chat)
			.values({ id: chatId, userId: 'pinned-story-user', projectId: 'pinned-story-project', title: 'Sales' });
		await db.insert(s.story).values({ id: 'pinned-story-id', chatId, slug: 'sales', title: 'Sales' });
		await upsertMessage({
			chatId,
			role: 'assistant',
			parts: [
				storyPart('this-chat-call', { id: 'sales' }),
				storyPart('other-chat-call', { id: 'sales', story_chat_id: 'another-chat' }),
			],
		});
	});

	it('gets the id of the story of its chat when it is loaded', async () => {
		const [chat] = await getChat(chatId);
		const messages = await getChatMessages(chatId);

		for (const parts of [chat?.messages[0].parts, messages[0].parts]) {
			expect(parts?.[0]).toMatchObject({ output: { story_id: 'pinned-story-id' } });
			expect(parts?.[1]).not.toHaveProperty('output.story_id');
		}
	});
});

describe('a chat its owner deletes', () => {
	const chatId = 'deleted-chat';
	const projectId = 'deleted-chat-project';
	const owner = { projectId, userId: 'deleted-chat-user' };
	let chatBeforeDeletion: Awaited<ReturnType<typeof getChat>>;

	beforeAll(async () => {
		await db.insert(s.user).values({ id: owner.userId, name: 'User', email: 'deleted-chat@example.com' });
		await db.insert(s.project).values({ id: projectId, name: 'Spend', type: 'local', path: '/tmp/deleted-chat' });
		await db.insert(s.chat).values({ id: chatId, ...owner, title: 'Costly question' });
		await db.insert(s.chatMessage).values({
			id: 'deleted-chat-answer',
			chatId,
			role: 'assistant',
			llmProvider: 'anthropic',
			llmModelId: 'claude-sonnet-5',
			outputTotalTokens: 200_000,
		});
		await db
			.insert(s.messagePart)
			.values({ messageId: 'deleted-chat-answer', order: 0, type: 'text', text: 'Yes' });
		await db.insert(s.sharedChat).values({ chatId, visibility: 'project' });
		await db.insert(s.story).values([
			{ id: 'story-made-in-chat', chatId, slug: 'made-in-chat', title: 'Made in the chat' },
			{ id: 'story-opened-in-chat', chatId, ...owner, slug: 'kpis', title: 'Opened in the chat' },
			{ id: 'story-renamed-on-release', chatId, ...owner, slug: 'churn', title: 'Opened in the chat' },
			{ id: 'story-that-took-the-slug', ...owner, slug: 'churn', title: 'Made meanwhile' },
		]);
		chatBeforeDeletion = await getChat(chatId);
		await softDeleteChat(chatId);
	});

	it('leaves the history with its share and the stories made in it', async () => {
		expect(chatBeforeDeletion[0]?.messages).toHaveLength(1);
		expect(await getChat(chatId)).toEqual([]);
		expect(await db.select().from(s.sharedChat).where(eq(s.sharedChat.chatId, chatId))).toEqual([]);
		expect(await db.select().from(s.story).where(eq(s.story.id, 'story-made-in-chat'))).toEqual([]);
	});

	it('still counts in the spend of its project', async () => {
		const [spend] = await queryAllProvidersCostsSince(projectId, new Date(0));

		expect(spend).toMatchObject({ provider: 'anthropic', userId: owner.userId });
		expect(spend.totalCost).toBeGreaterThan(0);
	});

	it('releases the standalone stories opened in it, under a free slug', async () => {
		const released = await db
			.select({ id: s.story.id, chatId: s.story.chatId, slug: s.story.slug })
			.from(s.story)
			.where(eq(s.story.title, 'Opened in the chat'));

		expect(released).toHaveLength(2);
		expect(released).toContainEqual({ id: 'story-opened-in-chat', chatId: null, slug: 'kpis' });
		expect(released).toContainEqual({
			id: 'story-renamed-on-release',
			chatId: null,
			slug: 'churn-story-renamed-on-release',
		});
	});
});

describe('chat saves', () => {
	const chatId = 'failing-change-chat';
	const owner = { userId: 'failing-change-user', projectId: 'failing-change-project' };
	const threadId = 'slack:C123:1700000000.000100';

	beforeAll(async () => {
		await db.insert(s.user).values({ id: owner.userId, name: 'User', email: 'failing-change@example.com' });
		await db.insert(s.project).values({ id: owner.projectId, name: 'Sales', type: 'local', path: '/tmp/failing' });
		await db.insert(s.chat).values({
			id: chatId,
			...owner,
			title: 'Sales',
			slackThreadId: threadId,
			lastProcessedSlackTs: '1700000000.000100',
		});
		await upsertMessage({
			id: 'failing-change-question',
			chatId,
			role: 'user',
			parts: [{ type: 'text', text: 'Q' }],
		});
	});

	it.each([
		{
			action: 'saving a Slack message with its cursor',
			run: () =>
				upsertMessage(
					{
						id: 'failing-change-question',
						chatId,
						role: 'user',
						source: 'slack',
						parts: [{ type: 'text', text: 'Q2' }],
					},
					{ slackCursor: { threadId, messageTs: '1700000000.000200' } },
				),
		},
		{
			action: 'editing a message',
			run: () =>
				saveEditedMessage('failing-change-question', {
					chatId,
					role: 'user',
					parts: [{ type: 'text', text: 'Q edited' }],
				}),
		},
		{
			action: 'starting a chat',
			run: () => createChat({ ...owner, title: 'New' }, { text: 'Hello' }),
		},
		{
			action: 'duplicating a chat',
			run: async () => createForkedChat({ ...owner, title: 'Copy' }, await getChatMessages(chatId)),
		},
	])('leaves every chat as it was when $action fails', async ({ run }) => {
		const before = await chatsOf(owner.userId);
		onTestFinished(failInsertsInto(db, 'message_part'));

		await expect(run()).rejects.toThrow('disk full');

		expect(await chatsOf(owner.userId)).toEqual(before);
	});

	it('finds saved Slack turns only in the chat being recovered', async () => {
		const firstKey = `${threadId}:1700000000.000100`;
		const nextKey = `${threadId}:1700000000.000200`;
		const [chat] = await createChat(
			{ ...owner, title: 'Slack recovery' },
			{ text: 'First question', source: 'slack', slackMessageKey: firstKey },
		);
		await upsertMessage({
			chatId: chat.id,
			role: 'user',
			source: 'slack',
			parts: [{ type: 'text', text: 'Follow-up' }],
			slackMessageKey: nextKey,
		});

		const candidates = [firstKey, nextKey, `${threadId}:1700000000.000300`];
		await expect(getSavedSlackMessageKeys(chat.id, candidates)).resolves.toEqual(new Set([firstKey, nextKey]));
		await expect(getSavedSlackMessageKeys(chatId, candidates)).resolves.toEqual(new Set());
	});

	it('finds the first keyed turn of the requested thread only for chats with legacy Slack turns', async () => {
		const firstTs = '1700000000.000200';
		const [legacyChat] = await createChat(
			{ ...owner, title: 'Legacy Slack chat' },
			{ text: 'Before upgrade', source: 'slack' },
		);
		const [newChat] = await createChat(
			{ ...owner, title: 'New Slack chat' },
			{ text: 'After upgrade', source: 'slack', slackMessageKey: `${threadId}:${firstTs}` },
		);
		for (const key of [
			`${threadId}:1700000000.000300`,
			`${threadId}:${firstTs}`,
			'slack:C123:1699999999.000100:1699999999.000200',
		]) {
			await upsertMessage({
				chatId: legacyChat.id,
				role: 'user',
				source: 'slack',
				parts: [{ type: 'text', text: 'Follow-up' }],
				slackMessageKey: key,
			});
		}

		await expect(getFirstSavedSlackTsForLegacyChat(legacyChat.id, threadId)).resolves.toBe(firstTs);
		await expect(getFirstSavedSlackTsForLegacyChat(newChat.id, threadId)).resolves.toBeNull();
	});

	it('tracks Slack history retries and cursors for the attached thread only', async () => {
		const slackThreadId = 'slack:C456:1700000001.000100';
		const [chat] = await createChat(
			{ ...owner, slackThreadId, lastProcessedSlackTs: '1700000001.000100' },
			{ text: 'First question', source: 'slack' },
		);
		const message = {
			chatId: chat.id,
			role: 'user',
			source: 'slack',
			parts: [{ type: 'text', text: 'Follow-up' }],
		} satisfies Parameters<typeof upsertMessage>[0];
		const saveTurn = (threadId: string, messageTs: string, historyFailed = false) =>
			upsertMessage(message, { slackCursor: { threadId, messageTs, historyFailed } });

		await saveTurn(slackThreadId, '1700000001.000400', true);
		await expect(getChatBySlackThread(slackThreadId)).resolves.toMatchObject({
			lastProcessedSlackTs: '1700000001.000100',
			slackHistoryRetryTs: '1700000001.000400',
		});

		await saveTurn(slackThreadId, '1700000001.000300');
		await saveTurn(slackThreadId, '1700000001.000200', true);
		await attachSlackThread(chat.id, slackThreadId);
		await expect(getChatBySlackThread(slackThreadId)).resolves.toMatchObject({
			lastProcessedSlackTs: '1700000001.000300',
			slackHistoryRetryTs: '1700000001.000400',
		});

		await saveTurn(slackThreadId, '1700000001.000500');
		await saveTurn(slackThreadId, '1700000001.000450');
		await expect(getChatBySlackThread(slackThreadId)).resolves.toMatchObject({
			lastProcessedSlackTs: '1700000001.000500',
			slackHistoryRetryTs: null,
		});

		await saveTurn(slackThreadId, '1700000001.000600', true);
		const newThreadId = 'slack:C456:1700000001.000700';
		await attachSlackThread(chat.id, newThreadId);
		await saveTurn(slackThreadId, '1700000001.000800', true);
		await saveTurn(slackThreadId, '1700000001.000900');
		await expect(getChatBySlackThread(newThreadId)).resolves.toMatchObject({
			lastProcessedSlackTs: null,
			slackHistoryRetryTs: null,
		});

		await saveTurn(newThreadId, '1700000001.001000', true);
		await expect(getChatBySlackThread(newThreadId)).resolves.toMatchObject({
			lastProcessedSlackTs: null,
			slackHistoryRetryTs: '1700000001.001000',
		});

		await saveTurn(newThreadId, '1700000001.001100');
		await expect(getChatBySlackThread(newThreadId)).resolves.toMatchObject({
			lastProcessedSlackTs: '1700000001.001100',
			slackHistoryRetryTs: null,
		});
	});
});

describe('past chats a user can reuse', () => {
	const projectId = 'past-project';
	const scope = { userId: 'past-me', projectId };
	const everything: PastChatFilters = { keywords: [], excludeChatId: null };

	beforeAll(seedPastChats);

	it.each([
		{ chatId: 'past-own', readable: true },
		{ chatId: 'past-project-share', readable: true },
		{ chatId: 'past-direct-share', readable: true },
		{ chatId: 'past-group-share', readable: true },
		{ chatId: 'past-fork', readable: true },
		{ chatId: 'past-private', readable: false },
		{ chatId: 'past-shared-with-bob', readable: false },
		{ chatId: 'past-deleted', readable: false },
		{ chatId: 'past-other-project', readable: false },
		{ chatId: 'past-quick-question', readable: false },
		{ chatId: 'past-test-run', readable: false },
	])('finds and opens $chatId only when the user may read it ($readable)', async ({ chatId, readable }) => {
		const found = await searchPastChats(scope, everything);

		expect(found.some((chat) => chat.id === chatId)).toBe(readable);
		expect((await getPastChatSummary(chatId, scope)) !== null).toBe(readable);
	});

	it.each([
		{ keywords: ['revenue', 'region'], expected: ['past-own'] },
		{ keywords: ['churn', 'pipeline'], expected: [] },
		{ keywords: ['ENTERPRISE'], expected: ['past-direct-share', 'past-fork', 'past-project-share'] },
		{ keywords: ['january'], expected: ['past-fork'] },
		{ keywords: ['%'], expected: [] },
	])('matches every one of $keywords in titles or messages', async ({ keywords, expected }) => {
		const found = await searchPastChats(scope, { ...everything, keywords });

		expect(found.map((chat) => chat.id).sort()).toEqual([...expected].sort());
	});

	it.each([
		{ filters: { author: 'ALICE@' }, expected: ['past-group-share', 'past-direct-share', 'past-project-share'] },
		{
			filters: { author: 'alice', excludeChatId: 'past-group-share' },
			expected: ['past-direct-share', 'past-project-share'],
		},
	])('narrows the newest-first list with $filters', async ({ filters, expected }) => {
		const found = await searchPastChats(scope, { ...everything, ...filters });

		expect(found.map((chat) => chat.id)).toEqual(expected);
	});

	it('names the author and the share that opens the chat', async () => {
		expect(await getPastChatSummary('past-direct-share', scope)).toMatchObject({
			authorId: 'past-alice',
			authorName: 'Alice',
			shareId: 'past-direct-share-share',
		});
	});

	async function seedPastChats() {
		await import('../../src/services/user-group-availability.service');
		await db.insert(s.user).values([
			{ id: 'past-me', name: 'Me', email: 'past-me@example.com' },
			{ id: 'past-alice', name: 'Alice', email: 'past-alice@example.com' },
			{ id: 'past-bob', name: 'Bob', email: 'past-bob@example.com' },
		]);
		await db.insert(s.project).values([
			{ id: projectId, name: 'Past chats', type: 'local', path: '/tmp/past-chats' },
			{ id: 'past-other', name: 'Other', type: 'local', path: '/tmp/past-chats-other' },
		]);
		await db.insert(s.projectMember).values([
			{ projectId, userId: 'past-me', role: 'user' },
			{ projectId, userId: 'past-alice', role: 'user' },
			{ projectId, userId: 'past-bob', role: 'user' },
			{ projectId: 'past-other', userId: 'past-me', role: 'user' },
		]);
		await db.insert(s.userGroup).values({ id: 'past-group', projectId, name: 'Analysts' });
		await db.insert(s.userGroupMember).values({ groupId: 'past-group', userId: 'past-me' });

		const quickQuestion = { type: 'story_question' as const, id: 'story', title: 'Story', authorName: 'Me' };
		const forkOfPipeline = {
			type: 'chat' as const,
			id: 'past-direct-share-share',
			title: 'Pipeline',
			authorName: 'Alice',
		};
		await db
			.insert(s.chat)
			.values([
				pastChat('past-own', 'past-me', 'Revenue by region', '2026-11-01'),
				pastChat('past-project-share', 'past-alice', 'Churn', '2026-11-10'),
				pastChat('past-direct-share', 'past-alice', 'Pipeline', '2026-11-20'),
				pastChat('past-group-share', 'past-alice', 'Costs', '2026-11-25'),
				{ ...pastChat('past-fork', 'past-me', 'Pipeline', '2026-11-07'), forkMetadata: forkOfPipeline },
				pastChat('past-private', 'past-alice', 'Revenue by region, private', '2026-11-26'),
				pastChat('past-shared-with-bob', 'past-alice', 'Revenue for Bob', '2026-11-26'),
				{ ...pastChat('past-deleted', 'past-me', 'Deleted', '2026-11-26'), deletedAt: new Date('2026-11-27') },
				{ ...pastChat('past-other-project', 'past-me', 'Elsewhere', '2026-11-26'), projectId: 'past-other' },
				{ ...pastChat('past-quick-question', 'past-me', 'Quick', '2026-11-26'), forkMetadata: quickQuestion },
				pastChat('past-test-run', 'past-me', 'Test', '2026-11-26'),
			]);
		await db.insert(s.sharedChat).values([
			{ id: 'past-project-share-share', chatId: 'past-project-share', visibility: 'project' },
			{ id: 'past-direct-share-share', chatId: 'past-direct-share', visibility: 'specific' },
			{ id: 'past-group-share-share', chatId: 'past-group-share', visibility: 'specific' },
			{ id: 'past-shared-with-bob-share', chatId: 'past-shared-with-bob', visibility: 'specific' },
		]);
		await db.insert(s.sharedChatAccess).values([
			{ sharedChatId: 'past-direct-share-share', userId: 'past-me' },
			{ sharedChatId: 'past-shared-with-bob-share', userId: 'past-bob' },
		]);
		await db
			.insert(s.sharedChatGroupAccess)
			.values({ sharedChatId: 'past-group-share-share', groupId: 'past-group' });

		await insertTextMessage('past-own', 'user', 'What was revenue by region last quarter?', 1);
		await insertTextMessage('past-own', 'assistant', 'EMEA led with 4M.', 2);
		await insertTextMessage('past-project-share', 'user', 'Why did churn rise?', 1);
		await insertTextMessage('past-project-share', 'assistant', 'Churn rose in the enterprise segment.', 2);
		await insertTextMessage('past-direct-share', 'user', 'Show the pipeline', 1);
		await insertTextMessage('past-direct-share', 'assistant', 'Most enterprise deals close in Q4.', 2);
		await insertTextMessage('past-direct-share', 'user', 'And by stage?', 3);
		await insertTextMessage('past-fork', 'user', 'Show the pipeline', 1, { isForked: true });
		await insertTextMessage('past-fork', 'assistant', 'Most enterprise deals close in Q4.', 2, { isForked: true });
		await insertTextMessage('past-fork', 'user', 'Which deals slip?', 3);
		await insertTextMessage('past-fork', 'assistant', 'Two deals move to January.', 4);
		await insertTextMessage('past-test-run', 'user', 'Revenue test', 1, { source: 'test' });
	}
});

async function chatsOf(userId: string) {
	const chats = await db
		.select({ id: s.chat.id, lastProcessedSlackTs: s.chat.lastProcessedSlackTs })
		.from(s.chat)
		.where(eq(s.chat.userId, userId));
	return Promise.all(chats.map(async (chat) => ({ ...chat, messages: await getChatMessages(chat.id) })));
}

function pastChat(id: string, userId: string, title: string, updatedAt: string) {
	return { id, userId, projectId: 'past-project', title, updatedAt: new Date(updatedAt) };
}

async function insertTextMessage(
	chatId: string,
	role: 'user' | 'assistant',
	text: string,
	minute: number,
	{ source, isForked }: { source?: 'test'; isForked?: boolean } = {},
) {
	const id = `${chatId}-${minute}`;
	await db
		.insert(s.chatMessage)
		.values({ id, chatId, role, source, isForked, createdAt: new Date(2026, 10, 1, 0, minute) });
	await db.insert(s.messagePart).values({ messageId: id, order: 0, type: 'text', text });
}

function storyPart(toolCallId: string, output: { id: string; story_chat_id?: string }): UIMessagePart {
	return {
		type: 'tool-story',
		toolCallId,
		state: 'output-available',
		input: { action: 'create', title: 'Sales', code: '# Sales' },
		output: { _version: '1', success: true, version: 1, code: '# Sales', title: 'Sales', ...output },
	};
}

function queryRows(part: unknown): unknown[] | undefined {
	return (part as { output?: { data?: unknown[] } } | undefined)?.output?.data;
}

async function seed() {
	await db.insert(s.user).values({ id: USER_ID, name: 'User', email: 'context-hub-user@example.com' });
	await db.insert(s.project).values([
		{ id: PROJECT_ID, name: 'Context Hub', type: 'local', path: '/tmp/context-hub' },
		{ id: OTHER_PROJECT_ID, name: 'Other', type: 'local', path: '/tmp/context-hub-other' },
	]);
	await db.insert(s.projectMember).values([
		{ projectId: PROJECT_ID, userId: USER_ID, role: 'context_admin' },
		{ projectId: OTHER_PROJECT_ID, userId: USER_ID, role: 'context_admin' },
	]);
	await db.insert(s.chat).values([
		{ id: 'regular-chat', userId: USER_ID, projectId: PROJECT_ID, title: 'Revenue' },
		{
			id: 'older-context-chat',
			userId: USER_ID,
			projectId: PROJECT_ID,
			title: 'Context Hub',
			forkMetadata: CONTEXT_EDIT,
			updatedAt: new Date('2026-01-01'),
		},
		{
			id: 'latest-context-chat',
			userId: USER_ID,
			projectId: PROJECT_ID,
			title: 'Context Hub',
			forkMetadata: CONTEXT_EDIT,
			updatedAt: new Date('2026-02-01'),
		},
		{
			id: 'other-project-context-chat',
			userId: USER_ID,
			projectId: OTHER_PROJECT_ID,
			title: 'Context Hub',
			forkMetadata: { ...CONTEXT_EDIT, id: OTHER_PROJECT_ID },
			updatedAt: new Date('2026-03-01'),
		},
	]);
	await db.insert(s.chatMessage).values([
		{ id: 'regular-chat-message', chatId: 'regular-chat', role: 'user', source: 'web' },
		{ id: 'latest-context-chat-message', chatId: 'latest-context-chat', role: 'user', source: 'web' },
	]);
}

function textOf(part: UIMessagePart): string | undefined {
	return part.type === 'text' ? part.text : undefined;
}
