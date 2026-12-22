import { createHmac } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ProjectSlackBot } from '../../src/services/slack';
import { createSlackConfig } from '../helpers/slack-config';

const slackHarness = vi.hoisted(() => ({
	authTest: vi.fn(),
	chatPostMessage: vi.fn(),
	conversationsReplies: vi.fn(),
	getChatBySlackThread: vi.fn(),
	slackUsersInfo: vi.fn(),
	startedWorkflows: vi.fn(),
	validateUserAccess: vi.fn(),
	sharedClaims: new Set<string>(),
	savedMessageTexts: [] as string[],
}));

vi.mock('@slack/web-api', async (importOriginal) => ({
	...(await importOriginal<typeof import('@slack/web-api')>()),
	WebClient: class {
		chat = { postMessage: slackHarness.chatPostMessage };
		conversations = { replies: slackHarness.conversationsReplies };
		users = { info: slackHarness.slackUsersInfo };
	},
}));
vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/queries/chat.queries', () => ({
	getChat: vi.fn().mockResolvedValue([{ id: 'chat-1', messages: [] }]),
	getChatBySlackThread: slackHarness.getChatBySlackThread,
}));
vi.mock('../../src/services/cloud-billing-access.service', () => ({
	assertProjectCloudBillingAccess: slackHarness.startedWorkflows,
}));
vi.mock('../../src/services/branding.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/branding.service')>()),
	getAppName: vi.fn().mockResolvedValue('nao'),
}));
vi.mock('../../src/utils/logger', () => import('../helpers/logger-mock'));
vi.mock('../../src/utils/keyed-lock', () => ({
	claimOnce: vi.fn(async (key: string) => {
		if (slackHarness.sharedClaims.has(key)) {
			return false;
		}
		slackHarness.sharedClaims.add(key);
		return true;
	}),
}));

const SIGNING_SECRET = 'secret';
const BOT_USER_ID = 'UBOT';
const BOT_AUTH_USER_NAME = 'nao-auth';
const BOT_DISPLAY_NAME = 'nao';
const MESSAGE_TS = '1760942786.000100';

const config = createSlackConfig({ signingSecret: SIGNING_SECRET, transportMode: 'socket', appToken: 'xapp-test' });

describe('ProjectSlackBot message handling', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		slackHarness.sharedClaims.clear();
		slackHarness.savedMessageTexts = [];
		slackHarness.getChatBySlackThread.mockReset().mockResolvedValue(null);
		slackHarness.startedWorkflows.mockResolvedValue(undefined);
		slackHarness.validateUserAccess.mockResolvedValue(undefined);
		slackHarness.chatPostMessage.mockResolvedValue({
			ok: true,
			channel: 'C_CHANNEL',
			ts: '1760942786.000300',
			message: { text: 'error' },
		});
		slackHarness.authTest.mockResolvedValue({
			ok: true,
			user_id: BOT_USER_ID,
			bot_id: 'B_BOT',
			user: BOT_AUTH_USER_NAME,
		});
		slackHarness.slackUsersInfo.mockResolvedValue({
			ok: true,
			user: {
				id: BOT_USER_ID,
				name: BOT_AUTH_USER_NAME,
				real_name: 'Nao Bot',
				profile: { display_name: BOT_DISPLAY_NAME },
			},
		});
		slackHarness.conversationsReplies.mockResolvedValue({ ok: true, messages: [{ ts: MESSAGE_TS }] });
		stubWorkflowStepsAfterClaim();
	});

	it('answers once when both events reach the same pod', async () => {
		const pod = new ProjectSlackBot(config);

		await deliver(pod, 'app_mention');
		await deliver(pod, 'message');

		expect(slackHarness.startedWorkflows).toHaveBeenCalledTimes(1);
	});

	it('answers once when the two events reach different pods', async () => {
		const firstPod = new ProjectSlackBot(config);
		const secondPod = new ProjectSlackBot(config);

		await deliver(firstPod, 'app_mention');
		await deliver(secondPod, 'message');

		expect(slackHarness.startedWorkflows).toHaveBeenCalledTimes(1);
	});

	it('answers each distinct message', async () => {
		const firstPod = new ProjectSlackBot(config);
		const secondPod = new ProjectSlackBot(config);

		await deliver(firstPod, 'app_mention');
		await deliver(secondPod, 'app_mention', { ts: '1760942799.000200' });

		expect(slackHarness.startedWorkflows).toHaveBeenCalledTimes(2);
	});

	it('removes only the resolved bot mention from the saved question', async () => {
		const pod = new ProjectSlackBot(config);

		await deliver(pod, 'app_mention', {
			text: `<@${BOT_USER_ID}> compare @start_date with @nao/shared`,
		});

		expect(slackHarness.savedMessageTexts).toEqual(['compare @start_date with @nao/shared']);
	});

	it('queues every thread reply in arrival order while an answer is running', async () => {
		const firstWorkflowStarted = Promise.withResolvers<void>();
		const releaseFirstWorkflow = Promise.withResolvers<void>();
		slackHarness.startedWorkflows.mockImplementationOnce(async () => {
			firstWorkflowStarted.resolve();
			await releaseFirstWorkflow.promise;
		});
		const pod = new ProjectSlackBot(config);

		const firstDelivery = deliver(pod, 'app_mention', { text: `<@${BOT_USER_ID}> create a customer chart` });
		await firstWorkflowStarted.promise;
		await deliverThreadReply(pod, '1760942787.000100', 'make it a pie chart');
		await deliverThreadReply(pod, '1760942788.000100', 'use percentages');
		await deliverThreadReply(pod, '1760942789.000100', 'add a legend');

		expect(slackHarness.startedWorkflows).toHaveBeenCalledTimes(1);

		releaseFirstWorkflow.resolve();
		await firstDelivery;

		expect(slackHarness.startedWorkflows).toHaveBeenCalledTimes(4);
		expect(slackHarness.savedMessageTexts).toEqual([
			'create a customer chart',
			'make it a pie chart',
			'use percentages',
			'add a legend',
		]);
	});

	it('continues processing queued messages after one fails access validation', async () => {
		const firstWorkflowStarted = Promise.withResolvers<void>();
		const releaseFirstWorkflow = Promise.withResolvers<void>();
		slackHarness.startedWorkflows.mockImplementationOnce(async () => {
			firstWorkflowStarted.resolve();
			await releaseFirstWorkflow.promise;
		});
		slackHarness.validateUserAccess
			.mockResolvedValueOnce(undefined)
			.mockRejectedValueOnce(new Error('User does not have access'))
			.mockResolvedValue(undefined);
		const pod = new ProjectSlackBot(config);

		const firstDelivery = deliver(pod, 'app_mention', { text: `<@${BOT_USER_ID}> create a customer chart` });
		await firstWorkflowStarted.promise;
		await deliverThreadReply(pod, '1760942787.000100', 'message without access');
		await deliverThreadReply(pod, '1760942788.000100', 'make it a pie chart');

		releaseFirstWorkflow.resolve();
		await firstDelivery;

		expect(slackHarness.startedWorkflows).toHaveBeenCalledTimes(3);
		expect(slackHarness.savedMessageTexts).toEqual(['create a customer chart', 'make it a pie chart']);
	});

	it('keeps ignoring queued messages without a mention in mention-only mode', async () => {
		const firstWorkflowStarted = Promise.withResolvers<void>();
		const releaseFirstWorkflow = Promise.withResolvers<void>();
		slackHarness.startedWorkflows.mockImplementationOnce(async () => {
			firstWorkflowStarted.resolve();
			await releaseFirstWorkflow.promise;
		});
		const pod = new ProjectSlackBot(createSlackConfig({ ...config, replyMode: 'mention' }));

		const firstDelivery = deliver(pod, 'app_mention', { text: `<@${BOT_USER_ID}> create a customer chart` });
		await firstWorkflowStarted.promise;
		await deliverThreadReply(pod, '1760942787.000100', 'make it a pie chart');
		await deliver(pod, 'app_mention', {
			ts: '1760942788.000100',
			text: `<@${BOT_USER_ID}> use percentages`,
			threadTs: MESSAGE_TS,
		});

		releaseFirstWorkflow.resolve();
		await firstDelivery;

		expect(slackHarness.startedWorkflows).toHaveBeenCalledTimes(2);
		expect(slackHarness.savedMessageTexts).toEqual(['create a customer chart', 'use percentages']);
	});

	it.each(['thread', 'mention'] as const)(
		'handles an untagged image-only reply according to %s mode',
		async (replyMode) => {
			slackHarness.getChatBySlackThread.mockResolvedValue({ id: 'chat-1' });
			const pod = new ProjectSlackBot(createSlackConfig({ ...config, replyMode }));

			await deliver(pod, 'message', {
				ts: '1760942787.000100',
				threadTs: MESSAGE_TS,
				text: '',
				files: [{ mimetype: 'image/png' }],
			});

			expect(slackHarness.startedWorkflows).toHaveBeenCalledTimes(replyMode === 'thread' ? 1 : 0);
		},
	);

	it('shuts down the Chat SDK state when disposed', async () => {
		const pod = new ProjectSlackBot(config);
		const shutdown = vi.spyOn(pod['_bot'], 'shutdown').mockResolvedValue(undefined);

		await pod.dispose();

		expect(shutdown).toHaveBeenCalledOnce();
	});
});

function stubWorkflowStepsAfterClaim(): void {
	const prototype = ProjectSlackBot.prototype as unknown as {
		_validateUserAccess: (ctx: unknown) => Promise<void>;
		_handleStreamAgent: (chat: unknown, ctx: unknown, activeStream: unknown) => Promise<void>;
		_saveOrUpdateUserMessage: (
			ctx: { userMessage: { text: string } },
			fetchUnseenMessages: boolean,
		) => Promise<void>;
		_postSlackCard: (ctx: unknown, children: unknown[]) => Promise<string>;
	};
	vi.spyOn(prototype, '_validateUserAccess').mockImplementation(slackHarness.validateUserAccess);
	vi.spyOn(prototype, '_handleStreamAgent').mockResolvedValue(undefined);
	vi.spyOn(prototype, '_saveOrUpdateUserMessage').mockImplementation(async (ctx) => {
		slackHarness.savedMessageTexts.push(ctx.userMessage.text);
	});
	vi.spyOn(prototype, '_postSlackCard').mockResolvedValue('1760942786.000300');
}

function deliverThreadReply(bot: ProjectSlackBot, ts: string, text: string): Promise<void> {
	return deliver(bot, 'message', { ts, text, threadTs: MESSAGE_TS });
}

async function deliver(
	bot: ProjectSlackBot,
	eventType: 'message' | 'app_mention',
	options: { ts?: string; text?: string; threadTs?: string; files?: { mimetype: string }[] } = {},
): Promise<void> {
	const adapter = bot['_bot'].getAdapter('slack') as unknown as {
		_client: {
			auth: { test: unknown };
			chat: { postMessage: unknown };
			conversations: { info: unknown; replies: unknown };
			users: { info: unknown };
		};
		getClientForToken: () => unknown;
	};
	adapter._client.auth.test = slackHarness.authTest;
	adapter._client.chat.postMessage = slackHarness.chatPostMessage;
	adapter._client.users.info = slackHarness.slackUsersInfo;
	adapter._client.conversations.info = vi.fn().mockResolvedValue({
		ok: true,
		channel: { id: 'C_CHANNEL', name: 'channel' },
	});
	adapter._client.conversations.replies = slackHarness.conversationsReplies;
	adapter.getClientForToken = () => adapter._client;
	bot['_slackClient'].conversations.replies = slackHarness.conversationsReplies;

	const body = JSON.stringify({
		type: 'event_callback',
		team_id: 'T_TEAM',
		event_id: `Ev_${eventType}_${options.ts ?? MESSAGE_TS}`,
		event: {
			type: eventType,
			user: 'U_USER',
			text: options.text ?? `<@${BOT_USER_ID}> how much goa we had yesterday`,
			ts: options.ts ?? MESSAGE_TS,
			files: options.files,
			...(options.threadTs ? { thread_ts: options.threadTs } : {}),
			channel: 'C_CHANNEL',
			channel_type: 'channel',
			team: 'T_TEAM',
		},
	});
	const timestamp = Math.floor(Date.now() / 1000).toString();
	const signature = `v0=${createHmac('sha256', SIGNING_SECRET).update(`v0:${timestamp}:${body}`).digest('hex')}`;

	const tasks: Promise<unknown>[] = [];
	const response = await bot.webhooks.slack(
		new Request('http://localhost/api/webhooks/slack', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-slack-request-timestamp': timestamp,
				'x-slack-signature': signature,
			},
			body,
		}),
		{
			waitUntil: (task: Promise<unknown>) => {
				tasks.push(task);
			},
		},
	);
	expect(response.status).toBe(200);
	await Promise.all(tasks);
	await new Promise((resolve) => setTimeout(resolve, 50));
}
