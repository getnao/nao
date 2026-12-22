import { type Attachment, Message, parseMarkdown } from 'chat';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ProjectSlackBot } from '../../src/services/slack';
import type { ConversationContext } from '../../src/types/messaging-provider';
import { createSlackConfig } from '../helpers/slack-config';

const slackHarness = vi.hoisted(() => ({
	chatPostMessage: vi.fn(),
	chatUpdate: vi.fn(),
	ensureMessagingProviderUser: vi.fn(),
	getAppName: vi.fn(),
	getChatBySlackThread: vi.fn(),
	usersInfo: vi.fn(),
}));

vi.mock('@slack/web-api', () => ({
	WebClient: class {
		users = { info: slackHarness.usersInfo };
		chat = { postMessage: slackHarness.chatPostMessage, update: slackHarness.chatUpdate };
	},
}));

vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/queries/chat.queries', () => ({
	getChatBySlackThread: slackHarness.getChatBySlackThread,
}));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectById: vi.fn().mockResolvedValue({ name: 'Project' }),
}));
vi.mock('../../src/services/branding.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/branding.service')>()),
	getAppName: slackHarness.getAppName,
}));
vi.mock('../../src/services/cloud-billing-access.service', () => ({
	assertProjectCloudBillingAccess: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../src/services/team-member', () => ({
	ensureMessagingProviderUser: slackHarness.ensureMessagingProviderUser,
}));
vi.mock('../../src/utils/keyed-lock', () => ({ claimOnce: vi.fn().mockResolvedValue(true) }));

const config = createSlackConfig({ autoCreateUsersEnabled: true, autoCreateUsersDomains: ['example.com'] });

describe('ProjectSlackBot answering status', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		slackHarness.usersInfo.mockResolvedValue({
			user: { id: 'slack-user', profile: { email: 'user@example.com' } },
		});
		slackHarness.ensureMessagingProviderUser.mockResolvedValue({ id: 'user-1' });
		slackHarness.chatPostMessage.mockResolvedValue({ ok: true, ts: '1700000000.000200' });
		slackHarness.chatUpdate.mockResolvedValue({ ok: true });
		slackHarness.getChatBySlackThread.mockRejectedValue(new Error('stop after placeholder'));
	});

	it.each([
		['Acme Analytics', '✨ Acme Analytics is answering...'],
		['nao', '✨ nao is answering...'],
	])('shows "%s" in the placeholder card', async (appName, expectedStatus) => {
		slackHarness.getAppName.mockResolvedValue(appName);
		const bot = new ProjectSlackBot(config);
		const { thread, userMessage } = createSlackMessage();

		await bot['_handleWorkFlow'](thread, userMessage, { fetchUnseenMessages: false });

		const placeholder = slackHarness.chatPostMessage.mock.calls[0][0];
		expect(placeholder.text).toBe(expectedStatus);
		expect(JSON.stringify(placeholder.blocks)).toContain(expectedStatus);
	});

	it.each([true, false])('reports a failed image download once (card edit succeeds: %s)', async (canEdit) => {
		slackHarness.getAppName.mockResolvedValue('nao');
		if (!canEdit) {
			slackHarness.chatUpdate.mockResolvedValueOnce({ ok: false, error: 'message_not_found' });
		}
		const { thread, userMessage, post } = createSlackMessage([
			{
				type: 'image',
				mimeType: 'image/png',
				fetchData: async () => {
					throw new Error('Slack denied the download');
				},
			},
		]);

		await new ProjectSlackBot(config)['_handleWorkFlow'](thread, userMessage, { fetchUnseenMessages: false });

		const error = expect.stringContaining('Failed to process image attachment: Slack denied the download');
		expect(slackHarness.chatUpdate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: error }));
		if (canEdit) {
			expect(post).not.toHaveBeenCalled();
		} else {
			expect(post).toHaveBeenCalledExactlyOnceWith(error);
		}
	});
});

function createSlackMessage(attachments: Attachment[] = []) {
	const threadId = 'slack:C123:1700000000.000100';
	const post = vi.fn();
	const thread = { id: threadId, post } as unknown as ConversationContext['thread'];
	const userMessage = new Message({
		id: '1700000000.000100',
		threadId,
		text: 'question',
		formatted: parseMarkdown('question'),
		raw: {},
		author: { userId: 'slack-user', userName: 'user', fullName: 'User', isBot: false, isMe: false },
		metadata: { dateSent: new Date(), edited: false },
		attachments,
	});
	return { thread, userMessage, post };
}
