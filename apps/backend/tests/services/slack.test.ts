import { MAX_ATTACHMENTS_PER_MESSAGE } from '@nao/shared/attachments';
import { Message, parseMarkdown } from 'chat';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { conversationsReplies, createChat, getChatBySlackThread, saveImageAttachmentParts, upsertMessage } = vi.hoisted(
	() => ({
		conversationsReplies: vi.fn(),
		createChat: vi.fn(),
		getChatBySlackThread: vi.fn(),
		saveImageAttachmentParts: vi.fn(),
		upsertMessage: vi.fn(),
	}),
);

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
		expect(extractUnseen(false)).toEqual(['1', '2', '3', '4']);
	});

	it('gives what came after nao last posted, other bots included, to a linked chat', () => {
		expect(extractUnseen(true)).toEqual(['3', '4']);
	});
});

function extractUnseen(isChatLinked: boolean): string[] {
	const bot = new ProjectSlackBot(createSlackConfig());
	vi.spyOn(bot['_bot'], 'getAdapter').mockReturnValue({ botUserId: BOT_USER_ID } as never);
	return bot['_extractUnseenMessages'](THREAD, '5', isChatLinked).map((message) => message.ts ?? '');
}

const IMAGE_PART = { type: 'file' as const, mediaType: 'image/png', url: '/i/img-1' };
const HISTORY_IMAGE_PART = { ...IMAGE_PART, url: '/i/img-2' };

describe('ProjectSlackBot user message images', () => {
	beforeEach(() => {
		conversationsReplies.mockReset();
		createChat.mockReset();
		getChatBySlackThread.mockReset();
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
			expect.objectContaining({ slackThreadId: ctx.thread.id }),
			{ text: 'what is in this image?', source: 'slack' },
			[IMAGE_PART],
		);
		expect(ctx.chatId).toBe('chat-1');
	});

	it('stores image parts on an existing Slack chat', async () => {
		getChatBySlackThread.mockResolvedValue({ id: 'chat-1' });
		upsertMessage.mockResolvedValue({ messageId: 'msg-1' });
		const ctx = createContext();

		await new ProjectSlackBot(createSlackConfig())['_saveOrUpdateUserMessage'](ctx, false);

		expect(upsertMessage).toHaveBeenCalledWith({
			role: 'user',
			parts: [{ type: 'text', text: 'what is in this image?' }, IMAGE_PART],
			chatId: 'chat-1',
			senderUserId: 'user-1',
			source: 'slack',
		});
	});

	it('does not save a text-only message when the image cannot be read', async () => {
		saveImageAttachmentParts.mockRejectedValue(new Error('Attachment data is unavailable'));
		const ctx = createContext();

		await expect(new ProjectSlackBot(createSlackConfig())['_saveOrUpdateUserMessage'](ctx, false)).rejects.toThrow(
			'Failed to process image attachment: Attachment data is unavailable',
		);
		expect(ctx.thread.post).toHaveBeenCalledWith(
			'❌ I could not process your image attachment. Attachment data is unavailable',
		);
		expect(createChat).not.toHaveBeenCalled();
		expect(upsertMessage).not.toHaveBeenCalled();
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
		);
	});
});

function createBotWithImageHistory(ctx: ConversationContext): ProjectSlackBot {
	const files = [{ mimetype: 'image/png', url_private: 'https://files.slack.com/files-pri/history.png' }];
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
