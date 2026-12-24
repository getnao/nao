import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';

import { createSlackAdapter } from '@chat-adapter/slack';
import { createMemoryState } from '@chat-adapter/state-memory';
import { createRedisState } from '@chat-adapter/state-redis';
import { stripAssistantTags } from '@nao/shared';
import { isQueryResultPart, type QueryResultPartType } from '@nao/shared/execute-sql-parts';
import { displayChart } from '@nao/shared/tools';
import type { LlmSelectedModel } from '@nao/shared/types';
import {
	type ChatPostMessageArguments,
	type ChatPostMessageResponse,
	type ChatUpdateArguments,
	WebClient,
} from '@slack/web-api';
import { InferUIMessageChunk, readUIMessageStream } from 'ai';
import {
	Chat,
	deriveChannelId,
	Message,
	type MessageContext,
	parseMarkdown,
	SlashCommandEvent,
	Thread,
	ThreadImpl,
} from 'chat';
import { Effect, Schedule } from 'effect';

import { messagingAgent } from '../agents/profiles/messaging';
import { generateChartImage } from '../components/generate-chart';
import type { DBStory, User } from '../db/abstractSchema';
import { env } from '../env';
import * as chartImageQueries from '../queries/chart-image';
import * as chatQueries from '../queries/chat.queries';
import * as feedbackQueries from '../queries/feedback.queries';
import * as projectQueries from '../queries/project.queries';
import {
	getProjectSlackConfig,
	listSocketModeSlackConfigs,
	setSlackDmScopeMissing,
	SlackConfig,
} from '../queries/project-slack-config.queries';
import * as storyQueries from '../queries/story.queries';
import { getUser } from '../queries/user.queries';
import { UIChat, UIMessage, UIMessagePart } from '../types/chat';
import { ConversationContext, SqlOutput, StreamState, ToolCallEntry } from '../types/messaging-provider';
import { createChatTitle } from '../utils/ai';
import { fromPromise, runEffect } from '../utils/effect-runtime';
import { buildUserAddedEmail } from '../utils/email-builders';
import { claimOnce } from '../utils/keyed-lock';
import { logger } from '../utils/logger';
import {
	buildSlackCardNotificationText,
	buildSlackTableBlocks,
	countHiddenTableNotices,
	createCompletionCard,
	createFeedbackModal,
	createImageBlock,
	createLiveToolCall,
	createMapLinkCard,
	createNotificationCard,
	createSlackDataTable,
	createSlackTableRenderState,
	createStopButtonActions,
	createSummaryToolCalls,
	createTextBlock,
	createTextBlocks,
	EXCLUDED_TOOLS,
	FEEDBACK_MODAL_CALLBACK_ID,
	formatClarificationText,
	formatMessagingError,
	formatSlackMessageText,
	isRecoverableSlackPayloadError,
	renderMapImage,
	resolveChatSqlOutput,
	type SlackTableRenderState,
	toSlackBlocks,
	type TruncationNotice,
} from '../utils/messaging-provider';
import {
	buildSlackNativeChart,
	hasRoomForSlackNativeChart,
	type SlackNativeChartInput,
} from '../utils/slack-native-chart';
import { shouldReplyToSlackThreadMessage } from '../utils/slack-reply-policy';
import { renderSlackStoryPreview } from '../utils/slack-story-preview';
import { storyPath } from '../utils/story-links';
import { isStoriesPath } from '../utils/story-mount';
import { withKpiPreviewData } from '../utils/story-query-data';
import { extractStorySummary } from '../utils/story-summary';
import { toStorageRelativePath } from '../utils/tools';
import { escapeRegExp, isEmailDomainAllowed } from '../utils/utils';
import { agentService } from './agent';
import { triggerChatFeedbackAutomations } from './automation-feedback-trigger.service';
import { getAppName } from './branding.service';
import { assertProjectCloudBillingAccess } from './cloud-billing-access.service';
import {
	canShowStoredCustomStoryThumbnail,
	getOrRenderCustomStoryThumbnail,
	getViewerCustomStoryThumbnail,
} from './custom-story-thumbnail';
import { SlackSocketBridge } from './slack-socket-bridge';
import { readUserFileBytes } from './storage/user-files';
import { ensureMessagingProviderUser } from './team-member';

const UPDATE_INTERVAL_MS = 200;
/** Matches the Slack adapter's redelivery window: opt-in Delayed Events retry hourly for up to 24 hours. */
const SLACK_MESSAGE_CLAIM_LEASE_MS = 24 * 60 * 60_000;
const SLACK_FILE_POST_RETRY_MS = 250;
const SLACK_FILE_POST_TIMEOUT_MS = 10_000;

const SLACK_USER_MENTION_REGEX = /(^|[^\w<])@([a-zA-Z0-9._-]+)/g;
const CODE_SPAN_REGEX = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/;
const RESERVED_SLACK_MENTIONS = new Set(['channel', 'everyone', 'here']);
/** Every file written to storage is posted to the thread, so edits go through a full `write` that re-sends the new version. */
type SlackReplyMessage = NonNullable<Awaited<ReturnType<WebClient['conversations']['replies']>>['messages']>[number];
type SlackUser = NonNullable<Awaited<ReturnType<WebClient['users']['list']>>['members']>[number];

type SlackBotWebhooks = NonNullable<Chat['webhooks']>;
type SlackPostMessageOptions = {
	chatId?: string;
	subscribeThread?: boolean;
	threadId?: string;
};
type SlackPostMessageResult = {
	channel: string;
	ts: string;
	threadId: string;
};
type SlackStreamState = {
	closedTextRuns: {
		blockIndex: number;
		blockCount: number;
		sourceStart: number;
		sourceEnd: number;
	}[];
	emptyRunBlockIndex: number;
	messageTs: string | null;
	textRunStart: number;
	lastDeliveredChildren: ConversationContext['blocks'];
	latestSourceText: string;
	payloadRejected: boolean;
	tableStateAtRunEnd: SlackTableRenderState | null;
	tableStateAtRunStart: SlackTableRenderState;
	renderedStoryIds: Set<string>;
};
type SlackCompletionCard = {
	channelId: string;
	messageTs: string;
	chatUrl: string;
	hiddenTables: number;
};
type SlackActiveStream = {
	agent: Awaited<ReturnType<typeof agentService.create>> | null;
	stopRequested: boolean;
};
export type SlackFileUpload = {
	filename: string;
	content: Buffer;
	title?: string;
};

type SlackUserAuthorization =
	| { status: 'authorized'; user: User; timezone: string | undefined }
	| { status: 'no-email' }
	| { status: 'user-not-found'; email: string }
	| { status: 'no-permission' };

const SLACK_STATE_KEY_PREFIX = 'nao:slack:state';

function createSlackState(projectId: string) {
	if (!env.REDIS_URL) {
		return createMemoryState();
	}

	return createRedisState({
		url: env.REDIS_URL,
		keyPrefix: `${SLACK_STATE_KEY_PREFIX}:${projectId}`,
	});
}

function stripSlackBotMentions(text: string, botUserId: string, botUserName?: string): string {
	const mentions = [`<@!?${escapeRegExp(botUserId)}(?:\\|[^<>]*)?>`];
	if (botUserName) {
		mentions.push(`(?<!\\w)@${escapeRegExp(botUserName)}(?![\\w./-])`);
	}
	return text.replace(new RegExp(`(?:${mentions.join('|')})\\s*`, 'gi'), '').trim();
}

export class ProjectSlackBot {
	public readonly projectId: string;
	private _bot: Chat;
	private _slackClient: WebClient;
	private _redirectUrl: string;
	private _modelSelection: LlmSelectedModel | undefined;
	private _config: SlackConfig;
	private _socketBridge: SlackSocketBridge | null = null;
	private _adapterSigningSecret: string;
	private _autoCreateUsersEnabled: boolean;
	private _autoCreateUsersDomains: string[];
	private _lastCompletionCard = new Map<string, SlackCompletionCard>();
	private _slackMentionByHandle: Map<string, string> = new Map();
	private _channelMembershipAttempts: Set<string> = new Set();
	private _activeStreamsByThread = new Map<string, SlackActiveStream>();
	private _slackStreamStates = new WeakMap<ConversationContext, SlackStreamState>();
	private _botMentionName: Promise<string> | null = null;

	constructor(config: SlackConfig) {
		this.projectId = config.projectId;
		this._config = config;
		this._autoCreateUsersEnabled = config.autoCreateUsersEnabled;
		this._autoCreateUsersDomains = config.autoCreateUsersDomains;
		this._redirectUrl = config.redirectUrl;
		this._modelSelection = config.modelSelection;
		this._slackClient = new WebClient(config.botToken);

		this._adapterSigningSecret =
			config.transportMode === 'socket' && !config.signingSecret
				? randomBytes(32).toString('hex')
				: config.signingSecret;

		this._bot = new Chat({
			userName: 'nao',
			adapters: {
				slack: createSlackAdapter({
					botToken: config.botToken,
					signingSecret: this._adapterSigningSecret,
					agentView: config.dmThreadsEnabled,
				}),
			},
			state: createSlackState(this.projectId),
			concurrency: {
				strategy: 'queue',
				queueEntryTtlMs: 10 * 60_000, // 10 minutes
			},
		});

		this._registerHandlers();
	}

	public get webhooks() {
		return this._bot.webhooks;
	}

	public get config(): SlackConfig {
		return this._config;
	}

	public async startSocketMode(): Promise<void> {
		if (this._config.transportMode !== 'socket' || !this._config.appToken) {
			return;
		}
		if (this._socketBridge) {
			return;
		}
		this._socketBridge = new SlackSocketBridge({
			projectId: this.projectId,
			appToken: this._config.appToken,
			signingSecret: this._adapterSigningSecret,
			webhooks: this._bot.webhooks,
		});
		await this._socketBridge.start();
	}

	public async stopSocketMode(): Promise<void> {
		if (!this._socketBridge) {
			return;
		}
		await this._socketBridge.stop();
		this._socketBridge = null;
	}

	public async dispose(): Promise<void> {
		try {
			await this.stopSocketMode();
		} finally {
			await this._bot.shutdown();
		}
	}

	public async postMessage(channelId: string, text: string, threadTs?: string): Promise<SlackPostMessageResult> {
		await this._ensureChannelMembership(channelId);
		const resolvedText = await this._resolveSlackUserMentions(text);
		const args: ChatPostMessageArguments = {
			channel: channelId,
			text: formatSlackMessageText(resolvedText),
			thread_ts: threadTs,
		};
		const blocks = buildSlackTableBlocks(resolvedText, await getAppName());
		if (blocks) {
			(args as { blocks?: unknown }).blocks = blocks;
		}

		let result: ChatPostMessageResponse;
		try {
			result = await this._slackClient.chat.postMessage(args);
		} catch (error) {
			if (!blocks) {
				throw error;
			}
			// A rejected block payload must never drop the answer: retry with the text field, which
			// already carries the full content.
			logger.warn(`Slack postMessage failed, retrying without block payload: ${String(error)}`, {
				source: 'system',
				context: { channelId },
			});
			delete (args as { blocks?: unknown }).blocks;
			result = await this._slackClient.chat.postMessage(args);
		}

		if (!result.ok) {
			throw new Error(result.error ?? 'Failed to post Slack message.');
		}
		if (!result.channel || !result.ts) {
			throw new Error('Slack did not return a channel and timestamp for the posted message.');
		}

		const threadId = getSlackThreadId(result.channel, threadTs ?? result.ts);
		return { channel: result.channel, ts: result.ts, threadId };
	}

	public async subscribeThread(threadId: string): Promise<void> {
		await this._bot.initialize();
		const adapter = this._bot.getAdapter('slack');
		const thread = new ThreadImpl({
			adapter,
			stateAdapter: this._bot.getState(),
			id: threadId,
			channelId: deriveChannelId(adapter, threadId),
			isDM: false,
		});
		await thread.subscribe();
	}

	private async _ensureChannelMembership(channelId: string, options: { force?: boolean } = {}): Promise<void> {
		if (
			channelId.startsWith('D') ||
			channelId.startsWith('G') ||
			(!options.force && this._channelMembershipAttempts.has(channelId))
		) {
			return;
		}
		this._channelMembershipAttempts.add(channelId);
		try {
			await this._slackClient.conversations.join({ channel: channelId });
		} catch (error) {
			logger.warn(`Failed to join Slack channel: ${String(error)}`, {
				source: 'system',
				context: { projectId: this.projectId, channelId },
			});
		}
	}

	private async _resolveSlackUserMentions(text: string): Promise<string> {
		const handles = extractSlackUserMentionHandles(text);
		if (handles.length === 0) {
			return text;
		}

		const mentionByHandle = await this._getSlackUserMentions(handles);
		if (mentionByHandle.size === 0) {
			return text;
		}
		return replaceSlackUserMentionHandles(text, mentionByHandle);
	}

	private async _getSlackUserMentions(handles: string[]): Promise<Map<string, string>> {
		const mentionByHandle = new Map<string, string>();
		const unresolvedHandles = new Set<string>();

		for (const handle of handles) {
			const cachedMention = this._slackMentionByHandle.get(handle);
			if (cachedMention) {
				mentionByHandle.set(handle, cachedMention);
			} else {
				unresolvedHandles.add(handle);
			}
		}

		if (unresolvedHandles.size === 0) {
			return mentionByHandle;
		}

		try {
			const users = await this._listSlackUsers();
			for (const user of users) {
				if (!user.id || user.deleted) {
					continue;
				}

				const mention = `<@${user.id}>`;
				for (const candidate of getSlackUserHandleCandidates(user)) {
					if (!unresolvedHandles.has(candidate)) {
						continue;
					}
					this._slackMentionByHandle.set(candidate, mention);
					mentionByHandle.set(candidate, mention);
					unresolvedHandles.delete(candidate);
				}
				if (unresolvedHandles.size === 0) {
					break;
				}
			}
		} catch (error) {
			logger.warn(`Failed to resolve Slack user mentions: ${String(error)}`, {
				source: 'system',
				context: { projectId: this.projectId, handles },
			});
		}

		return mentionByHandle;
	}

	private async _listSlackUsers(): Promise<SlackUser[]> {
		const users: SlackUser[] = [];
		let cursor: string | undefined;
		do {
			const response = await this._slackClient.users.list({ cursor, limit: 200 });
			if (!response.ok) {
				throw new Error(response.error ?? 'Failed to list Slack users.');
			}
			users.push(...(response.members ?? []));
			cursor = response.response_metadata?.next_cursor || undefined;
		} while (cursor);
		return users;
	}

	public async uploadFiles(threadId: string, files: SlackFileUpload[]): Promise<void> {
		const { channelId, threadTs } = parseSlackThreadId(threadId);
		if (!channelId || !threadTs || files.length === 0) {
			return;
		}

		await this._ensureChannelMembership(channelId);
		for (const file of files) {
			await this._uploadFileWithMembershipRecovery(channelId, threadTs, file);
		}
	}

	private async _uploadFileWithMembershipRecovery(
		channelId: string,
		threadTs: string,
		file: SlackFileUpload,
	): Promise<void> {
		const upload = async () => {
			await this._slackClient.files.uploadV2({
				channel_id: channelId,
				thread_ts: threadTs,
				filename: file.filename,
				title: file.title,
				file: file.content,
			});
		};

		try {
			await upload();
		} catch (error) {
			if (!isSlackNotInChannelError(error)) {
				throw error;
			}
			await this._ensureChannelMembership(channelId, { force: true });
			await upload();
		}
	}

	public async sendDirectMessageByEmail(
		email: string,
		text: string,
		files: SlackFileUpload[] = [],
		button?: { url: string; label: string },
		unsubscribeUrl?: string,
	): Promise<void> {
		const userResponse = await this._slackClient.users.lookupByEmail({ email });
		const userId = userResponse.user?.id;
		if (!userId) {
			return;
		}

		const buttons: { url: string; label: string }[] = [];
		if (button) {
			buttons.push(button);
		}
		if (unsubscribeUrl) {
			buttons.push({ url: unsubscribeUrl, label: 'Unsubscribe' });
		}

		const thread = await this._openDirectMessageThread(userId);
		const message = buttons.length > 0 ? createNotificationCard(text, buttons, await getAppName()) : text;
		const sent = await thread.post(message);

		if (files.length > 0) {
			const [, channelId] = thread.id.split(':');
			for (const file of files) {
				await this._slackClient.files.uploadV2({
					channel_id: channelId,
					thread_ts: sent.id,
					filename: file.filename,
					title: file.title ?? file.filename,
					file: file.content,
				});
			}
		}
	}

	private async _openDirectMessageThread(slackUserId: string): Promise<Thread> {
		await this._bot.initialize();
		const adapter = this._bot.getAdapter('slack');
		if (!adapter.openDM) {
			throw new Error('Slack adapter does not support direct messages.');
		}
		const threadId = await adapter.openDM(slackUserId);
		return new ThreadImpl({
			adapter,
			stateAdapter: this._bot.getState(),
			id: threadId,
			channelId: deriveChannelId(adapter, threadId),
			isDM: true,
		});
	}

	private _registerHandlers(): void {
		this._bot.onSlashCommand('/new', async (event) => {
			await this._handleNewCommand(event);
		});

		this._bot.onAction(async (event) => {
			logger.info(`Slack action received: ${event.actionId}`, {
				source: 'system',
				context: { projectId: this.projectId, actionId: event.actionId, threadId: event.threadId },
			});
		});

		this._bot.onNewMention(async (thread, message, context) => {
			const startsThread = await this._isThreadStarter(thread.id);
			if (startsThread && this._config.replyMode === 'thread') {
				await thread.subscribe();
			}
			await this._handleQueuedMessages(thread, message, context, { fetchUnseenMessages: true });
		});

		this._bot.onSubscribedMessage(async (thread, message, context) => {
			await this._handleQueuedMessages(thread, message, context, {
				fetchUnseenMessages: this._config.replyMode === 'mention',
			});
		});

		this._bot.onNewMessage(/[\s\S]+/, async (thread, message, context) => {
			if (message.isMention || !shouldReplyToSlackThreadMessage(this._config.replyMode, message)) {
				return;
			}
			const existingChat = await chatQueries.getChatBySlackThread(thread.id);
			if (!existingChat) {
				return;
			}
			await thread.subscribe();
			await this._handleQueuedMessages(thread, message, context, { fetchUnseenMessages: true });
		});

		this._bot.onAction('stop_generation', async (event) => {
			const threadId = this._resolveActionThreadId(event);
			const activeStream = this._activeStreamsByThread.get(threadId);
			if (activeStream) {
				activeStream.stopRequested = true;
				activeStream.agent?.stop();
				return;
			}
			const existingChat = await chatQueries.getChatBySlackThread(threadId);
			if (existingChat && this._stopActiveAgent(existingChat.id)) {
				return;
			}
			logger.warn('stop_generation: no active stream found', {
				source: 'system',
				context: { threadId },
			});
		});

		this._bot.onAction('feedback_positive', async (event) => {
			const threadId = this._resolveActionThreadId(event);
			const messageId = await this._getLastAssistantMessageId(threadId);
			if (!messageId) {
				return;
			}
			await feedbackQueries.upsertFeedback({ messageId, vote: 'up' });
			void triggerChatFeedbackAutomations({ messageId, vote: 'up' });
			await this._updateCompletionCardVote(threadId, 'up');
		});

		this._bot.onAction('feedback_negative', async (event) => {
			const threadId = this._resolveActionThreadId(event);
			await event.openModal({
				...createFeedbackModal(),
				privateMetadata: threadId,
			});
		});

		this._bot.onModalSubmit(FEEDBACK_MODAL_CALLBACK_ID, async (event) => {
			const threadId = event.privateMetadata;
			if (!threadId) {
				return;
			}
			const messageId = await this._getLastAssistantMessageId(threadId);
			if (!messageId) {
				return;
			}

			const chat = await chatQueries.getChatBySlackThread(threadId);
			if (!chat) {
				throw new Error(`Chat for thread ${threadId} not found.`);
			}

			const ownerId = await chatQueries.getOwnerOfChatAndMessage(chat.id, messageId);
			if (!ownerId) {
				throw new Error(`Message with id ${messageId} not found.`);
			}

			const slackUserId = event.user?.userId;
			const slackUser = slackUserId ? await this._getSlackUser(slackUserId) : null;
			const email = slackUser?.profile?.email?.toLowerCase() || null;
			const user = email ? await getUser({ email }) : null;

			if (ownerId !== user?.id) {
				throw new Error(`You are not authorized to provide feedback on this message.`);
			}

			const explanation = event.values['explanation'] || undefined;
			await feedbackQueries.upsertFeedback({ messageId, vote: 'down', explanation });
			void triggerChatFeedbackAutomations({ messageId, submitterId: user.id, vote: 'down', explanation });
			await this._updateCompletionCardVote(threadId, 'down');
			return { action: 'close' };
		});
	}

	private async _handleQueuedMessages(
		thread: Thread,
		message: Message,
		context: MessageContext | undefined,
		options: { fetchUnseenMessages: boolean },
	): Promise<void> {
		const messages = [...(context?.skipped ?? []), message];

		for (const queuedMessage of messages) {
			if (!shouldReplyToSlackThreadMessage(this._config.replyMode, queuedMessage)) {
				continue;
			}

			try {
				await this._handleWorkFlow(thread, queuedMessage, options);
			} catch (error) {
				await thread.post(formatMessagingError(error)).catch((reportError) => {
					logger.error(`Failed to report Slack message error: ${String(reportError)}`, {
						source: 'system',
						context: { projectId: this.projectId, messageId: queuedMessage.id },
					});
				});
			}
		}
	}

	private async _updateCompletionCardVote(threadId: string, vote: 'up' | 'down'): Promise<void> {
		const completion = this._lastCompletionCard.get(threadId);
		if (!completion) {
			return;
		}
		const appName = await getAppName();
		await this._updateSlackCard(
			completion.channelId,
			completion.messageTs,
			createCompletionCard(completion.chatUrl, { vote, hiddenTables: completion.hiddenTables, appName }).children,
		);
	}

	private _resolveActionThreadId(event: { threadId: string; raw: unknown }): string {
		const { channelId } = parseSlackThreadId(event.threadId);
		if (!channelId?.startsWith('D')) {
			return event.threadId;
		}
		const threadTs = (event.raw as { message?: { thread_ts?: string } } | null)?.message?.thread_ts;
		return threadTs ? getSlackThreadId(channelId, threadTs) : `slack:${channelId}:`;
	}

	private async _handleWorkFlow(
		thread: Thread,
		userMessage: Message,
		options: { fetchUnseenMessages: boolean },
	): Promise<void> {
		if (!(await this._claimMessage(thread, userMessage))) {
			return;
		}
		userMessage.text = await this._stripBotMention(userMessage);

		const ctx: ConversationContext = {
			thread,
			userMessage,
			user: null,
			chatId: '',
			convMessage: null,
			blocks: [],
			textBlockIndex: -1,
			textBlockCount: 0,
			isNewChat: false,
			modelId: undefined,
			timezone: undefined,
		};

		try {
			await assertProjectCloudBillingAccess(this.projectId);
		} catch (error) {
			await ctx.thread.post(formatMessagingError(error));
			return;
		}

		await this._validateUserAccess(ctx);
		const activeStream: SlackActiveStream = { agent: null, stopRequested: false };
		this._activeStreamsByThread.set(ctx.thread.id, activeStream);

		try {
			this._getSlackStreamState(ctx).messageTs = await this._postSlackCard(ctx, [
				createTextBlock(`✨ ${await getAppName()} is answering...`),
				createStopButtonActions(),
			]);
			await this._saveOrUpdateUserMessage(ctx, options.fetchUnseenMessages);

			const [chat] = await chatQueries.getChat(ctx.chatId, { queryResultPreviews: true });
			if (!chat) {
				throw new Error('Chat not found after saving message');
			}

			await this._handleStreamAgent(chat, ctx, activeStream);
		} catch (error) {
			const errorMessage = formatMessagingError(error);
			ctx.blocks.push(createTextBlock(errorMessage));
			if (this._getSlackStreamMessageTs(ctx)) {
				await this._editConversationCard(ctx, ctx.blocks, true);
			} else {
				await ctx.thread.post(errorMessage);
			}
		} finally {
			if (this._activeStreamsByThread.get(ctx.thread.id) === activeStream) {
				this._activeStreamsByThread.delete(ctx.thread.id);
			}
		}
	}

	private async _stripBotMention(message: Message): Promise<string> {
		const adapter = this._bot.getAdapter('slack');
		const botUserId = adapter.botUserId;
		const rawText = (message.raw as { text?: unknown } | null)?.text;
		if (
			!botUserId ||
			typeof rawText !== 'string' ||
			!new RegExp(`<@!?${escapeRegExp(botUserId)}(?:\\|[^<>]*)?>`, 'i').test(rawText)
		) {
			return message.text.trim();
		}
		return stripSlackBotMentions(message.text, botUserId, await this._getBotMentionName());
	}

	private _getBotMentionName(): Promise<string> {
		this._botMentionName ??= this._loadBotMentionName();
		return this._botMentionName;
	}

	private async _loadBotMentionName(): Promise<string> {
		const adapter = this._bot.getAdapter('slack');
		if (!adapter.botUserId) {
			return adapter.userName;
		}
		try {
			const user = await this._getSlackUser(adapter.botUserId);
			return (
				user?.profile?.display_name ||
				user?.profile?.real_name ||
				user?.real_name ||
				user?.name ||
				adapter.userName
			);
		} catch (error) {
			logger.warn(`Failed to resolve Slack bot mention name: ${String(error)}`, {
				source: 'system',
				context: { projectId: this.projectId },
			});
			return adapter.userName;
		}
	}

	/**
	 * Slack delivers a mention as both a `message` and an `app_mention` event, and with several
	 * pods they can land on different instances, so only the first instance to claim it answers.
	 */
	private _claimMessage(thread: Thread, message: Message): Promise<boolean> {
		const { channelId } = parseSlackThreadId(thread.id);
		return claimOnce(`slack-message:${channelId}:${message.id}`, SLACK_MESSAGE_CLAIM_LEASE_MS);
	}

	private async _editConversationCard(
		ctx: ConversationContext,
		children: ConversationContext['blocks'],
		finalDelivery = false,
	): Promise<boolean> {
		const streamState = this._getSlackStreamState(ctx);
		if ((streamState.payloadRejected && !finalDelivery) || children.length === 0) {
			return false;
		}

		const slackChildren = finalDelivery ? children : [...children, createStopButtonActions()];
		const messageTs = this._getSlackStreamMessageTs(ctx);
		if (!messageTs) {
			try {
				const postedMessageTs = await this._postSlackCard(ctx, slackChildren);
				streamState.messageTs = postedMessageTs;
				streamState.lastDeliveredChildren = [...children];
				return true;
			} catch (error) {
				if (isRecoverableSlackPayloadError(error)) {
					await this._handleOversizedSlackPayload(ctx, finalDelivery);
					return false;
				}
				logger.warn(
					`${finalDelivery ? 'Slack final card post failed' : 'Slack streaming card post failed'}: ${String(error)}`,
					{
						source: 'system',
						context: { chatId: ctx.chatId, threadId: ctx.thread.id },
					},
				);
			}
			return false;
		}

		try {
			const { channelId } = this._getSlackMessageDestination(ctx);
			await this._updateSlackCard(channelId, messageTs, slackChildren);
			streamState.lastDeliveredChildren = [...children];
			return true;
		} catch (error) {
			if (!isRecoverableSlackPayloadError(error)) {
				logger.warn(
					`${finalDelivery ? 'Slack final card edit failed' : 'Slack streaming card edit failed'}: ${String(error)}`,
					{
						source: 'system',
						context: { chatId: ctx.chatId, threadId: ctx.thread.id },
					},
				);
				return false;
			}
			await this._handleOversizedSlackPayload(ctx, finalDelivery);
			return false;
		}
	}

	private async _handleOversizedSlackPayload(ctx: ConversationContext, finalDelivery: boolean): Promise<void> {
		const streamState = this._getSlackStreamState(ctx);
		if (!streamState.payloadRejected) {
			streamState.payloadRejected = true;
			const appName = await getAppName();
			await this._postSlackText(
				ctx,
				`This answer is too long to show fully in Slack. Open in ${appName} to read the rest.`,
			);
		}

		if (!finalDelivery || !streamState.messageTs) {
			return;
		}

		try {
			const { channelId } = this._getSlackMessageDestination(ctx);
			await this._updateSlackCard(channelId, streamState.messageTs, streamState.lastDeliveredChildren);
		} catch (error) {
			logger.warn(`Failed to remove Slack Stop button after oversized payload: ${String(error)}`, {
				source: 'system',
				context: { chatId: ctx.chatId, threadId: ctx.thread.id, messageTs: streamState.messageTs },
			});
		}
	}

	private async _postSlackCard(ctx: ConversationContext, children: ConversationContext['blocks']): Promise<string> {
		const { channelId, threadTs } = this._getSlackMessageDestination(ctx);
		const args: ChatPostMessageArguments = {
			channel: channelId,
			...(threadTs ? { thread_ts: threadTs } : {}),
			text: buildSlackCardNotificationText(children, await getAppName()),
		};
		(args as { blocks?: unknown }).blocks = toSlackBlocks(children);
		const result = await this._slackClient.chat.postMessage(args);
		if (!result.ok || !result.ts) {
			throw new Error(result.error ?? 'Slack did not return a timestamp for the posted card.');
		}
		return result.ts;
	}

	private async _updateSlackCard(
		channelId: string,
		messageTs: string,
		children: ConversationContext['blocks'],
	): Promise<void> {
		const args: ChatUpdateArguments = {
			channel: channelId,
			ts: messageTs,
			text: buildSlackCardNotificationText(children, await getAppName()),
		};
		(args as { blocks?: unknown }).blocks = toSlackBlocks(children);
		const result = await this._slackClient.chat.update(args);
		if (!result.ok) {
			throw new Error(result.error ?? 'Slack failed to update the card.');
		}
	}

	private async _postSlackText(ctx: ConversationContext, text: string): Promise<void> {
		const { channelId, threadTs } = this._getSlackMessageDestination(ctx);
		const result = await this._slackClient.chat.postMessage({
			channel: channelId,
			...(threadTs ? { thread_ts: threadTs } : {}),
			text,
		});
		if (!result.ok) {
			throw new Error(result.error ?? 'Slack failed to post the fallback text.');
		}
	}

	private _getSlackMessageDestination(ctx: ConversationContext): {
		channelId: string;
		threadTs: string | undefined;
	} {
		const { channelId, threadTs } = parseSlackThreadId(ctx.thread.id);
		if (!channelId) {
			throw new Error(`Invalid Slack thread ID: ${ctx.thread.id}`);
		}
		return { channelId, threadTs };
	}

	private _getSlackStreamState(ctx: ConversationContext): SlackStreamState {
		const existingState = this._slackStreamStates.get(ctx);
		if (existingState) {
			return existingState;
		}
		const streamState: SlackStreamState = {
			closedTextRuns: [],
			emptyRunBlockIndex: -1,
			messageTs: null,
			textRunStart: 0,
			lastDeliveredChildren: [],
			latestSourceText: '',
			payloadRejected: false,
			tableStateAtRunEnd: null,
			tableStateAtRunStart: createSlackTableRenderState(),
			renderedStoryIds: new Set(),
		};
		this._slackStreamStates.set(ctx, streamState);
		return streamState;
	}

	private _getSlackStreamMessageTs(ctx: ConversationContext): string | null {
		return this._getSlackStreamState(ctx).messageTs;
	}

	private async _handleNewCommand(event: SlashCommandEvent): Promise<void> {
		const channelJson = event.channel.toJSON();
		const [, slackChannelId] = channelJson.id.split(':');
		const ephemeralOpts = { fallbackToDM: true };
		if (!slackChannelId) {
			await event.channel.postEphemeral(event.user, '❌ Could not determine the channel.', ephemeralOpts);
			return;
		}

		const question = event.text.trim();

		if (question && !(await this._isPrivateChannel(event))) {
			await event.channel.postEphemeral(
				event.user,
				'❌ `/new <question>` is only available in direct messages and private channels. Send `/new` on its own here, or ask your question in a private conversation with nao.',
				ephemeralOpts,
			);
			return;
		}

		try {
			await assertProjectCloudBillingAccess(this.projectId);
		} catch (error) {
			await event.channel.postEphemeral(event.user, formatMessagingError(error), ephemeralOpts);
			return;
		}

		const authorized = await this._authorizeSlashCommandUser(event, ephemeralOpts);
		if (!authorized) {
			return;
		}

		const chatIds = await chatQueries.clearSlackMainThread(slackChannelId);
		for (const chatId of chatIds) {
			agentService.get(chatId)?.stop();
		}

		if (!question) {
			await event.channel.postEphemeral(
				event.user,
				this._newChatConfirmation(chatIds.length > 0, false),
				ephemeralOpts,
			);
			return;
		}

		try {
			await this._startNewChatFromCommand(event, slackChannelId, question);
		} catch (error) {
			logger.error(`Failed to start new chat from /new command: ${String(error)}`, {
				source: 'system',
				context: { projectId: this.projectId, slackChannelId },
			});
			await event.channel.postEphemeral(event.user, formatMessagingError(error), ephemeralOpts);
			return;
		}
		await event.channel.postEphemeral(
			event.user,
			this._newChatConfirmation(chatIds.length > 0, true),
			ephemeralOpts,
		);
	}

	private async _authorizeSlashCommandUser(
		event: SlashCommandEvent,
		ephemeralOpts: { fallbackToDM: boolean },
	): Promise<User | null> {
		const result = await this._resolveAuthorizedUser(event.user.userId);
		switch (result.status) {
			case 'authorized':
				return result.user;
			case 'no-email':
				await event.channel.postEphemeral(
					event.user,
					'❌ Could not retrieve your email from Slack.',
					ephemeralOpts,
				);
				return null;
			case 'user-not-found':
				await event.channel.postEphemeral(
					event.user,
					`❌ No user found. Create an account with \`${result.email}\` on ${this._redirectUrl} to sign up.`,
					ephemeralOpts,
				);
				return null;
			case 'no-permission':
				await event.channel.postEphemeral(
					event.user,
					"❌ You don't have permission to use nao in this project. Please contact an administrator.",
					ephemeralOpts,
				);
				return null;
		}
	}

	private async _resolveAuthorizedUser(slackUserId: string): Promise<SlackUserAuthorization> {
		const slackUser = await this._getSlackUser(slackUserId);
		const email = slackUser?.profile?.email?.toLowerCase() || null;
		if (!email) {
			return { status: 'no-email' };
		}

		const timezone = slackUser?.tz || undefined;

		if (this._canAutoProvision(email)) {
			const project = await projectQueries.getProjectById(this.projectId);
			const projectName = project?.name ?? 'nao';
			const displayName = slackUser?.real_name || slackUser?.name || email.split('@')[0];
			const user = await ensureMessagingProviderUser({
				email,
				name: displayName,
				projectId: this.projectId,
				buildEmail: (user, temporaryPassword) =>
					buildUserAddedEmail(user, projectName, 'project', temporaryPassword),
			});
			return { status: 'authorized', user, timezone };
		}

		const user = await getUser({ email });
		if (!user) {
			return { status: 'user-not-found', email };
		}
		const role = await projectQueries.getUserRoleInProject(this.projectId, user.id);
		if (role !== 'admin' && role !== 'user' && role !== 'context_admin') {
			return { status: 'no-permission' };
		}
		return { status: 'authorized', user, timezone };
	}

	private async _isPrivateChannel(event: SlashCommandEvent): Promise<boolean> {
		try {
			const info = await event.channel.fetchMetadata();
			return info.channelVisibility === 'private';
		} catch (error) {
			logger.warn(`Failed to resolve Slack channel visibility: ${String(error)}`, {
				source: 'system',
				context: { projectId: this.projectId },
			});
			return false;
		}
	}

	private _newChatConfirmation(hadActiveChat: boolean, hasQuestion: boolean): string {
		if (hasQuestion) {
			return hadActiveChat ? '✅ Started a new chat with a fresh context.' : '✅ Started a fresh chat.';
		}
		return hadActiveChat
			? '✅ Started a new chat. Send your next message to continue with a fresh context.'
			: '✅ No active chat to reset. Send your next message to start a fresh conversation.';
	}

	private async _startNewChatFromCommand(
		event: SlashCommandEvent,
		slackChannelId: string,
		question: string,
	): Promise<void> {
		const rootMessage = await event.channel.post(`<@${event.user.userId}>: ${question}`);
		const threadId = getSlackThreadId(slackChannelId, rootMessage.id);

		await this._bot.initialize();
		const adapter = this._bot.getAdapter('slack');
		const thread = new ThreadImpl({
			adapter,
			stateAdapter: this._bot.getState(),
			id: threadId,
			channelId: deriveChannelId(adapter, threadId),
			isDM: false,
		});

		if (this._config.replyMode === 'thread') {
			await thread.subscribe();
		}

		const userMessage = new Message({
			id: rootMessage.id,
			threadId,
			text: question,
			formatted: parseMarkdown(question),
			raw: {},
			author: event.user,
			metadata: { dateSent: new Date(), edited: false },
			attachments: [],
		});

		await this._handleWorkFlow(thread, userMessage, { fetchUnseenMessages: false });
	}

	private async _validateUserAccess(ctx: ConversationContext): Promise<void> {
		const slackUserId = ctx.userMessage.author.userId;
		const slackUser = await this._getSlackUser(slackUserId);
		const email = slackUser?.profile?.email?.toLowerCase() || null;

		if (!email) {
			throw new Error('Could not retrieve user email from Slack');
		}

		ctx.timezone = slackUser?.tz || undefined;

		if (this._canAutoProvision(email)) {
			const project = await projectQueries.getProjectById(this.projectId);
			const projectName = project?.name ?? 'nao';
			const displayName = slackUser?.real_name || slackUser?.name || email.split('@')[0];
			ctx.user = await ensureMessagingProviderUser({
				email,
				name: displayName,
				projectId: this.projectId,
				buildEmail: (user, temporaryPassword) =>
					buildUserAddedEmail(user, projectName, 'project', temporaryPassword),
			});
			return;
		}

		await this._resolveExistingUser(ctx, email);
		await this._checkUserBelongsToProject(ctx);
	}

	private async _resolveExistingUser(ctx: ConversationContext, email: string): Promise<void> {
		const user = await getUser({ email });
		if (!user) {
			await ctx.thread.post(
				`❌ No user found. Create an account with \`${email}\` on ${this._redirectUrl} to sign up.`,
			);
			throw new Error('User not found');
		}
		ctx.user = user;
	}

	private async _checkUserBelongsToProject(ctx: ConversationContext): Promise<void> {
		const role = await projectQueries.getUserRoleInProject(this.projectId, ctx.user!.id);
		if (role !== 'admin' && role !== 'user' && role !== 'context_admin') {
			await ctx.thread.post(
				"❌ You don't have permission to use nao in this project. Please contact an administrator.",
			);
			throw new Error('User does not have permission to access this project');
		}
	}

	private _canAutoProvision(email: string): boolean {
		if (!this._autoCreateUsersEnabled || this._autoCreateUsersDomains.length === 0) {
			return false;
		}
		return isEmailDomainAllowed(email, this._autoCreateUsersDomains.join(','));
	}

	private async _getSlackUser(userId: string) {
		const response = await this._slackClient.users.info({ user: userId });
		return response?.user || null;
	}

	private async _saveOrUpdateUserMessage(ctx: ConversationContext, fetchUnseenMessages: boolean): Promise<void> {
		const text = ctx.userMessage.text;
		const existingChat = await chatQueries.getChatBySlackThread(ctx.thread.id);
		const unseenMessages = fetchUnseenMessages
			? await this._getUnseenSlackMessages(ctx.thread.id, ctx.userMessage.id, Boolean(existingChat))
			: null;
		const messageText = unseenMessages
			? `[Previous messages in this Slack thread]\n${unseenMessages}\n\n[Your message]\n${text}`
			: text;

		if (existingChat) {
			await chatQueries.upsertMessage({
				role: 'user',
				parts: [{ type: 'text', text: messageText }],
				chatId: existingChat.id,
				senderUserId: ctx.user!.id,
				source: 'slack',
			});
			ctx.chatId = existingChat.id;
			ctx.isNewChat = false;
			return;
		}

		const title = createChatTitle({ text });
		const [createdChat] = await chatQueries.createChat(
			{ title, userId: ctx.user!.id, projectId: this.projectId, slackThreadId: ctx.thread.id },
			{ text: messageText, source: 'slack' },
		);
		ctx.chatId = createdChat.id;
		ctx.isNewChat = true;
	}

	private async _getUnseenSlackMessages(
		threadId: string,
		currentMessageId: string,
		isChatLinked: boolean,
	): Promise<string | null> {
		const { channelId, threadTs } = parseSlackThreadId(threadId);
		if (!channelId || !threadTs) {
			return null;
		}

		try {
			const result = await this._slackClient.conversations.replies({
				channel: channelId,
				ts: threadTs,
			});
			const messages = this._extractUnseenMessages(result?.messages ?? [], currentMessageId, isChatLinked);
			if (messages.length === 0) {
				return null;
			}
			const userNames = await this._resolveUserNames(messages);
			return this._formatThreadMessages(messages, userNames);
		} catch (error) {
			logger.error(`Failed to fetch Slack thread history: ${String(error)}`, {
				source: 'system',
				context: { threadId },
			});
			return null;
		}
	}

	/**
	 * A chat already linked to the thread holds everything up to nao's last message there, so only what
	 * came after is unseen. Otherwise the whole thread is, including what nao and other bots posted.
	 */
	private _extractUnseenMessages(
		allMessages: SlackReplyMessage[],
		currentMessageId: string,
		isChatLinked: boolean,
	): SlackReplyMessage[] {
		const currentIndex = allMessages.findIndex((msg) => msg.ts === currentMessageId);
		if (currentIndex === -1) {
			return [];
		}
		const priorMessages = allMessages.slice(0, currentIndex).filter((msg) => msg.text?.trim());
		if (!isChatLinked) {
			return priorMessages;
		}
		const lastOwnIndex = this._findLastOwnMessageIndex(priorMessages);
		return priorMessages.slice(lastOwnIndex + 1);
	}

	private _findLastOwnMessageIndex(messages: SlackReplyMessage[]): number {
		for (let i = messages.length - 1; i >= 0; i--) {
			if (this._isOwnMessage(messages[i])) {
				return i;
			}
		}
		return -1;
	}

	private _isOwnMessage(message: SlackReplyMessage): boolean {
		const botUserId = this._bot.getAdapter('slack').botUserId;
		if (botUserId) {
			return message.user === botUserId;
		}
		return !!message.bot_id || (message as { subtype?: string }).subtype === 'bot_message';
	}

	private async _resolveUserNames(messages: SlackReplyMessage[]): Promise<Map<string, string>> {
		const userIds = [...new Set(messages.map((m) => m.user).filter((u): u is string => !!u))];
		const entries = await Promise.all(
			userIds.map(async (userId): Promise<[string, string]> => {
				const slackUser = await this._getSlackUser(userId);
				return [userId, slackUser?.real_name || slackUser?.name || userId];
			}),
		);
		return new Map(entries);
	}

	private _formatThreadMessages(messages: SlackReplyMessage[], userNames: Map<string, string>): string {
		const botUserId = this._bot.getAdapter('slack').botUserId;
		return messages
			.map((msg) => {
				const name = msg.user ? userNames.get(msg.user) || msg.user : msg.bot_profile?.name || 'Bot';
				const text = botUserId ? stripSlackBotMentions(msg.text || '', botUserId) : (msg.text || '').trim();
				return `${name}: ${text}`;
			})
			.join('\n');
	}

	private async _isThreadStarter(threadId: string): Promise<boolean> {
		const { channelId, threadTs } = parseSlackThreadId(threadId);
		if (!channelId || !threadTs) {
			return false;
		}
		try {
			const result = await this._slackClient.conversations.replies({
				channel: channelId,
				ts: threadTs,
				limit: 2,
			});
			return (result?.messages?.length ?? 0) <= 1;
		} catch {
			return false;
		}
	}

	private async _handleStreamAgent(
		chat: UIChat,
		ctx: ConversationContext,
		activeStream: SlackActiveStream,
	): Promise<void> {
		const { agent, stream } = await this._createAgentStream(chat, ctx);
		activeStream.agent = agent;
		if (activeStream.stopRequested) {
			agent.stop();
		}
		await this._readStreamAndUpdateSlackMessage(stream, ctx, activeStream);
		await this._deletePreviousCompletionCard(ctx.thread.id);
		if (!this._getSlackStreamMessageTs(ctx)) {
			return;
		}

		const chatUrl = new URL(ctx.chatId, this._redirectUrl).toString();
		const { channelId } = this._getSlackMessageDestination(ctx);
		const hiddenTables = countHiddenTableNotices(this._getSlackStreamState(ctx).lastDeliveredChildren);
		const appName = await getAppName();
		const messageTs = await this._postSlackCard(
			ctx,
			createCompletionCard(chatUrl, { hiddenTables, appName }).children,
		);
		this._lastCompletionCard.set(ctx.thread.id, { channelId, messageTs, chatUrl, hiddenTables });
	}

	/** Feedback buttons always rate the latest assistant message, so only the newest answer may carry them. */
	private async _deletePreviousCompletionCard(threadId: string): Promise<void> {
		const previousCompletion = this._lastCompletionCard.get(threadId);
		if (!previousCompletion) {
			return;
		}
		this._lastCompletionCard.delete(threadId);
		await this._slackClient.chat.delete({
			channel: previousCompletion.channelId,
			ts: previousCompletion.messageTs,
		});
	}

	private async _createAgentStream(
		chat: UIChat,
		ctx: ConversationContext,
	): Promise<{
		agent: Awaited<ReturnType<typeof agentService.create>>;
		stream: ReadableStream<InferUIMessageChunk<UIMessage>>;
	}> {
		const agent = await agentService.create(
			{ ...chat, userId: ctx.user!.id, projectId: this.projectId },
			this._modelSelection,
			messagingAgent('slack'),
			{ billingAccessVerifiedProjectId: this.projectId },
		);
		ctx.modelId = agent.getModelId();
		return {
			agent,
			stream: agent.stream(chat.messages, {
				timezone: ctx.timezone,
				tracking: { isNewChat: ctx.isNewChat, domainHost: new URL(this._redirectUrl).host },
			}),
		};
	}

	private async _readStreamAndUpdateSlackMessage(
		stream: ReadableStream<InferUIMessageChunk<UIMessage>>,
		ctx: ConversationContext,
		activeStream: SlackActiveStream,
	): Promise<StreamState> {
		const state: StreamState = {
			renderedToolCallIds: new Set(),
			sqlOutputs: new Map(),
			lastUpdateAt: Date.now(),
			toolGroup: new Map(),
			toolGroupBlockIndex: -1,
		};

		const handledToolResultIds = new Set<string>();
		for await (const uiMessage of readUIMessageStream<UIMessage>({ stream, terminateOnError: true })) {
			const part = uiMessage.parts[uiMessage.parts.length - 1];
			if (!part) {
				continue;
			}
			if (part.type.startsWith('tool-') && !EXCLUDED_TOOLS.includes(part.type)) {
				await this._handleCollapsibleToolPart(
					part as Extract<UIMessagePart, { toolCallId: string }>,
					state,
					ctx,
				);
			}
			if (part.type === 'text') {
				this._flushToolGroup(state, ctx);
				const allText = uiMessage.parts
					.filter(
						(messagePart): messagePart is Extract<UIMessagePart, { type: 'text' }> =>
							messagePart.type === 'text',
					)
					.map((messagePart) => messagePart.text)
					.join('\n\n');
				await this._handleTextPart(allText, state, ctx);
			} else if (part.type === 'tool-clarification') {
				await this._handleClarificationPart(part, state, ctx);
			}
			await this._handleNewToolResults(uiMessage.parts, handledToolResultIds, state, ctx);
		}

		await this._sendFinalText(ctx, activeStream);
		return state;
	}

	/**
	 * Parallel tool calls finish while a sibling is still the last part, so every part is scanned
	 * and each finished result is handled once, in order (queries before the charts that use them).
	 */
	private async _handleNewToolResults(
		parts: UIMessagePart[],
		handledToolResultIds: Set<string>,
		state: StreamState,
		ctx: ConversationContext,
	): Promise<void> {
		for (const part of parts) {
			if (
				!('toolCallId' in part) ||
				part.state !== 'output-available' ||
				handledToolResultIds.has(part.toolCallId)
			) {
				continue;
			}
			handledToolResultIds.add(part.toolCallId);
			await this._handleToolResult(part, state, ctx);
		}
	}

	private async _handleToolResult(part: UIMessagePart, state: StreamState, ctx: ConversationContext): Promise<void> {
		if (isQueryResultPart(part)) {
			this._handleSqlPart(part, state);
		} else if (part.type === 'tool-display_chart') {
			await this._handleChartPart(part, state, ctx);
		} else if (part.type === 'tool-display_map') {
			await this._handleMapPart(part, state, ctx);
		} else if (part.type === 'tool-story') {
			await this._handleStoryPart(part, state, ctx);
		} else if (part.type === 'tool-write') {
			await this._handleWritePart(part, state, ctx);
		}
	}

	private async _handleClarificationPart(
		part: Extract<UIMessagePart, { type: 'tool-clarification' }>,
		state: StreamState,
		ctx: ConversationContext,
	): Promise<void> {
		if (part.state === 'input-streaming' || !part.input || state.renderedToolCallIds.has(part.toolCallId)) {
			return;
		}
		state.renderedToolCallIds.add(part.toolCallId);
		this._closeCurrentTextRun(ctx);
		ctx.blocks.push(...createTextBlocks(formatClarificationText(part.input.question, part.input.options)));
		await this._editConversationCard(ctx, ctx.blocks);
	}

	private async _handleTextPart(text: string, state: StreamState, ctx: ConversationContext): Promise<void> {
		this._updateTextBlock(text, ctx);
		if (Date.now() - state.lastUpdateAt < UPDATE_INTERVAL_MS || !text) {
			return;
		}
		await this._editConversationCard(ctx, ctx.blocks);
		state.lastUpdateAt = Date.now();
	}

	private _handleSqlPart(part: Extract<UIMessagePart, { type: QueryResultPartType }>, state: StreamState): void {
		if (part.state !== 'output-available') {
			return;
		}
		if (part.output.id && part.output.data) {
			state.sqlOutputs.set(part.output.id, { name: part.input.name ?? null, rows: part.output.data });
		}
	}

	private async _handleChartPart(
		part: Extract<UIMessagePart, { type: 'tool-display_chart' }>,
		state: StreamState,
		ctx: ConversationContext,
	): Promise<void> {
		if (part.state !== 'output-available' || state.renderedToolCallIds.has(part.toolCallId)) {
			return;
		}
		if (!part.output?.success) {
			return;
		}
		const sqlOutput = await resolveChatSqlOutput(state, ctx.chatId, part.input.query_id);
		if (!sqlOutput) {
			return;
		}
		try {
			if (displayChart.isTableInput(part.input)) {
				await this._handleTablePart(part, sqlOutput, state, ctx);
				return;
			}
			const displaySettings = await projectQueries.getDisplaySettings(this.projectId);
			const chartInput = { config: part.input, data: sqlOutput.rows, dateFormat: displaySettings.dateFormat };
			if (await this._pushNativeChart(chartInput, part.toolCallId, state, ctx)) {
				return;
			}

			const png = generateChartImage(chartInput);
			const chartId = await chartImageQueries.saveChart(part.toolCallId, png.toString('base64'));
			state.renderedToolCallIds.add(part.toolCallId);

			if (this._config.transportMode === 'socket') {
				await this._uploadChartImageFile(png, sqlOutput.name, ctx);
				return;
			}

			const imageUrl = new URL(`c/${ctx.chatId}/${chartId}.png`, this._redirectUrl).toString();
			this._closeCurrentTextRun(ctx);
			ctx.blocks.push(createImageBlock(imageUrl));
			await this._editConversationCard(ctx, ctx.blocks);
		} catch (error) {
			logger.error(`Chart image generation failed: ${String(error)}`, {
				source: 'system',
				context: { chatId: ctx.chatId, toolCallId: part.toolCallId },
			});
		}
	}

	/** Slack allows one table block per message, so tool tables are posted separately; streamed text remains earlier in thread order. */
	private async _handleTablePart(
		part: Extract<UIMessagePart, { type: 'tool-display_chart' }>,
		sqlOutput: SqlOutput,
		state: StreamState,
		ctx: ConversationContext,
	): Promise<void> {
		const title = part.input?.title ?? sqlOutput.name ?? 'Results';
		const chatUrl = new URL(ctx.chatId, this._redirectUrl).toString();
		const appName = await getAppName();
		await this._postSlackCard(ctx, createSlackDataTable(title, sqlOutput.rows, chatUrl, appName));
		state.renderedToolCallIds.add(part.toolCallId);
	}

	private async _handleStoryPart(
		part: Extract<UIMessagePart, { type: 'tool-story' }>,
		state: StreamState,
		ctx: ConversationContext,
	): Promise<void> {
		if (
			part.state !== 'output-available' ||
			!part.output.success ||
			!part.output.story_id ||
			state.renderedToolCallIds.has(part.toolCallId)
		) {
			return;
		}
		const storyId = part.output.story_id;
		const slackState = this._getSlackStreamState(ctx);
		if (slackState.renderedStoryIds.has(storyId)) {
			return;
		}

		try {
			const story = await storyQueries.getStoryById(storyId);
			const customStory = story?.format === 'custom' ? story : null;
			if ((part.output.format === 'custom' || customStory) && part.input.action !== 'publish') {
				return;
			}
			const appName = await getAppName();
			const storyUrl = new URL(storyPath(storyId), this._redirectUrl).toString();
			const card = createNotificationCard(
				`**${part.output.title}**`,
				[{ url: storyUrl, label: `📖 View story in ${appName}` }],
				appName,
			);
			const preview = await this._renderStoryPreview(
				{
					title: part.output.title,
					code: part.output.code,
					story,
					toolCallId: part.toolCallId,
				},
				ctx,
			);
			await this._postStoryCard(ctx, card.children, preview);
			slackState.renderedStoryIds.add(storyId);
			state.renderedToolCallIds.add(part.toolCallId);
		} catch (error) {
			logger.error(`Story card rendering failed: ${String(error)}`, {
				source: 'system',
				context: { chatId: ctx.chatId, toolCallId: part.toolCallId },
			});
		}
	}

	private async _postStoryCard(
		ctx: ConversationContext,
		children: ConversationContext['blocks'],
		preview: SlackFileUpload | null,
	): Promise<void> {
		if (!preview) {
			await this._postSlackCard(ctx, children);
			return;
		}
		try {
			const upload = await this._slackClient.filesUploadV2({
				filename: preview.filename,
				title: preview.title,
				file: preview.content,
			});
			const fileId = upload.files.flatMap((result) => result.files ?? []).find((file) => file.id)?.id;
			if (!fileId) {
				throw new Error('Slack did not return an ID for the uploaded Story preview.');
			}
			const { channelId, threadTs } = this._getSlackMessageDestination(ctx);
			const args: ChatPostMessageArguments = {
				channel: channelId,
				...(threadTs ? { thread_ts: threadTs } : {}),
				text: buildSlackCardNotificationText(children, await getAppName()),
				blocks: [
					{
						type: 'image',
						slack_file: { id: fileId },
						alt_text: preview.title ?? 'Story preview',
					},
					...toSlackBlocks(children),
				],
			};
			const result = await runEffect(
				fromPromise(() => this._slackClient.chat.postMessage(args)).pipe(
					Effect.retry({
						schedule: Schedule.spaced(SLACK_FILE_POST_RETRY_MS).pipe(
							Schedule.upTo({ duration: SLACK_FILE_POST_TIMEOUT_MS }),
						),
						while: isRecoverableSlackPayloadError,
					}),
				),
			);
			if (!result.ok || !result.ts) {
				throw new Error(result.error ?? 'Slack did not return a timestamp for the Story card.');
			}
		} catch (error) {
			logger.error(`Story preview upload failed: ${String(error)}`, {
				source: 'system',
				context: { chatId: ctx.chatId },
			});
			await this._postSlackCard(ctx, children);
		}
	}

	private async _renderStoryPreview(
		previewInput: {
			title: string;
			code: string;
			story: DBStory | null;
			toolCallId: string;
		},
		ctx: ConversationContext,
	): Promise<SlackFileUpload | null> {
		try {
			let content: Buffer | null;
			let filename: string;
			if (previewInput.story?.format === 'custom') {
				if (!ctx.user) {
					return null;
				}
				const thumbnail = (await canShowStoredCustomStoryThumbnail(previewInput.story.id, ctx.user.id))
					? ((await getOrRenderCustomStoryThumbnail(previewInput.story, 'light'))?.image ?? null)
					: await getViewerCustomStoryThumbnail(previewInput.story, ctx.user.id, 'light');
				content = thumbnail
					? await renderSlackStoryPreview({
							title: previewInput.title,
							thumbnail,
							frontendUrl: this._redirectUrl,
						})
					: null;
				filename = 'story-preview.png';
			} else {
				const summary = extractStorySummary(previewInput.code);
				const canShowStoredData =
					previewInput.story &&
					ctx.user &&
					(await canShowStoredCustomStoryThumbnail(previewInput.story.id, ctx.user.id));
				const [storyWithPreview] =
					canShowStoredData && previewInput.story
						? await withKpiPreviewData([{ ...previewInput.story, summary }], (story) => story.id)
						: [];
				content = await renderSlackStoryPreview({
					title: previewInput.title,
					summary,
					queryData: storyWithPreview?.kpiPreviewData ?? null,
					frontendUrl: this._redirectUrl,
				});
				filename = 'story-preview.png';
			}
			if (!content) {
				return null;
			}
			return { filename, title: previewInput.title, content };
		} catch (error) {
			logger.error(`Story preview rendering failed: ${String(error)}`, {
				source: 'system',
				context: { chatId: ctx.chatId, toolCallId: previewInput.toolCallId },
			});
			return null;
		}
	}

	/** Posts a hoverable Slack chart; returns false when it does not fit or was not delivered, so the caller sends a PNG. */
	private async _pushNativeChart(
		chartInput: SlackNativeChartInput,
		toolCallId: string,
		state: StreamState,
		ctx: ConversationContext,
	): Promise<boolean> {
		const nativeChart = hasRoomForSlackNativeChart(ctx.blocks) ? buildSlackNativeChart(chartInput) : null;
		if (!nativeChart || this._getSlackStreamState(ctx).payloadRejected) {
			return false;
		}
		this._closeCurrentTextRun(ctx);
		ctx.blocks.push(nativeChart);
		if (!(await this._editConversationCard(ctx, ctx.blocks))) {
			ctx.blocks.splice(ctx.blocks.indexOf(nativeChart), 1);
			return false;
		}
		state.renderedToolCallIds.add(toolCallId);
		return true;
	}

	private async _handleMapPart(
		part: Extract<UIMessagePart, { type: 'tool-display_map' }>,
		state: StreamState,
		ctx: ConversationContext,
	): Promise<void> {
		if (
			part.state !== 'output-available' ||
			!part.output.success ||
			state.renderedToolCallIds.has(part.toolCallId)
		) {
			return;
		}
		state.renderedToolCallIds.add(part.toolCallId);
		await resolveChatSqlOutput(state, ctx.chatId, part.input.query_id);
		const png = await renderMapImage(part, state, this.projectId, {
			chatId: ctx.chatId,
			toolCallId: part.toolCallId,
		});
		if (!png) {
			await this._pushMapLinkCard(part, ctx);
			return;
		}
		try {
			const mapId = await chartImageQueries.saveChart(part.toolCallId, png.toString('base64'));
			if (this._config.transportMode === 'socket') {
				await this._uploadChartImageFile(png, part.input.title, ctx);
				return;
			}
			const imageUrl = new URL(`c/${ctx.chatId}/${mapId}.png`, this._redirectUrl).toString();
			this._closeCurrentTextRun(ctx);
			ctx.blocks.push(createImageBlock(imageUrl));
			await this._editConversationCard(ctx, ctx.blocks);
		} catch (error) {
			logger.error(`Map image rendering failed: ${String(error)}`, {
				source: 'system',
				context: { chatId: ctx.chatId, toolCallId: part.toolCallId },
			});
			await this._pushMapLinkCard(part, ctx);
		}
	}

	private async _pushMapLinkCard(
		part: Extract<UIMessagePart, { type: 'tool-display_map' }>,
		ctx: ConversationContext,
	): Promise<void> {
		if (part.state !== 'output-available') {
			return;
		}
		try {
			const chatUrl = new URL(ctx.chatId, this._redirectUrl).toString();
			const appName = await getAppName();
			this._closeCurrentTextRun(ctx);
			ctx.blocks.push(...createMapLinkCard(part.input.title, chatUrl, appName));
			await this._editConversationCard(ctx, ctx.blocks);
		} catch (error) {
			logger.error(`Map link card failed: ${String(error)}`, {
				source: 'system',
				context: { chatId: ctx.chatId, toolCallId: part.toolCallId },
			});
		}
	}

	private async _uploadChartImageFile(png: Buffer, name: string | null, ctx: ConversationContext): Promise<void> {
		const filename = name ? `${name.toLowerCase().replace(/\s+/g, '_')}.png` : 'chart.png';
		await this._uploadFileToThread({ filename, content: png }, ctx);
	}

	private async _handleWritePart(
		part: Extract<UIMessagePart, { type: 'tool-write' }>,
		state: StreamState,
		ctx: ConversationContext,
	): Promise<void> {
		if (part.state !== 'output-available' || state.renderedToolCallIds.has(part.toolCallId) || !ctx.user) {
			return;
		}
		state.renderedToolCallIds.add(part.toolCallId);
		if (isStoriesPath(part.output.path)) {
			return;
		}
		try {
			const content = await readUserFileBytes(
				{ projectId: this.projectId, userId: ctx.user.id },
				toStorageRelativePath(part.output.path),
			);
			await this._uploadFileToThread({ filename: basename(part.output.path), content }, ctx);
		} catch (error) {
			logger.error(`Written file upload failed: ${String(error)}`, {
				source: 'system',
				context: { chatId: ctx.chatId, toolCallId: part.toolCallId, path: part.output.path },
			});
		}
	}

	private async _uploadFileToThread(file: SlackFileUpload, ctx: ConversationContext): Promise<void> {
		const { channelId, threadTs } = parseSlackThreadId(ctx.thread.id);
		const upload = {
			channel_id: channelId!,
			filename: file.filename,
			title: file.title,
			file: file.content,
		};
		if (threadTs) {
			await this._slackClient.files.uploadV2({ ...upload, thread_ts: threadTs });
			return;
		}
		await this._slackClient.files.uploadV2(upload);
	}

	private async _handleCollapsibleToolPart(
		part: Extract<UIMessagePart, { toolCallId: string }>,
		state: StreamState,
		ctx: ConversationContext,
	): Promise<void> {
		if (part.state === 'input-streaming') {
			return;
		}

		const entry: ToolCallEntry = {
			type: part.type,
			input: ('input' in part ? part.input : {}) as Record<string, string>,
			toolCallId: part.toolCallId,
		};

		state.toolGroup.set(part.toolCallId, entry);

		if (state.toolGroupBlockIndex === -1 || state.toolGroupBlockIndex >= ctx.blocks.length) {
			state.toolGroupBlockIndex = ctx.blocks.length;
			ctx.blocks.push(createLiveToolCall(state.toolGroup));
		} else {
			ctx.blocks[state.toolGroupBlockIndex] = createLiveToolCall(state.toolGroup);
		}

		if (Date.now() - state.lastUpdateAt >= UPDATE_INTERVAL_MS) {
			await this._editConversationCard(ctx, ctx.blocks);
			state.lastUpdateAt = Date.now();
		}
	}

	private _flushToolGroup(state: StreamState, ctx: ConversationContext): void {
		if (state.toolGroup.size === 0) {
			return;
		}
		if (state.toolGroupBlockIndex >= 0 && state.toolGroupBlockIndex < ctx.blocks.length) {
			ctx.blocks[state.toolGroupBlockIndex] = createSummaryToolCalls(state.toolGroup);
		}
		state.toolGroup = new Map();
		state.toolGroupBlockIndex = -1;
		this._closeCurrentTextRun(ctx);
	}

	private _closeCurrentTextRun(ctx: ConversationContext): void {
		const streamState = this._getSlackStreamState(ctx);
		const sourceEnd = streamState.latestSourceText.length;
		const sourceText = streamState.latestSourceText.slice(streamState.textRunStart, sourceEnd);
		const emptyRunBlockIndex =
			streamState.emptyRunBlockIndex === -1 ? ctx.blocks.length : streamState.emptyRunBlockIndex;
		if (ctx.textBlockIndex !== -1 || sourceText.trim()) {
			streamState.closedTextRuns.push({
				blockIndex: ctx.textBlockIndex === -1 ? emptyRunBlockIndex : ctx.textBlockIndex,
				blockCount: ctx.textBlockIndex === -1 ? 0 : ctx.textBlockCount,
				sourceStart: streamState.textRunStart,
				sourceEnd,
			});
		}
		if (streamState.tableStateAtRunEnd) {
			streamState.tableStateAtRunStart = streamState.tableStateAtRunEnd;
		}
		streamState.tableStateAtRunEnd = null;
		streamState.emptyRunBlockIndex = -1;
		streamState.textRunStart = streamState.latestSourceText.length;
		ctx.textBlockIndex = -1;
		ctx.textBlockCount = 0;
	}

	private async _sendFinalText(ctx: ConversationContext, activeStream: SlackActiveStream): Promise<void> {
		const streamState = this._getSlackStreamState(ctx);
		const chatUrl = new URL(ctx.chatId, this._redirectUrl).toString();
		const appName = await getAppName();
		const tableState = createSlackTableRenderState();
		const replacements: {
			blockIndex: number;
			blockCount: number;
			blocks: ReturnType<typeof createTextBlocks>;
			sourceStart: number;
			updatesOpenRunCount: boolean;
		}[] = [];
		for (const run of streamState.closedTextRuns) {
			replacements.push({
				blockIndex: run.blockIndex,
				blockCount: run.blockCount,
				blocks: createTextBlocks(streamState.latestSourceText.slice(run.sourceStart, run.sourceEnd), {
					balanceIncompleteCodeFence: activeStream.stopRequested,
					truncation: { kind: 'link', url: chatUrl },
					tableState,
					appName,
				}),
				sourceStart: run.sourceStart,
				updatesOpenRunCount: false,
			});
		}
		const openRunText = streamState.latestSourceText.slice(streamState.textRunStart);
		const emptyRunBlockIndex =
			streamState.emptyRunBlockIndex === -1 ? ctx.blocks.length : streamState.emptyRunBlockIndex;
		if (ctx.textBlockIndex !== -1 || openRunText.trim()) {
			replacements.push({
				blockIndex: ctx.textBlockIndex === -1 ? emptyRunBlockIndex : ctx.textBlockIndex,
				blockCount: ctx.textBlockIndex === -1 ? 0 : ctx.textBlockCount,
				blocks: createTextBlocks(openRunText, {
					balanceIncompleteCodeFence: activeStream.stopRequested,
					truncation: { kind: 'link', url: chatUrl },
					tableState,
					appName,
				}),
				sourceStart: streamState.textRunStart,
				updatesOpenRunCount: ctx.textBlockIndex !== -1,
			});
		}
		replacements.sort((left, right) => right.blockIndex - left.blockIndex || right.sourceStart - left.sourceStart);
		for (const replacement of replacements) {
			if (replacement.blocks.length > 0) {
				ctx.blocks.splice(replacement.blockIndex, replacement.blockCount, ...replacement.blocks);
				if (replacement.updatesOpenRunCount) {
					ctx.textBlockCount = replacement.blocks.length;
				}
			}
		}
		if (ctx.blocks.length > 0) {
			await this._editConversationCard(ctx, ctx.blocks, true);
		} else if (activeStream.stopRequested) {
			await this._editConversationCard(ctx, [createTextBlock('_Generation stopped._')], true);
		} else {
			await this._deleteConversationCard(ctx);
		}
	}

	/**
	 * An empty answer is a deliberate silence (e.g. a rule telling the agent not to reply), so leave no trace.
	 * If Slack refuses the delete, settle the card instead so it never stays stuck on "answering".
	 */
	private async _deleteConversationCard(ctx: ConversationContext): Promise<void> {
		const streamState = this._getSlackStreamState(ctx);
		if (!streamState.messageTs) {
			return;
		}
		const { channelId } = this._getSlackMessageDestination(ctx);
		try {
			await this._slackClient.chat.delete({ channel: channelId, ts: streamState.messageTs });
		} catch (error) {
			logger.warn(`Failed to delete Slack answering card after an empty answer: ${String(error)}`, {
				source: 'system',
				context: { chatId: ctx.chatId, threadId: ctx.thread.id, messageTs: streamState.messageTs },
			});
			await this._editConversationCard(ctx, [createTextBlock('_No response._')], true);
		}
		streamState.messageTs = null;
	}

	private _updateTextBlock(
		text: string,
		ctx: ConversationContext,
		options: { truncation?: TruncationNotice } = { truncation: { kind: 'hidden' } },
	): void {
		const streamState = this._getSlackStreamState(ctx);
		streamState.latestSourceText = stripAssistantTags(text);
		const visibleText = streamState.latestSourceText.slice(streamState.textRunStart);
		const tableState = { ...streamState.tableStateAtRunStart };
		const blocks = createTextBlocks(visibleText, {
			...options,
			balanceIncompleteCodeFence: true,
			tableState,
		});
		streamState.tableStateAtRunEnd = tableState;
		if (blocks.length === 0) {
			if (visibleText.trim() && streamState.emptyRunBlockIndex === -1) {
				streamState.emptyRunBlockIndex = ctx.blocks.length;
			}
			return;
		}
		if (ctx.textBlockIndex === -1) {
			ctx.textBlockIndex = ctx.blocks.length;
			ctx.blocks.push(...blocks);
		} else {
			ctx.blocks.splice(ctx.textBlockIndex, ctx.textBlockCount, ...blocks);
		}
		ctx.textBlockCount = blocks.length;
	}

	private async _getLastAssistantMessageId(threadId: string): Promise<string | null> {
		const chat = await chatQueries.getChatBySlackThread(threadId);
		if (!chat) {
			return null;
		}
		return chatQueries.getLastAssistantMessageId(chat.id);
	}

	private _stopActiveAgent(chatId: string): boolean {
		const agent = agentService.get(chatId);
		if (!agent) {
			return false;
		}
		agent.stop();
		return true;
	}
}

class SlackService {
	private _bots: Map<string, ProjectSlackBot> = new Map();

	constructor() {}

	public async postMessage(
		projectId: string,
		channelId: string,
		text: string,
		options: SlackPostMessageOptions = {},
	): Promise<SlackPostMessageResult> {
		const config = await getProjectSlackConfig(projectId);
		if (!config) {
			throw new Error('Slack is not configured for this project.');
		}

		const bot = await this._getOrCreateBot(config);
		const threadTs = options.threadId ? parseSlackThreadTs(options.threadId) : undefined;
		const result = await bot.postMessage(channelId, text, threadTs);

		if (!threadTs) {
			if (options.chatId) {
				await chatQueries.attachSlackThread(options.chatId, result.threadId);
			}
			if (options.subscribeThread ?? !!options.chatId) {
				await bot.subscribeThread(result.threadId);
			}
		}
		return result;
	}

	public async uploadFiles(projectId: string, threadId: string, files: SlackFileUpload[]): Promise<void> {
		if (files.length === 0) {
			return;
		}
		const config = await getProjectSlackConfig(projectId);
		if (!config) {
			throw new Error('Slack is not configured for this project.');
		}
		const bot = await this._getOrCreateBot(config);
		await bot.uploadFiles(threadId, files);
	}

	public async sendDirectMessageByEmail(
		projectId: string,
		email: string,
		text: string,
		files: SlackFileUpload[] = [],
		button?: { url: string; label: string },
		unsubscribeUrl?: string,
	): Promise<void> {
		const config = await getProjectSlackConfig(projectId);
		if (!config) {
			return;
		}
		const bot = await this._getOrCreateBot(config);
		try {
			await bot.sendDirectMessageByEmail(email, text, files, button, unsubscribeUrl);
		} catch (error) {
			if (isMissingScopeError(error)) {
				if (!config.dmScopeMissing) {
					await setSlackDmScopeMissing(projectId, true);
				}
				throw new Error(
					`Slack bot token is missing a required scope for direct messages. Reinstall the Slack app to grant it. (${describeSlackScopeError(error)})`,
					{ cause: error },
				);
			}
			throw error;
		}
		if (config.dmScopeMissing) {
			await setSlackDmScopeMissing(projectId, false);
		}
	}

	public async getWebhooks(config: SlackConfig): Promise<SlackBotWebhooks | undefined> {
		const bot = await this._getOrCreateBot(config);
		return bot.webhooks;
	}

	public async startSocketModeForAllProjects(): Promise<void> {
		try {
			const configs = await listSocketModeSlackConfigs();
			for (const config of configs) {
				try {
					const bot = await this._getOrCreateBot(config);
					await bot.startSocketMode();
				} catch (error) {
					logger.error(
						`Failed to start Slack socket mode for project ${config.projectId}: ${String(error)}`,
						{
							source: 'system',
							context: { projectId: config.projectId },
						},
					);
				}
			}
		} catch (error) {
			logger.error(`Failed to enumerate Slack socket mode projects: ${String(error)}`, {
				source: 'system',
			});
		}
	}

	public async syncProjectSocketMode(config: SlackConfig | null, projectId: string): Promise<void> {
		const existing = this._bots.get(projectId);
		if (!config || config.transportMode !== 'socket') {
			if (existing) {
				await existing.stopSocketMode();
			}
			return;
		}
		const bot = await this._getOrCreateBot(config);
		await bot.stopSocketMode();
		await bot.startSocketMode();
	}

	public async stopProject(projectId: string): Promise<void> {
		const existing = this._bots.get(projectId);
		if (!existing) {
			return;
		}
		await existing.dispose();
		this._bots.delete(projectId);
	}

	private async _getOrCreateBot(config: SlackConfig): Promise<ProjectSlackBot> {
		const existing = this._bots.get(config.projectId);
		if (existing && !this._configChanged(existing.config, config)) {
			return existing;
		}
		if (existing) {
			this._bots.delete(config.projectId);
			try {
				await existing.dispose();
			} catch (error) {
				logger.warn(`Failed to dispose previous Slack bot for project ${config.projectId}: ${String(error)}`, {
					source: 'system',
					context: { projectId: config.projectId },
				});
			}
		}
		const bot = new ProjectSlackBot(config);
		this._bots.set(config.projectId, bot);
		return bot;
	}

	private _configChanged(previous: SlackConfig, next: SlackConfig): boolean {
		return (
			previous.botToken !== next.botToken ||
			previous.signingSecret !== next.signingSecret ||
			previous.redirectUrl !== next.redirectUrl ||
			previous.transportMode !== next.transportMode ||
			previous.appToken !== next.appToken ||
			previous.replyMode !== next.replyMode ||
			previous.dmThreadsEnabled !== next.dmThreadsEnabled ||
			previous.autoCreateUsersEnabled !== next.autoCreateUsersEnabled ||
			previous.autoCreateUsersDomains.join('\0') !== next.autoCreateUsersDomains.join('\0') ||
			previous.modelSelection?.provider !== next.modelSelection?.provider ||
			previous.modelSelection?.modelId !== next.modelSelection?.modelId ||
			previous.modelSelection?.llmConfigId !== next.modelSelection?.llmConfigId
		);
	}
}

function getSlackThreadId(channelId: string, threadTs: string): string {
	return `slack:${channelId}:${threadTs}`;
}

function isMissingScopeError(error: unknown): boolean {
	const data = (error as { data?: { error?: string } })?.data;
	if (data?.error === 'missing_scope') {
		return true;
	}
	return String((error as { message?: string })?.message ?? error).includes('missing_scope');
}

/** Extracts the useful detail from a Slack scope error (which scope is needed) for admin-facing logs. */
function describeSlackScopeError(error: unknown): string {
	const data = (error as { data?: { error?: string; needed?: string; provided?: string } })?.data;
	if (data?.needed) {
		return `missing scope: ${data.needed}`;
	}
	if (data?.error) {
		return data.error;
	}
	return error instanceof Error ? error.message : String(error);
}

function parseSlackThreadId(threadId: string): { channelId?: string; threadTs?: string } {
	const [, channelId, threadTs] = threadId.split(':');
	return { channelId: channelId || undefined, threadTs: threadTs || undefined };
}

function parseSlackThreadTs(threadId: string): string | undefined {
	return parseSlackThreadId(threadId).threadTs;
}

function extractSlackUserMentionHandles(text: string): string[] {
	const handles = new Set<string>();
	forEachNonCodeText(text, (part) => {
		part.replace(SLACK_USER_MENTION_REGEX, (_match, _prefix: string, handle: string) => {
			const normalized = normalizeSlackHandle(handle);
			if (normalized && !RESERVED_SLACK_MENTIONS.has(normalized)) {
				handles.add(normalized);
			}
			return _match;
		});
	});
	return [...handles];
}

function replaceSlackUserMentionHandles(text: string, mentionByHandle: Map<string, string>): string {
	return text
		.split(CODE_SPAN_REGEX)
		.map((part, index) => {
			if (index % 2 === 1) {
				return part;
			}
			return part.replace(SLACK_USER_MENTION_REGEX, (match, prefix: string, handle: string) => {
				const normalized = normalizeSlackHandle(handle);
				const mention = normalized ? mentionByHandle.get(normalized) : null;
				return mention ? `${prefix}${mention}` : match;
			});
		})
		.join('');
}

function forEachNonCodeText(text: string, callback: (part: string) => void): void {
	text.split(CODE_SPAN_REGEX).forEach((part, index) => {
		if (index % 2 === 0) {
			callback(part);
		}
	});
}

function getSlackUserHandleCandidates(user: SlackUser): string[] {
	const profile = user.profile as
		| {
				display_name?: string;
				display_name_normalized?: string;
				real_name?: string;
				real_name_normalized?: string;
		  }
		| undefined;

	return [
		user.name,
		profile?.display_name,
		profile?.display_name_normalized,
		profile?.real_name,
		profile?.real_name_normalized,
	]
		.map((candidate) => normalizeSlackHandle(candidate))
		.filter((candidate): candidate is string => !!candidate);
}

function normalizeSlackHandle(handle: string | null | undefined): string | null {
	const normalized = handle?.trim().replace(/^@/, '').toLowerCase();
	return normalized || null;
}

export function isSlackNotInChannelError(error: unknown): boolean {
	if (!error || typeof error !== 'object') {
		return false;
	}
	const slackError = error as { data?: unknown; message?: unknown };
	const data = slackError.data;
	if (
		data &&
		typeof data === 'object' &&
		'error' in data &&
		(data as { error?: unknown }).error === 'not_in_channel'
	) {
		return true;
	}
	return typeof slackError.message === 'string' && slackError.message.toLowerCase().includes('not_in_channel');
}

export const slackService = new SlackService();
