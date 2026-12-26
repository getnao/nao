import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('@slack/web-api', () => ({ WebClient: class {} }));
vi.mock('../../src/queries/project.queries', () => ({ getDisplaySettings: vi.fn(async () => ({ dateFormat: null })) }));
vi.mock('../../src/components/generate-chart', () => ({ generateChartImage: vi.fn(() => Buffer.from('png')) }));
vi.mock('../../src/queries/chart-image', () => ({ saveChart: vi.fn(async () => 'chart-1') }));
vi.mock('../../src/queries/story.queries', () => ({
	getStoryById: vi.fn(async (id: string) => ({
		id,
		chatId: 'story-chat',
		format: id.startsWith('custom') ? 'custom' : 'classic',
		slug: 'story-slug',
	})),
}));
vi.mock('../../src/services/custom-story-thumbnail', () => ({
	canShowStoredCustomStoryThumbnail: vi.fn(async () => true),
	getOrRenderCustomStoryThumbnail: vi.fn(async () => ({ image: Buffer.from('stored-preview') })),
	getViewerCustomStoryThumbnail: vi.fn(async () => Buffer.from('custom-preview')),
}));
vi.mock('../../src/utils/story-query-data', () => ({
	withKpiPreviewData: vi.fn(async (stories: object[]) =>
		stories.map((story) => ({
			...story,
			kpiPreviewData: {
				query_revenue: {
					columns: ['revenue'],
					data: [{ revenue: 42 }],
				},
			},
		})),
	),
}));
vi.mock('../../src/utils/slack-story-preview', () => ({
	renderSlackStoryPreview: vi.fn(async (input: { thumbnail?: Buffer }) =>
		Buffer.from(input.thumbnail ? 'custom-preview-png' : 'classic-preview'),
	),
}));
vi.mock('../../src/utils/logger', () => ({
	logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import {
	canShowStoredCustomStoryThumbnail,
	getOrRenderCustomStoryThumbnail,
	getViewerCustomStoryThumbnail,
} from '../../src/services/custom-story-thumbnail';
import { ProjectSlackBot } from '../../src/services/slack';
import type { UIMessagePart } from '../../src/types/chat';
import type { ConversationContext, StreamState } from '../../src/types/messaging-provider';
import { renderSlackStoryPreview } from '../../src/utils/slack-story-preview';
import { withKpiPreviewData } from '../../src/utils/story-query-data';

beforeEach(() => {
	vi.clearAllMocks();
});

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
	Object.assign(bot['_slackClient'], {
		filesUploadV2: vi.fn(async () => ({
			ok: true,
			files: [{ ok: true, files: [{ id: 'F-STORY-PREVIEW' }] }],
		})),
		chat: {
			postMessage: vi.fn(async () => ({ ok: true, ts: '1700000000.000300' })),
		},
	});
	bot['_editConversationCard'] = vi.fn(async () => true);
	bot['_postSlackCard'] = vi.fn(async () => '1700000000.000200');
	bot['_uploadFileToThread'] = vi.fn(async () => {});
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

function storyPart(
	toolCallId: string,
	output: {
		success: boolean;
		storyId?: string;
		title: string;
		action?: 'create' | 'publish';
		format?: 'classic' | 'custom';
		version?: number;
	},
): UIMessagePart {
	return {
		type: 'tool-story',
		toolCallId,
		state: 'output-available',
		input: { action: output.action ?? 'create', title: output.title, code: `# ${output.title}` },
		output: {
			id: 'story-slug',
			version: output.version ?? 1,
			code: `# ${output.title}`,
			title: output.title,
			success: output.success,
			...(output.format ? { format: output.format } : {}),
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
		const postSlackCard = vi.fn(
			async (_ctx: ConversationContext, _children: ConversationContext['blocks']) => '1700000000.000200',
		);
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
		const postSlackCard = vi.fn(
			async (_ctx: ConversationContext, _children: ConversationContext['blocks']) => '1700000000.000200',
		);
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
	it('posts the story preview and link in one message', async () => {
		const bot = createBot();
		const postSlackCard = vi.mocked(bot['_postSlackCard']);
		const filesUploadV2 = vi.mocked(bot['_slackClient'].filesUploadV2);
		const postMessage = vi.mocked(bot['_slackClient'].chat.postMessage);
		postMessage.mockRejectedValueOnce(new Error('invalid_blocks'));
		const state = createState();
		const ctx = createContext();
		ctx.user = { id: 'user-1' } as ConversationContext['user'];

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

		expect(ctx.blocks).toEqual([]);
		expect(postSlackCard).not.toHaveBeenCalled();
		expect(canShowStoredCustomStoryThumbnail).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'database-story-id', chatId: 'story-chat' }),
			'user-1',
		);
		expect(withKpiPreviewData).toHaveBeenCalledWith(
			[
				expect.objectContaining({
					id: 'database-story-id',
					summary: { segments: [{ type: 'text', content: '# Customer Breakdown' }] },
				}),
			],
			expect.any(Function),
		);
		expect(renderSlackStoryPreview).toHaveBeenCalledWith({
			title: 'Customer Breakdown',
			summary: { segments: [{ type: 'text', content: '# Customer Breakdown' }] },
			queryData: {
				query_revenue: {
					columns: ['revenue'],
					data: [{ revenue: 42 }],
				},
			},
			frontendUrl: 'https://nao.example.com/',
		});
		expect(filesUploadV2).toHaveBeenCalledWith({
			filename: 'story-preview.png',
			title: 'Customer Breakdown',
			file: Buffer.from('classic-preview'),
		});
		expect(postMessage).toHaveBeenCalledTimes(2);
		const postedBlocks = (postMessage.mock.calls[0]?.[0] as { blocks?: Record<string, unknown>[] }).blocks;
		expect(postedBlocks?.[0]).toEqual({
			type: 'image',
			slack_file: { id: 'F-STORY-PREVIEW' },
			alt_text: 'Customer Breakdown',
		});
		expect(postedBlocks).toContainEqual(
			expect.objectContaining({
				type: 'actions',
				elements: [
					expect.objectContaining({
						type: 'button',
						url: 'https://nao.example.com/stories/database-story-id',
						text: expect.objectContaining({ text: '📖 View story in nao' }),
					}),
				],
			}),
		);
		expect(state.renderedToolCallIds.has('story-1')).toBe(true);
	});

	it("does not put the owner's KPI values in a restricted editor's preview", async () => {
		vi.mocked(canShowStoredCustomStoryThumbnail).mockResolvedValueOnce(false);
		const bot = createBot();
		const ctx = createContext();
		ctx.user = { id: 'restricted-editor' } as ConversationContext['user'];

		await bot['_handleNewToolResults'](
			[
				storyPart('story-restricted', {
					success: true,
					storyId: 'database-story-id',
					title: 'Customer Breakdown',
				}),
			],
			new Set(),
			createState(),
			ctx,
		);

		expect(withKpiPreviewData).not.toHaveBeenCalled();
		expect(renderSlackStoryPreview).toHaveBeenCalledWith({
			title: 'Customer Breakdown',
			summary: { segments: [{ type: 'text', content: '# Customer Breakdown' }] },
			queryData: null,
			frontendUrl: 'https://nao.example.com/',
		});
	});

	it('keeps the story link when preview rendering fails', async () => {
		vi.mocked(renderSlackStoryPreview).mockRejectedValueOnce(new Error('preview failed'));
		const bot = createBot();
		const postSlackCard = vi.mocked(bot['_postSlackCard']);
		const state = createState();
		const ctx = createContext();

		await bot['_handleNewToolResults'](
			[
				storyPart('story-preview-failed', {
					success: true,
					storyId: 'database-story-id',
					title: 'Customer Breakdown',
				}),
			],
			new Set(),
			state,
			ctx,
		);

		expect(postSlackCard).toHaveBeenCalledWith(
			ctx,
			expect.arrayContaining([expect.objectContaining({ type: 'actions' })]),
		);
		expect(bot['_slackClient'].filesUploadV2).not.toHaveBeenCalled();
		expect(state.renderedToolCallIds.has('story-preview-failed')).toBe(true);
	});

	it('does not render a card when story creation failed', async () => {
		const bot = createBot();
		const postSlackCard = vi.mocked(bot['_postSlackCard']);
		const state = createState();
		const ctx = createContext();

		await bot['_handleNewToolResults'](
			[storyPart('story-failed', { success: false, title: 'Failed Story' })],
			new Set(),
			state,
			ctx,
		);

		expect(ctx.blocks).toEqual([]);
		expect(postSlackCard).not.toHaveBeenCalled();
		expect(state.renderedToolCallIds.has('story-failed')).toBe(false);
	});

	it('uploads the stored thumbnail only after an owner-safe custom story is published', async () => {
		const bot = createBot();
		const filesUploadV2 = vi.mocked(bot['_slackClient'].filesUploadV2);
		const state = createState();
		const ctx = createContext();
		ctx.user = { id: 'user-1' } as ConversationContext['user'];

		await bot['_handleNewToolResults'](
			[
				storyPart('custom-create', {
					success: true,
					storyId: 'custom-story-id',
					title: 'Custom Story',
					action: 'create',
					version: 0,
				}),
				storyPart('custom-publish', {
					success: true,
					storyId: 'custom-story-id',
					title: 'Custom Story',
					action: 'publish',
					version: 1,
				}),
			],
			new Set(),
			state,
			ctx,
		);

		expect(canShowStoredCustomStoryThumbnail).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'custom-story-id', chatId: 'story-chat' }),
			'user-1',
		);
		expect(getOrRenderCustomStoryThumbnail).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'custom-story-id', format: 'custom' }),
			'light',
		);
		expect(getViewerCustomStoryThumbnail).not.toHaveBeenCalled();
		expect(renderSlackStoryPreview).toHaveBeenCalledWith({
			title: 'Custom Story',
			thumbnail: Buffer.from('stored-preview'),
			frontendUrl: 'https://nao.example.com/',
		});
		expect(filesUploadV2).toHaveBeenCalledOnce();
		expect(filesUploadV2).toHaveBeenCalledWith({
			filename: 'story-preview.png',
			title: 'Custom Story',
			file: Buffer.from('custom-preview-png'),
		});
		expect(bot['_slackClient'].chat.postMessage).toHaveBeenCalledOnce();
		expect(bot['_postSlackCard']).not.toHaveBeenCalled();
	});

	it('uploads the viewer-safe thumbnail for a restricted custom story viewer', async () => {
		vi.mocked(canShowStoredCustomStoryThumbnail).mockResolvedValueOnce(false);
		const bot = createBot();
		const ctx = createContext();
		ctx.user = { id: 'user-2' } as ConversationContext['user'];

		await bot['_handleNewToolResults'](
			[
				storyPart('custom-publish', {
					success: true,
					storyId: 'custom-story-id',
					title: 'Custom Story',
					action: 'publish',
					format: 'custom',
					version: 1,
				}),
			],
			new Set(),
			createState(),
			ctx,
		);

		expect(getOrRenderCustomStoryThumbnail).not.toHaveBeenCalled();
		expect(getViewerCustomStoryThumbnail).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'custom-story-id', format: 'custom' }),
			'user-2',
			'light',
		);
		expect(renderSlackStoryPreview).toHaveBeenCalledWith({
			title: 'Custom Story',
			thumbnail: Buffer.from('custom-preview'),
			frontendUrl: 'https://nao.example.com/',
		});
		expect(bot['_slackClient'].filesUploadV2).toHaveBeenCalledWith(
			expect.objectContaining({ file: Buffer.from('custom-preview-png') }),
		);
	});

	it('renders one card per story in each assistant response', async () => {
		const bot = createBot();
		const postMessage = vi.mocked(bot['_slackClient'].chat.postMessage);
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

		expect(postMessage).toHaveBeenCalledTimes(1);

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

		expect(postMessage).toHaveBeenCalledTimes(2);
	});
});
