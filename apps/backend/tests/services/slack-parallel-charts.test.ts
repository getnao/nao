import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('@slack/web-api', () => ({ WebClient: class {} }));
vi.mock('../../src/queries/project.queries', () => ({ getDisplaySettings: vi.fn(async () => ({ dateFormat: null })) }));
vi.mock('../../src/components/generate-chart', () => ({ generateChartImage: vi.fn(() => Buffer.from('png')) }));
vi.mock('../../src/queries/chart-image', () => ({ saveChart: vi.fn(async () => 'chart-1') }));
vi.mock('../../src/utils/logger', () => ({
	logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { ProjectSlackBot } from '../../src/services/slack';
import type { UIMessagePart } from '../../src/types/chat';
import type { ConversationContext, StreamState } from '../../src/types/messaging-provider';

function createBot(): ProjectSlackBot {
	const bot = new ProjectSlackBot({
		projectId: 'project-1',
		botToken: 'xoxb-test',
		signingSecret: 'secret',
		redirectUrl: 'https://nao.example.com/',
		autoCreateUsersEnabled: false,
		autoCreateUsersDomains: [],
		transportMode: 'socket',
		appToken: 'xapp-test',
		replyMode: 'thread',
		dmScopeMissing: false,
		dmThreadsEnabled: false,
	});
	bot['_editConversationCard'] = vi.fn(async () => true);
	return bot;
}

function createState(): StreamState {
	return {
		renderedToolCallIds: new Set(),
		sqlOutputs: new Map(),
		lastUpdateAt: 0,
		toolGroup: new Map(),
		toolGroupBlockIndex: -1,
	};
}

function createContext(): ConversationContext {
	return {
		thread: { id: 'slack:C123:1700000000.000100' } as ConversationContext['thread'],
		userMessage: {} as ConversationContext['userMessage'],
		user: null,
		chatId: 'chat-1',
		convMessage: null,
		blocks: [],
		textBlockIndex: -1,
		textBlockCount: 0,
		isNewChat: false,
		modelId: undefined,
		timezone: undefined,
	};
}

function queryPart(toolCallId: string, queryId: string, data: Record<string, unknown>[]): UIMessagePart {
	return {
		type: 'tool-execute_semantic_query',
		toolCallId,
		state: 'output-available',
		input: { name: queryId },
		output: { id: queryId, data },
	} as unknown as UIMessagePart;
}

function chartPart(toolCallId: string, state: 'input-available' | 'output-available', input: object): UIMessagePart {
	return {
		type: 'tool-display_chart',
		toolCallId,
		state,
		input,
		...(state === 'output-available' ? { output: { success: true } } : {}),
	} as unknown as UIMessagePart;
}

function storyPart(toolCallId: string, output: { success: boolean; storyId?: string; title: string }): UIMessagePart {
	return {
		type: 'tool-story',
		toolCallId,
		state: 'output-available',
		input: { action: 'create', title: output.title, code: `# ${output.title}` },
		output: {
			id: 'story-slug',
			version: 1,
			code: `# ${output.title}`,
			title: output.title,
			success: output.success,
			...(output.storyId ? { story_id: output.storyId } : {}),
		},
	} as unknown as UIMessagePart;
}

const queries = [
	queryPart('q1', 'query_month', [
		{ month: 'jan', orders: 3 },
		{ month: 'feb', orders: 5 },
	]),
	queryPart('q2', 'query_status', [
		{ status: 'completed', orders: 6 },
		{ status: 'returned', orders: 2 },
	]),
];
const lineChart = {
	query_id: 'query_month',
	chart_type: 'line',
	title: 'Orders Over Time',
	x_axis_key: 'month',
	x_axis_type: 'category',
	series: [{ data_key: 'orders' }],
};
const pieChart = {
	query_id: 'query_status',
	chart_type: 'pie',
	title: 'Orders by Status',
	x_axis_key: 'status',
	x_axis_type: 'category',
	series: [{ data_key: 'orders' }],
};
const table = {
	query_id: 'query_status',
	chart_type: 'table',
	title: 'Orders by Status',
};

describe('ProjectSlackBot parallel tool results', () => {
	it('renders every chart when parallel calls finish while a sibling is still the last part', async () => {
		const bot = createBot();
		const state = createState();
		const ctx = createContext();
		const handled = new Set<string>();
		const handle = (parts: UIMessagePart[]) => bot['_handleNewToolResults'](parts, handled, state, ctx);

		await handle([
			...queries,
			chartPart('c1', 'output-available', lineChart),
			chartPart('c2', 'input-available', pieChart),
		]);
		await handle([
			...queries,
			chartPart('c1', 'output-available', lineChart),
			chartPart('c2', 'output-available', pieChart),
		]);

		expect(ctx.blocks.map((block) => block.type === 'chart' && block.title)).toEqual([
			'Orders Over Time',
			'Orders by Status',
		]);
	});

	it('handles each tool result once across stream snapshots', async () => {
		const bot = createBot();
		const state = createState();
		const ctx = createContext();
		const handled = new Set<string>();
		const parts = [...queries, chartPart('c1', 'output-available', lineChart)];

		await bot['_handleNewToolResults'](parts, handled, state, ctx);
		await bot['_handleNewToolResults'](parts, handled, state, ctx);

		expect(ctx.blocks).toHaveLength(1);
	});
});

describe('ProjectSlackBot native chart delivery', () => {
	it('sends the PNG instead when Slack does not take the native chart', async () => {
		const bot = createBot();
		bot['_editConversationCard'] = vi.fn(async () => false);
		const uploadChartImage = vi.fn(async () => {});
		bot['_uploadChartImageFile'] = uploadChartImage;
		const state = createState();
		const ctx = createContext();

		await bot['_handleNewToolResults'](
			[...queries, chartPart('c1', 'output-available', lineChart)],
			new Set(),
			state,
			ctx,
		);

		expect(ctx.blocks.some((block) => block.type === 'chart')).toBe(false);
		expect(uploadChartImage).toHaveBeenCalledTimes(1);
		expect(state.renderedToolCallIds.has('c1')).toBe(true);
	});

	it('skips the native chart once Slack has rejected the answer payload', async () => {
		const bot = createBot();
		const editCard = vi.fn(async () => true);
		bot['_editConversationCard'] = editCard;
		bot['_uploadChartImageFile'] = vi.fn(async () => {});
		const ctx = createContext();
		bot['_getSlackStreamState'](ctx).payloadRejected = true;

		await bot['_handleNewToolResults'](
			[...queries, chartPart('c1', 'output-available', lineChart)],
			new Set(),
			createState(),
			ctx,
		);

		expect(ctx.blocks.some((block) => block.type === 'chart')).toBe(false);
		expect(bot['_uploadChartImageFile']).toHaveBeenCalledTimes(1);
	});
});

describe('ProjectSlackBot native table delivery', () => {
	it('posts display_chart table results as a separate Slack card', async () => {
		const bot = createBot();
		const postSlackCard = vi.fn(async () => '1700000000.000200');
		bot['_postSlackCard'] = postSlackCard;
		const state = createState();
		const ctx = createContext();

		await bot['_handleNewToolResults'](
			[queries[1], chartPart('t1', 'output-available', table)],
			new Set(),
			state,
			ctx,
		);

		expect(postSlackCard).toHaveBeenCalledOnce();
		expect(postSlackCard.mock.calls[0][0]).toBe(ctx);
		expect(postSlackCard.mock.calls[0][1]).toEqual([
			expect.objectContaining({ type: 'text', content: '*Orders by Status*' }),
			expect.objectContaining({
				type: 'table',
				headers: ['status', 'orders'],
				rows: [
					['completed', '6'],
					['returned', '2'],
				],
			}),
		]);
		expect(state.renderedToolCallIds.has('t1')).toBe(true);
	});

	it('posts an explicit message when the query returned no tabular data', async () => {
		const bot = createBot();
		const postSlackCard = vi.fn(async () => '1700000000.000200');
		bot['_postSlackCard'] = postSlackCard;
		const state = createState();
		const ctx = createContext();

		await bot['_handleNewToolResults'](
			[
				queryPart('q-empty', 'query_empty', []),
				chartPart('t-empty', 'output-available', {
					query_id: 'query_empty',
					chart_type: 'table',
					title: 'Empty results',
				}),
			],
			new Set(),
			state,
			ctx,
		);

		expect(postSlackCard.mock.calls[0][1]).toEqual([
			expect.objectContaining({
				type: 'text',
				content: '*Empty results*\n\n_No tabular data returned._',
			}),
		]);
		expect(state.renderedToolCallIds.has('t-empty')).toBe(true);
	});
});

describe('ProjectSlackBot story delivery', () => {
	it('adds a link to a successfully created story', async () => {
		const bot = createBot();
		const editConversationCard = vi.fn(async () => true);
		bot['_editConversationCard'] = editConversationCard;
		const state = createState();
		const ctx = createContext();

		await bot['_handleNewToolResults'](
			[
				storyPart('story-1', {
					success: true,
					storyId: 'database-story-id',
					title: 'Customer Breakdown',
				}),
			],
			new Set(),
			state,
			ctx,
		);

		expect(ctx.blocks).toEqual([
			expect.objectContaining({ type: 'text', content: '*Customer Breakdown*' }),
			expect.objectContaining({
				type: 'actions',
				children: [
					expect.objectContaining({
						type: 'link-button',
						url: 'https://nao.example.com/stories/database-story-id',
						label: 'View story in nao',
					}),
				],
			}),
		]);
		expect(editConversationCard).toHaveBeenCalledWith(ctx, ctx.blocks);
		expect(state.renderedToolCallIds.has('story-1')).toBe(true);
	});

	it('does not render a card when story creation failed', async () => {
		const bot = createBot();
		const editConversationCard = vi.fn(async () => true);
		bot['_editConversationCard'] = editConversationCard;
		const state = createState();
		const ctx = createContext();

		await bot['_handleNewToolResults'](
			[storyPart('story-failed', { success: false, title: 'Failed Story' })],
			new Set(),
			state,
			ctx,
		);

		expect(ctx.blocks).toEqual([]);
		expect(editConversationCard).not.toHaveBeenCalled();
		expect(state.renderedToolCallIds.has('story-failed')).toBe(false);
	});

	it('renders one card per story in each assistant response', async () => {
		const bot = createBot();
		const editConversationCard = vi.fn(async () => true);
		bot['_editConversationCard'] = editConversationCard;
		const firstState = createState();
		const firstContext = createContext();

		await bot['_handleNewToolResults'](
			[
				storyPart('story-create', {
					success: true,
					storyId: 'database-story-id',
					title: 'Customer Breakdown',
				}),
				storyPart('story-publish', {
					success: true,
					storyId: 'database-story-id',
					title: 'Customer Breakdown',
				}),
			],
			new Set(),
			firstState,
			firstContext,
		);

		expect(firstContext.blocks.filter((block) => block.type === 'actions')).toHaveLength(1);
		expect(editConversationCard).toHaveBeenCalledTimes(1);

		const secondContext = createContext();
		await bot['_handleNewToolResults'](
			[
				storyPart('story-update', {
					success: true,
					storyId: 'database-story-id',
					title: 'Customer Breakdown',
				}),
			],
			new Set(),
			createState(),
			secondContext,
		);

		expect(secondContext.blocks.filter((block) => block.type === 'actions')).toHaveLength(1);
		expect(editConversationCard).toHaveBeenCalledTimes(2);
	});
});
