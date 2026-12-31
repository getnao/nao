import { MAX_ATTACHMENTS_PER_MESSAGE, MAX_IMAGE_SIZE_MB } from '@nao/shared/attachments';
import { Message, parseMarkdown } from 'chat';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
	conversationsReplies,
	createChat,
	getChatBySlackThread,
	getFirstSavedSlackTsForLegacyChat,
	getSavedSlackMessageKeys,
	saveImageAttachmentParts,
	upsertMessage,
} = vi.hoisted(() => ({
	conversationsReplies: vi.fn(),
	createChat: vi.fn(),
	getChatBySlackThread: vi.fn(),
	getFirstSavedSlackTsForLegacyChat: vi.fn(),
	getSavedSlackMessageKeys: vi.fn(),
	saveImageAttachmentParts: vi.fn(),
	upsertMessage: vi.fn(),
}));

vi.mock('@slack/web-api', () => ({
	WebClient: class {
		conversations = { replies: conversationsReplies };
		users = { info: async () => ({ user: { real_name: 'Alice' } }) };
	},
}));
vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/queries/chat.queries', () => ({
	createChat,
	getChatBySlackThread,
	getFirstSavedSlackTsForLegacyChat,
	getSavedSlackMessageKeys,
	upsertMessage,
}));
vi.mock('../../src/utils/messaging-image-attachments', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/utils/messaging-image-attachments')>()),
	saveImageAttachmentParts,
}));

import { ProjectSlackBot } from '../../src/services/slack';
import type { ConversationContext } from '../../src/types/messaging-provider';
import { createSlackConfig } from '../helpers/slack-config';

const BOT_USER_ID = 'U_NAO';
const THREAD = [
	{ ts: '1', user: BOT_USER_ID, bot_id: 'B_NAO', text: 'Weekly revenue report, details in thread' },
	{ ts: '2', user: BOT_USER_ID, bot_id: 'B_NAO', text: 'Revenue is down 12%' },
	{ ts: '3', user: 'U_ALICE', text: 'Why is EMEA down?' },
	{ ts: '4', bot_id: 'B_OTHER', bot_profile: { name: 'Alerts' }, text: 'EMEA pipeline delayed' },
	{ ts: '5', user: 'U_BOB', text: '@nao break it down by country' },
];

describe('ProjectSlackBot unseen thread messages', () => {
	it('gives the whole thread, bot messages included, to a chat not yet linked to it', () => {
		expect(extractUnseen(null)).toEqual(['1', '2', '3', '4']);
	});

	it('falls back to the last bot post for a linked chat without a cursor', () => {
		expect(extractUnseen({ lastProcessedSlackTs: null, slackHistoryRetryTs: null })).toEqual(['3', '4']);
	});
});

function extractUnseen(existingChat: Parameters<ProjectSlackBot['_extractUnseenMessages']>[2]) {
	const bot = new ProjectSlackBot(createSlackConfig());
	vi.spyOn(bot['_bot'], 'getAdapter').mockReturnValue({ botUserId: BOT_USER_ID } as never);
	return bot['_extractUnseenMessages'](THREAD, '5', existingChat)?.map((message) => message.ts);
}

const IMAGE_PART = { type: 'file' as const, mediaType: 'image/png', url: '/i/img-1' };
const HISTORY_IMAGE_PART = { ...IMAGE_PART, url: '/i/img-2' };
const SLACK_IMAGE_FILE = { mimetype: 'image/png', url_private: 'https://files.slack.com/files-pri/history.png' };

describe('ProjectSlackBot user message images', () => {
	beforeEach(() => {
		conversationsReplies.mockReset();
		createChat.mockReset();
		getChatBySlackThread.mockReset();
		getFirstSavedSlackTsForLegacyChat.mockReset().mockResolvedValue(null);
		getSavedSlackMessageKeys.mockReset().mockResolvedValue(new Set<string>());
		saveImageAttachmentParts.mockReset();
		upsertMessage.mockReset();
		saveImageAttachmentParts.mockResolvedValue([IMAGE_PART]);
	});

	it('stores image parts on a new Slack chat', async () => {
		getChatBySlackThread.mockResolvedValue(null);
		createChat.mockResolvedValue([{ id: 'chat-1' }]);
		const ctx = createContext();

		await new ProjectSlackBot(createSlackConfig())['_saveOrUpdateUserMessage'](ctx, false);

		expect(saveImageAttachmentParts).toHaveBeenCalledWith(ctx.userMessage);
		expect(createChat).toHaveBeenCalledWith(
			expect.objectContaining({ slackThreadId: ctx.thread.id, lastProcessedSlackTs: ctx.userMessage.id }),
			{
				text: 'what is in this image?',
				source: 'slack',
				slackMessageKey: `${ctx.thread.id}:${ctx.userMessage.id}`,
			},
			[IMAGE_PART],
		);
		expect(ctx.chatId).toBe('chat-1');
	});

	it('stores image parts on an existing Slack chat', async () => {
		getChatBySlackThread.mockResolvedValue({ id: 'chat-1' });
		upsertMessage.mockResolvedValue({ messageId: 'msg-1' });
		const ctx = createContext();

		await new ProjectSlackBot(createSlackConfig())['_saveOrUpdateUserMessage'](ctx, false);

		expect(upsertMessage).toHaveBeenCalledWith(
			{
				role: 'user',
				parts: [{ type: 'text', text: 'what is in this image?' }, IMAGE_PART],
				chatId: 'chat-1',
				senderUserId: 'user-1',
				source: 'slack',
				slackMessageKey: `${ctx.thread.id}:${ctx.userMessage.id}`,
			},
			{ slackCursor: { threadId: ctx.thread.id, messageTs: ctx.userMessage.id } },
		);
	});

	it('does not save a text-only message when the image cannot be read', async () => {
		saveImageAttachmentParts.mockRejectedValue(new Error('Attachment data is unavailable'));
		const ctx = createContext();

		await expect(new ProjectSlackBot(createSlackConfig())['_saveOrUpdateUserMessage'](ctx, false)).rejects.toThrow(
			'Failed to process image attachment: Attachment data is unavailable',
		);
		expect(ctx.thread.post).not.toHaveBeenCalled();
		expect(createChat).not.toHaveBeenCalled();
		expect(upsertMessage).not.toHaveBeenCalled();
	});

	it.each(['failed', 'missing current message', 'no earlier messages'] as const)(
		'updates the history checkpoint appropriately when the fetch has %s',
		async (result) => {
			const ctx = createContext();
			getChatBySlackThread.mockResolvedValue({
				id: 'chat-1',
				lastProcessedSlackTs: '1700000000.000100',
				slackHistoryRetryTs: null,
			});
			if (result === 'failed') {
				conversationsReplies.mockRejectedValueOnce(new Error('Slack unavailable'));
			} else {
				conversationsReplies.mockResolvedValueOnce({
					messages: [{ ts: result === 'no earlier messages' ? ctx.userMessage.id : '1700000000.000100' }],
				});
			}

			await new ProjectSlackBot(createSlackConfig())['_saveOrUpdateUserMessage'](ctx, true);

			expect(upsertMessage).toHaveBeenCalledWith(
				expect.objectContaining({ parts: [{ type: 'text', text: ctx.userMessage.text }, IMAGE_PART] }),
				{
					slackCursor: {
						threadId: ctx.thread.id,
						messageTs: ctx.userMessage.id,
						...(result !== 'no earlier messages' && { historyFailed: true }),
					},
				},
			);
		},
	);

	it('marks a failed first history fetch for retry without initializing the checkpoint', async () => {
		const ctx = createContext();
		getChatBySlackThread.mockResolvedValue(null);
		createChat.mockResolvedValue([{ id: 'chat-1' }]);
		conversationsReplies.mockRejectedValueOnce(new Error('Slack unavailable'));

		await new ProjectSlackBot(createSlackConfig())['_saveOrUpdateUserMessage'](ctx, true);

		expect(createChat).toHaveBeenCalledWith(
			expect.objectContaining({ lastProcessedSlackTs: null, slackHistoryRetryTs: ctx.userMessage.id }),
			{ text: ctx.userMessage.text, source: 'slack', slackMessageKey: `${ctx.thread.id}:${ctx.userMessage.id}` },
			[IMAGE_PART],
		);
	});

	it.each([true, false])('keeps image-only thread history (download succeeds: %s)', async (downloadSucceeds) => {
		getChatBySlackThread.mockResolvedValue(null);
		createChat.mockResolvedValue([{ id: 'chat-1' }]);
		saveImageAttachmentParts.mockResolvedValueOnce([IMAGE_PART]);
		if (downloadSucceeds) {
			saveImageAttachmentParts.mockResolvedValueOnce([HISTORY_IMAGE_PART]);
		} else {
			saveImageAttachmentParts.mockRejectedValueOnce(new Error('File is unavailable'));
		}
		const ctx = createContext();
		const bot = createBotWithImageHistory(ctx);

		await bot['_saveOrUpdateUserMessage'](ctx, true);

		expect(saveImageAttachmentParts).toHaveBeenCalledTimes(2);
		expect(saveImageAttachmentParts).toHaveBeenNthCalledWith(2, {
			attachments: [expect.objectContaining({ type: 'image', fetchData: expect.any(Function) })],
		});
		const imageNote = downloadSucceeds ? '[Attached images: 1]' : '[Images not included: 1]';
		expect(createChat).toHaveBeenCalledWith(
			expect.objectContaining({ slackThreadId: ctx.thread.id }),
			{
				text: `[Previous messages in this Slack thread]\nAlice: ${imageNote}\n\n[Your message]\n${ctx.userMessage.text}`,
				source: 'slack',
				slackMessageKey: `${ctx.thread.id}:${ctx.userMessage.id}`,
			},
			downloadSucceeds ? [HISTORY_IMAGE_PART, IMAGE_PART] : [IMAGE_PART],
		);
	});

	it('reserves the attachment limit for images on the current message first', async () => {
		const currentImages = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE }, (_, index) => ({
			...IMAGE_PART,
			url: `/i/current-${index}`,
		}));
		getChatBySlackThread.mockResolvedValue({ id: 'chat-1' });
		saveImageAttachmentParts.mockResolvedValueOnce(currentImages);
		const ctx = createContext();

		await createBotWithImageHistory(ctx)['_saveOrUpdateUserMessage'](ctx, true);

		expect(saveImageAttachmentParts).toHaveBeenCalledOnce();
		expect(upsertMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				parts: [{ type: 'text', text: expect.stringContaining('[Images not included: 1]') }, ...currentImages],
			}),
			expect.anything(),
		);
	});

	it.each([
		{ failedDownloads: 1, includesOlderImage: true },
		{ failedDownloads: MAX_ATTACHMENTS_PER_MESSAGE, includesOlderImage: false },
	])(
		'falls back to older images only within the download cap ($failedDownloads failures)',
		async ({ failedDownloads, includesOlderImage }) => {
			const currentImages = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE - 1 }, () => IMAGE_PART);
			saveImageAttachmentParts.mockResolvedValueOnce(currentImages);
			const unreadableFiles = Array.from({ length: failedDownloads }, (_, index) => ({
				...SLACK_IMAGE_FILE,
				url_private: `https://files.slack.com/files-pri/unavailable-${index}.png`,
			}));
			saveImageAttachmentParts.mockImplementation(async ({ attachments }: Pick<Message, 'attachments'>) => {
				if (attachments[0]?.url === SLACK_IMAGE_FILE.url_private) {
					return [HISTORY_IMAGE_PART];
				}
				throw new Error('File is unavailable');
			});
			getChatBySlackThread.mockResolvedValue({ id: 'chat-1', lastProcessedSlackTs: null });
			const ctx = createContext();
			conversationsReplies.mockResolvedValue({
				messages: [
					{ ts: '1700000000.000100', user: 'U_ALICE', files: [SLACK_IMAGE_FILE] },
					{
						ts: '1700000000.000150',
						user: 'U_ALICE',
						files: [
							{ ...SLACK_IMAGE_FILE, mimetype: 'image/svg+xml' },
							{ ...SLACK_IMAGE_FILE, size: MAX_IMAGE_SIZE_MB * 1024 * 1024 + 1 },
							{ ...SLACK_IMAGE_FILE, url_private: undefined },
							...unreadableFiles,
						],
					},
					{ ts: ctx.userMessage.id, user: 'U_ALICE', text: ctx.userMessage.text },
				],
			});

			await new ProjectSlackBot(createSlackConfig())['_saveOrUpdateUserMessage'](ctx, true);

			const attemptedFiles = includesOlderImage ? [...unreadableFiles, SLACK_IMAGE_FILE] : unreadableFiles;
			expect(saveImageAttachmentParts.mock.calls.slice(1)).toEqual(
				attemptedFiles.map(({ url_private }) => [
					{ attachments: [expect.objectContaining({ url: url_private })] },
				]),
			);
			expect(upsertMessage).toHaveBeenCalledWith(
				expect.objectContaining({
					parts: [
						{
							type: 'text',
							text: expect.stringContaining(`[Images not included: ${3 + failedDownloads}]`),
						},
						...(includesOlderImage ? [HISTORY_IMAGE_PART] : []),
						...currentImages,
					],
				}),
				expect.anything(),
			);
		},
	);

	it.each([
		{ lastProcessedSlackTs: '1700000000.000100', slackHistoryRetryTs: null },
		{ lastProcessedSlackTs: '1700000000.000100', slackHistoryRetryTs: '1700000000.000125' },
		{ lastProcessedSlackTs: null, slackHistoryRetryTs: '1700000000.000125' },
	])(
		'recovers an earlier screenshot without re-importing saved turns ($lastProcessedSlackTs, $slackHistoryRetryTs)',
		async (checkpoint) => {
			const ctx = createContext();
			const bot = new ProjectSlackBot(createSlackConfig());
			vi.spyOn(bot['_bot'].getAdapter('slack'), 'botUserId', 'get').mockReturnValue(BOT_USER_ID);
			getChatBySlackThread.mockResolvedValue({ id: 'chat-1', ...checkpoint });
			const missedScreenshotTs = '1700000000.000120';
			const earlierSavedTs = '1700000000.000123';
			const savedMessageTimestamps = checkpoint.slackHistoryRetryTs
				? [earlierSavedTs, checkpoint.slackHistoryRetryTs]
				: [];
			getSavedSlackMessageKeys.mockResolvedValue(new Set([`${ctx.thread.id}:${earlierSavedTs}`]));
			const alreadySavedFiles = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE }, (_, index) => ({
				...SLACK_IMAGE_FILE,
				url_private: `https://files.slack.com/files-pri/already-saved-${index}.png`,
			}));
			ctx.userMessage.attachments = [];
			saveImageAttachmentParts
				.mockResolvedValueOnce([])
				.mockImplementation(async ({ attachments }) =>
					attachments[0]?.url === SLACK_IMAGE_FILE.url_private ? [HISTORY_IMAGE_PART] : [IMAGE_PART],
				);
			conversationsReplies.mockResolvedValue({
				messages: [
					{ ts: '1700000000.000100', user: BOT_USER_ID, text: 'Previous answer' },
					{ ts: '1700000000.000110', user: BOT_USER_ID, text: 'nao is answering' },
					{ ts: missedScreenshotTs, user: 'U_ALICE', files: [SLACK_IMAGE_FILE] },
					...savedMessageTimestamps.map((ts) => ({ ts, user: 'U_ALICE', files: alreadySavedFiles })),
					{ ts: '1700000000.000130', user: BOT_USER_ID, text: 'Feedback and chat link' },
					{ ts: ctx.userMessage.id, user: 'U_ALICE', text: ctx.userMessage.text },
				],
			});

			await bot['_saveOrUpdateUserMessage'](ctx, !checkpoint.slackHistoryRetryTs);

			if (checkpoint.slackHistoryRetryTs) {
				expect(getSavedSlackMessageKeys).toHaveBeenCalledWith('chat-1', [
					`${ctx.thread.id}:${missedScreenshotTs}`,
					`${ctx.thread.id}:${earlierSavedTs}`,
				]);
			}
			expect(saveImageAttachmentParts).toHaveBeenCalledTimes(2);
			expect(upsertMessage).toHaveBeenCalledWith(
				expect.objectContaining({
					parts: [
						{
							type: 'text',
							text: `[Previous messages in this Slack thread]\nAlice: [Attached images: 1]\n\n[Your message]\n${ctx.userMessage.text}`,
						},
						HISTORY_IMAGE_PART,
					],
				}),
				{ slackCursor: { threadId: ctx.thread.id, messageTs: ctx.userMessage.id } },
			);
		},
	);

	it('recovers screenshots after the last pre-upgrade reply, even after multiple failed fetches', async () => {
		const ctx = createContext();
		ctx.userMessage.attachments = [];
		const bot = new ProjectSlackBot(createSlackConfig());
		vi.spyOn(bot['_bot'].getAdapter('slack'), 'botUserId', 'get').mockReturnValue(BOT_USER_ID);
		const latestFailedTs = '1700000000.000150';
		getChatBySlackThread.mockResolvedValue({
			id: 'chat-1',
			lastProcessedSlackTs: null,
			slackHistoryRetryTs: latestFailedTs,
		});
		getFirstSavedSlackTsForLegacyChat.mockResolvedValue('1700000000.000125');
		const oldFiles = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE }, (_, index) => ({
			...SLACK_IMAGE_FILE,
			url_private: `https://files.slack.com/files-pri/old-${index}.png`,
		}));
		conversationsReplies.mockResolvedValue({
			messages: [
				{ ts: '1700000000.000100', user: 'U_ALICE', files: oldFiles, text: 'Old Slack question' },
				{ ts: '1700000000.000110', user: BOT_USER_ID, text: 'Pre-upgrade answer' },
				{ ts: '1700000000.000120', user: 'U_ALICE', files: [SLACK_IMAGE_FILE] },
				{ ts: '1700000000.000130', user: BOT_USER_ID, text: 'Answer after the first failed fetch' },
				{ ts: latestFailedTs, user: 'U_ALICE', text: 'Second saved question' },
				{ ts: ctx.userMessage.id, user: 'U_ALICE', text: ctx.userMessage.text },
			],
		});
		saveImageAttachmentParts.mockResolvedValueOnce([]).mockResolvedValue([HISTORY_IMAGE_PART]);

		await bot['_saveOrUpdateUserMessage'](ctx, false);

		expect(saveImageAttachmentParts).toHaveBeenCalledTimes(2);
		expect(upsertMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				parts: [
					{
						type: 'text',
						text: `[Previous messages in this Slack thread]\nAlice: [Attached images: 1]\n\n[Your message]\n${ctx.userMessage.text}`,
					},
					HISTORY_IMAGE_PART,
				],
			}),
			{ slackCursor: { threadId: ctx.thread.id, messageTs: ctx.userMessage.id } },
		);
	});
});

function createBotWithImageHistory(ctx: ConversationContext): ProjectSlackBot {
	const files = [SLACK_IMAGE_FILE];
	conversationsReplies.mockResolvedValue({
		messages: [
			{ ts: '1700000000.000100', user: 'U_ALICE', files },
			{ ts: ctx.userMessage.id, user: 'U_ALICE', files },
			{ ts: '1700000000.000300', user: 'U_ALICE', files },
		],
	});
	return new ProjectSlackBot(createSlackConfig());
}

function createContext(): ConversationContext {
	return {
		thread: { id: 'slack:C123:1700000000.000100', post: vi.fn() } as unknown as ConversationContext['thread'],
		userMessage: new Message({
			id: '1700000000.000200',
			threadId: 'slack:C123:1700000000.000100',
			text: 'what is in this image?',
			formatted: parseMarkdown('what is in this image?'),
			raw: {},
			author: {
				userId: 'U_ALICE',
				userName: 'alice',
				fullName: 'Alice',
				isBot: false,
				isMe: false,
			},
			metadata: { dateSent: new Date(), edited: false },
			attachments: [{ type: 'image', mimeType: 'image/png' }],
		}),
		user: { id: 'user-1' } as ConversationContext['user'],
		chatId: '',
		convMessage: null,
		blocks: [],
		textBlockIndex: -1,
		textBlockCount: 0,
		isNewChat: false,
		modelId: undefined,
		timezone: undefined,
	};
}
