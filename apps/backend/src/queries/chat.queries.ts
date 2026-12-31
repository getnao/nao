import { replaceChartAndQueryReferences, toChartMentionId, toQueryMentionId } from '@nao/shared';
import { pageRender } from '@nao/shared/tools';
import type {
	ChatFilterType,
	ChatGroupBy,
	CitationData,
	GroupedChatListResponse,
	LlmProvider,
	LlmSelectedModel,
} from '@nao/shared/types';
import {
	and,
	asc,
	count,
	desc,
	eq,
	exists,
	getTableColumns,
	gte,
	inArray,
	isNotNull,
	isNull,
	like,
	ne,
	notInArray,
	or,
	sql,
} from 'drizzle-orm';

import s, {
	DBChat,
	DBChatMessage,
	DBMessagePart,
	MessageFeedback,
	NewChat,
	NewMessagePart,
} from '../db/abstractSchema';
import { db } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';
import { lockForUpdate } from '../db/lock-for-update';
import { rows, runStepsInTransaction, type Steps, write } from '../db/query-steps';
import {
	ForkMetadata,
	MessageVersionInfo,
	StopReason,
	TokenUsage,
	UIChat,
	UIMessage,
	UIMessagePart,
} from '../types/chat';
import {
	applyChatFilters,
	buildChatGroups,
	deriveSourcePlatform,
	type EnrichedChat,
	type SourcePlatform,
} from '../utils/chat-list';
import { convertDBPartToUIPart, mapUIPartsToDBParts } from '../utils/chat-message-part-mappings';
import { toContainsLikePattern } from '../utils/like-pattern';
import { listKitVisuals } from '../utils/story-kit-jsx';
import { getErrorMessage } from '../utils/utils';
import * as executeSqlQueries from './execute-sql.queries';
import { listLockedUserGroupIdsOfMember } from './locked-user-groups';
import { canEnterSharedChatProject, sharedChatGrantsUser } from './shared-chat.queries';

const chatCreatedAtMs =
	dbConfig.dialect === Dialect.Postgres
		? sql<number>`(extract(epoch from ${s.chat.createdAt}) * 1000)`
		: sql<number>`${s.chat.createdAt}`;

const chatUpdatedAtMs =
	dbConfig.dialect === Dialect.Postgres
		? sql<number>`(extract(epoch from ${s.chat.updatedAt}) * 1000)`
		: sql<number>`${s.chat.updatedAt}`;

const sqlFalse = dbConfig.dialect === Dialect.Postgres ? sql<boolean>`false` : sql<boolean>`0`;

const isOnboardingExpr = sql<boolean>`exists(
	select 1 from ${s.chatMessage}
	where ${s.chatMessage.chatId} = ${s.chat.id}
	and ${s.chatMessage.source} = 'onboarding'
)`.mapWith(Boolean);

const sourcePlatformExpr = sql<SourcePlatform>`case
	when ${s.chat.slackThreadId} is not null then 'Slack'
	when ${s.chat.teamsThreadId} is not null then 'Teams'
	when ${s.chat.whatsappThreadId} is not null then 'WhatsApp'
	when ${s.chat.telegramThreadId} is not null then 'Telegram'
	when ${s.chat.mattermostThreadId} is not null then 'Mattermost'
	when ${s.chat.discordThreadId} is not null then 'Discord'
	when exists(
		select 1 from ${s.chatMessage}
		where ${s.chatMessage.chatId} = ${s.chat.id}
		and ${s.chatMessage.source} = 'mcp'
	) then 'MCP'
	when exists(
		select 1 from ${s.chatMessage}
		where ${s.chatMessage.chatId} = ${s.chat.id}
		and ${s.chatMessage.source} in ('contextRecommendations', 'context_recommendation')
	) then 'Context recommendations'
	when exists(
		select 1 from ${s.chatMessage}
		where ${s.chatMessage.chatId} = ${s.chat.id}
		and ${s.chatMessage.source} = 'admin'
	) then 'Admin'
	else 'Web'
end`;

export const listGroupedChats = async (
	userId: string,
	groupBy: ChatGroupBy,
	filters: ChatFilterType[],
): Promise<GroupedChatListResponse> => {
	const effective = filters.length === 0 || filters.includes('all') ? (['all'] as ChatFilterType[]) : filters;
	const needsShared = effective.includes('shared_with_me') || groupBy === 'ownership';

	const [ownItems, sharedItems] = await Promise.all([
		listOwnChats(userId),
		needsShared ? listSharedWithMeChats(userId) : Promise.resolve([]),
	]);

	const allItems = [...ownItems, ...sharedItems];
	const filtered = applyChatFilters(allItems, effective);
	return { groups: buildChatGroups(filtered, groupBy) };
};

async function listOwnChats(userId: string): Promise<EnrichedChat[]> {
	const rows = await db
		.select({
			id: s.chat.id,
			title: s.chat.title,
			isStarred: s.chat.isStarred,
			isOnboarding: isOnboardingExpr,
			createdAt: chatCreatedAtMs,
			updatedAt: chatUpdatedAtMs,
			kind: sql<'own'>`'own'`,
			projectId: s.chat.projectId,
			projectName: s.project.name,
			isSharedByMe: sql<boolean>`exists(select 1 from ${s.sharedChat} where ${s.sharedChat.chatId} = ${s.chat.id})`,
			ownerName: s.user.name,
			sourcePlatform: sourcePlatformExpr,
		})
		.from(s.chat)
		.innerJoin(s.project, eq(s.project.id, s.chat.projectId))
		.innerJoin(s.user, eq(s.user.id, s.chat.userId))
		.where(
			and(
				eq(s.chat.userId, userId),
				isNull(s.chat.deletedAt),
				isNotAutomationRunChat(),
				isNotPageScopedChat(),
				isNotTestChat(),
			),
		)
		.orderBy(desc(s.chat.updatedAt))
		.execute();
	return rows satisfies EnrichedChat[];
}

async function listSharedWithMeChats(userId: string): Promise<EnrichedChat[]> {
	const lockedGroupIds = await listLockedUserGroupIdsOfMember(userId);
	const rows = await db
		.select({
			id: s.sharedChat.chatId,
			title: s.chat.title,
			isStarred: sqlFalse,
			isOnboarding: isOnboardingExpr,
			createdAt: chatCreatedAtMs,
			updatedAt: chatUpdatedAtMs,
			kind: sql<'shared'>`'shared'`,
			shareId: s.sharedChat.id,
			projectId: s.chat.projectId,
			projectName: s.project.name,
			isSharedByMe: sqlFalse,
			ownerName: s.user.name,
			sourcePlatform: sourcePlatformExpr,
		})
		.from(s.sharedChat)
		.innerJoin(s.chat, eq(s.sharedChat.chatId, s.chat.id))
		.innerJoin(s.project, eq(s.project.id, s.chat.projectId))
		.innerJoin(s.user, eq(s.user.id, s.chat.userId))
		.where(
			and(
				isNull(s.chat.deletedAt),
				isNotAutomationRunChat(),
				isNotOnboardingChat(),
				isNotTestChat(),
				ne(s.chat.userId, userId),
				or(
					and(
						eq(s.sharedChat.visibility, 'project'),
						or(
							sql`exists(select 1 from ${s.projectMember} where ${s.projectMember.projectId} = ${s.chat.projectId} and ${s.projectMember.userId} = ${userId})`,
							sql`exists(select 1 from ${s.orgMember} where ${s.orgMember.orgId} = ${s.project.orgId} and ${s.orgMember.userId} = ${userId})`,
						),
					),
					and(eq(s.sharedChat.visibility, 'specific'), sharedChatGrantsUser(userId, lockedGroupIds)),
				),
			),
		)
		.orderBy(desc(s.chat.updatedAt))
		.execute();
	return rows satisfies EnrichedChat[];
}

/** Return the chat with its messages as well as the user id for ownership check. */
export const getChat = async (
	chatId: string,
	opts: {
		includeFeedback?: boolean;
		queryResultPreviews?: boolean;
	} = {
		includeFeedback: false,
	},
): Promise<[UIChat, userId: string] | []> => {
	const [[chat], result] = await Promise.all([
		db
			.select()
			.from(s.chat)
			.where(and(eq(s.chat.id, chatId), isNull(s.chat.deletedAt)))
			.execute(),
		selectActiveMessageRows(chatId, opts),
	]);
	if (!chat || result.length === 0) {
		return [];
	}

	const messages = await withStoryIds(chatId, withPageCharts(aggregateChatMessagParts(result)));
	const versionInfoMap = await buildVersionInfoMap(chatId);
	const messagesWithVersions = messages.map((message) =>
		versionInfoMap.has(message.id) ? { ...message, versionInfo: versionInfoMap.get(message.id) } : message,
	);
	return [
		{
			id: chatId,
			projectId: chat.projectId,
			title: chat.title,
			isStarred: chat.isStarred,
			isOnboarding: messages.some((message) => message.source === 'onboarding'),
			createdAt: chat.createdAt.getTime(),
			updatedAt: chat.updatedAt.getTime(),
			messages: messagesWithVersions,
			forkMetadata: chat.forkMetadata ?? undefined,
		},
		chat.userId,
	];
};

/**
 * Builds a map from the id of each active (non-superseded) message to its
 * version history, for message turns that have been edited or resent.
 */
const buildVersionInfoMap = async (chatId: string): Promise<Map<string, MessageVersionInfo>> => {
	const rows = await db
		.select({
			id: s.chatMessage.id,
			versionGroupId: s.chatMessage.versionGroupId,
			supersededAt: s.chatMessage.supersededAt,
			createdAt: s.chatMessage.createdAt,
		})
		.from(s.chatMessage)
		.where(and(eq(s.chatMessage.chatId, chatId), isNotNull(s.chatMessage.versionGroupId)))
		.orderBy(asc(s.chatMessage.createdAt))
		.execute();

	const groups = new Map<string, typeof rows>();
	for (const row of rows) {
		const groupId = row.versionGroupId!;
		const group = groups.get(groupId) ?? [];
		group.push(row);
		groups.set(groupId, group);
	}

	const versionInfoMap = new Map<string, MessageVersionInfo>();
	for (const group of groups.values()) {
		if (group.length <= 1) {
			continue;
		}
		const activeIndex = group.findIndex((row) => row.supersededAt === null);
		if (activeIndex === -1) {
			continue;
		}
		versionInfoMap.set(group[activeIndex].id, {
			currentVersion: activeIndex + 1,
			totalVersions: group.length,
			versionIds: group.map((row) => row.id),
		});
	}

	return versionInfoMap;
};

/**
 * The parts are read by message id rather than joined: on a long chat, Postgres would otherwise
 * scan the whole `message_part` table instead of its message id index.
 */
const selectActiveMessageRows = async (
	chatId: string,
	opts: { includeFeedback?: boolean; queryResultPreviews?: boolean },
): Promise<MessageRow[]> => {
	const messageRows = await db
		.select({ chat_message: s.chatMessage, message_feedback: s.messageFeedback })
		.from(s.chatMessage)
		.leftJoin(s.messageFeedback, eq(s.messageFeedback.messageId, s.chatMessage.id))
		.where(and(eq(s.chatMessage.chatId, chatId), isNull(s.chatMessage.supersededAt)))
		.orderBy(asc(s.chatMessage.createdAt))
		.execute();
	if (messageRows.length === 0) {
		return [];
	}

	const parts = await db
		.select(selectMessagePartColumns(opts))
		.from(s.messagePart)
		.where(
			inArray(
				s.messagePart.messageId,
				messageRows.map((row) => row.chat_message.id),
			),
		)
		.orderBy(asc(s.messagePart.order))
		.execute();
	const partsByMessageId = groupPartsByMessageId(parts);
	const failedRequestErrors = findFailedRequestErrors(
		messageRows.map((row) => row.chat_message),
		partsByMessageId,
	);

	return messageRows.flatMap(({ chat_message, message_feedback }) =>
		(partsByMessageId.get(chat_message.id) ?? []).map((message_part) => ({
			chat_message,
			message_part,
			failedRequestError: failedRequestErrors.get(chat_message.id),
			...(opts.includeFeedback && { message_feedback }),
		})),
	);
};

type MessageRow = {
	chat_message: DBChatMessage;
	message_part: DBMessagePart;
	message_feedback?: MessageFeedback | null;
	failedRequestError?: string;
};

/** Maps each user message to the error of its answer, when that answer failed before writing any text or calling a tool. */
const findFailedRequestErrors = (
	messages: DBChatMessage[],
	partsByMessageId: Map<string, DBMessagePart[]>,
): Map<string, string> => {
	const errors = new Map<string, string>();
	let userMessageId: string | undefined;
	for (const message of messages) {
		if (message.role === 'user') {
			userMessageId = message.id;
		} else if (userMessageId && message.errorMessage && !hasAnswer(partsByMessageId.get(message.id))) {
			errors.set(userMessageId, message.errorMessage);
		}
	}
	return errors;
};

const hasAnswer = (parts: DBMessagePart[] = []): boolean =>
	parts.some((part) => (part.type === 'text' && part.text) || part.toolCallId);

const groupPartsByMessageId = (parts: DBMessagePart[]): Map<string, DBMessagePart[]> => {
	const partsByMessageId = new Map<string, DBMessagePart[]>();
	for (const part of parts) {
		const messageParts = partsByMessageId.get(part.messageId) ?? [];
		messageParts.push(part);
		partsByMessageId.set(part.messageId, messageParts);
	}
	return partsByMessageId;
};

/**
 * With `queryResultPreviews`, a large query result is read as its stored preview, so the database
 * never reads nor sends its full rows. Callers that need the rows load them by query id.
 */
const selectMessagePartColumns = (opts: { queryResultPreviews?: boolean }) => {
	const columns = getTableColumns(s.messagePart);
	if (!opts.queryResultPreviews) {
		return columns;
	}
	return {
		...columns,
		toolOutput: sql<unknown>`coalesce(${s.messagePart.toolOutputPreview}, ${s.messagePart.toolOutput})`.mapWith(
			s.messagePart.toolOutput,
		),
	};
};

/** Aggregate the message parts into a list of UI messages. */
const aggregateChatMessagParts = (result: MessageRow[]): UIMessage[] => {
	const messagesMap = result.reduce(
		(acc, row) => {
			const uiPart = convertDBPartToUIPart(row.message_part);
			if (!uiPart) {
				return acc;
			}

			if (acc[row.chat_message.id]) {
				acc[row.chat_message.id].parts.push(uiPart);
			} else {
				acc[row.chat_message.id] = {
					id: row.chat_message.id,
					role: row.chat_message.role,
					parts: [uiPart],
					feedback: row.message_feedback ?? undefined,
					source: row.chat_message.source ?? undefined,
					isForked: row.chat_message.isForked ?? undefined,
					citations: row.chat_message.citations ?? undefined,
					stopReason: row.chat_message.stopReason ?? undefined,
					llmProvider: row.chat_message.llmProvider ?? undefined,
					createdAt: row.chat_message.createdAt?.getTime(),
					...(row.failedRequestError && { failedRequestError: row.failedRequestError }),
				};
			}
			return acc;
		},
		{} as Record<string, UIMessage>,
	);

	return Object.values(messagesMap);
};

export const getChatMessages = async (
	chatId: string,
	opts: { queryResultPreviews?: boolean } = {},
): Promise<UIMessage[]> => {
	const result = await selectActiveMessageRows(chatId, opts);
	return withStoryIds(chatId, withPageCharts(aggregateChatMessagParts(result)));
};

type PageRenderToolPart = Extract<UIMessagePart, { type: 'tool-page_render'; state: 'output-available' }>;

/** Pages shown before they carried their charts list them from their code. */
const withPageCharts = (messages: UIMessage[]): UIMessage[] => {
	if (!messages.some((message) => message.parts.some(isPagePartWithoutCharts))) {
		return messages;
	}
	return messages.map((message) => ({
		...message,
		parts: message.parts.map((part) => (isPagePartWithoutCharts(part) ? withPageChartsOf(part) : part)),
	}));
};

const withPageChartsOf = (part: PageRenderToolPart): PageRenderToolPart => {
	const charts = listKitVisuals(pageRender.PAGE_ENTRY_PATH, part.output.code ?? '');
	return { ...part, output: { ...part.output, charts } };
};

const isPagePartWithoutCharts = (part: UIMessagePart): part is PageRenderToolPart => {
	return (
		part.type === 'tool-page_render' &&
		part.state === 'output-available' &&
		!!part.output.code &&
		!part.output.charts
	);
};

type StoryToolPart = Extract<UIMessagePart, { type: 'tool-story'; state: 'output-available' }>;

/** Story calls saved before they carried story_id name a story of their chat by its slug only. */
const withStoryIds = async (chatId: string, messages: UIMessage[]): Promise<UIMessage[]> => {
	if (!messages.some((message) => message.parts.some(isStoryPartWithoutId))) {
		return messages;
	}
	const stories = await db
		.select({ id: s.story.id, slug: s.story.slug })
		.from(s.story)
		.where(eq(s.story.chatId, chatId))
		.execute();
	const storyIdBySlug = new Map(stories.map((story) => [story.slug, story.id]));
	return messages.map((message) => ({
		...message,
		parts: message.parts.map((part) => (isStoryPartWithoutId(part) ? withStoryId(part, storyIdBySlug) : part)),
	}));
};

const withStoryId = (part: StoryToolPart, storyIdBySlug: Map<string, string>): StoryToolPart => {
	const storyId = storyIdBySlug.get(part.output.id);
	return storyId ? { ...part, output: { ...part.output, story_id: storyId } } : part;
};

const isStoryPartWithoutId = (part: UIMessagePart): part is StoryToolPart => {
	return (
		part.type === 'tool-story' &&
		part.state === 'output-available' &&
		part.output.success &&
		!part.output.story_id &&
		!part.output.story_chat_id
	);
};

type EmptyTurnDeletion = { outcome: 'deleted' | 'kept'; chatDeleted: boolean };

export const deleteLastEmptyTurn = async (chatId: string): Promise<EmptyTurnDeletion> => {
	return runStepsInTransaction(function* (): Steps<EmptyTurnDeletion> {
		const activeMessages = yield* rows((executor) =>
			executor
				.select({
					id: s.chatMessage.id,
					role: s.chatMessage.role,
					versionGroupId: s.chatMessage.versionGroupId,
				})
				.from(s.chatMessage)
				.where(and(eq(s.chatMessage.chatId, chatId), isNull(s.chatMessage.supersededAt)))
				.orderBy(desc(s.chatMessage.createdAt)),
		);
		const latestMessage = activeMessages.at(0);
		if (!latestMessage || latestMessage.role === 'system') {
			return { outcome: 'kept', chatDeleted: false };
		}

		const userMessage =
			latestMessage.role === 'user' ? latestMessage : activeMessages.find((message) => message.role === 'user');
		if (!userMessage) {
			return { outcome: 'kept', chatDeleted: false };
		}

		if (latestMessage.role === 'assistant') {
			const [semanticContentPart] = yield* rows((executor) =>
				executor
					.select({ id: s.messagePart.id })
					.from(s.messagePart)
					.where(
						and(
							eq(s.messagePart.messageId, latestMessage.id),
							notInArray(s.messagePart.type, ['step-start', 'reasoning', 'tool-suggest_follow_ups']),
						),
					)
					.limit(1),
			);
			if (semanticContentPart) {
				return { outcome: 'kept', chatDeleted: false };
			}
		}

		const versionGroupId = userMessage.versionGroupId;
		if (versionGroupId) {
			const [versionGroup] = yield* rows((executor) =>
				executor
					.select({ value: count() })
					.from(s.chatMessage)
					.where(and(eq(s.chatMessage.chatId, chatId), eq(s.chatMessage.versionGroupId, versionGroupId))),
			);
			if ((versionGroup?.value ?? 0) > 1) {
				return { outcome: 'kept', chatDeleted: false };
			}
		}

		const messageIds = [userMessage.id, ...(latestMessage.role === 'assistant' ? [latestMessage.id] : [])];
		yield* write((executor) =>
			executor
				.delete(s.chatMessage)
				.where(and(eq(s.chatMessage.chatId, chatId), inArray(s.chatMessage.id, messageIds))),
		);

		const [remaining] = yield* rows((executor) =>
			executor
				.select({ value: count() })
				.from(s.chatMessage)
				.where(and(eq(s.chatMessage.chatId, chatId), isNull(s.chatMessage.supersededAt))),
		);
		if ((remaining?.value ?? 0) > 0) {
			return { outcome: 'deleted', chatDeleted: false };
		}

		yield* write((executor) => executor.delete(s.chat).where(eq(s.chat.id, chatId)));
		return { outcome: 'deleted', chatDeleted: true };
	});
};

/**
 * Provider and model id recorded on the chat's latest active assistant message, as
 * `provider/model-id`. Undefined when that message carries no model metadata: an older
 * message's model is never reported in its place.
 */
export const getLastAssistantModel = async (chatId: string): Promise<string | undefined> => {
	const [result] = await db
		.select({ provider: s.chatMessage.llmProvider, modelId: s.chatMessage.llmModelId })
		.from(s.chatMessage)
		.where(
			and(
				eq(s.chatMessage.chatId, chatId),
				eq(s.chatMessage.role, 'assistant'),
				isNull(s.chatMessage.supersededAt),
			),
		)
		.orderBy(desc(s.chatMessage.createdAt))
		.limit(1)
		.execute();
	return result?.provider && result.modelId ? `${result.provider}/${result.modelId}` : undefined;
};

export const getChatOwnerId = async (chatId: string): Promise<string | undefined> => {
	const [result] = await db
		.select({
			userId: s.chat.userId,
		})
		.from(s.chat)
		.where(eq(s.chat.id, chatId))
		.execute();
	return result?.userId;
};

/** Saves an edited or resent message as a new version of its turn, superseding that turn and everything after it. */
export const saveEditedMessage = async (
	messageToEditId: string,
	message: UpsertedMessage,
): Promise<{ messageId: string }> => {
	return runStepsInTransaction(function* () {
		const versionGroupId = yield* resolveVersionGroupIdForEdit(message.chatId, messageToEditId);
		yield* supersedeMessagesFrom(message.chatId, messageToEditId);
		return yield* upsertMessageSteps({ ...message, versionGroupId });
	});
};

/**
 * Returns the version group id to use for an edited/resent message so that the
 * new message is grouped with the message it supersedes. Backfills the group id
 * on the edited message when it predates version tracking.
 */
function* resolveVersionGroupIdForEdit(chatId: string, messageToEditId: string): Steps<string | undefined> {
	const [editedMessage] = yield* rows((executor) =>
		executor
			.select({ id: s.chatMessage.id, versionGroupId: s.chatMessage.versionGroupId })
			.from(s.chatMessage)
			.where(and(eq(s.chatMessage.id, messageToEditId), eq(s.chatMessage.chatId, chatId))),
	);

	if (!editedMessage) {
		return undefined;
	}
	if (editedMessage.versionGroupId) {
		return editedMessage.versionGroupId;
	}

	yield* write((executor) =>
		executor
			.update(s.chatMessage)
			.set({ versionGroupId: editedMessage.id })
			.where(eq(s.chatMessage.id, editedMessage.id)),
	);
	return editedMessage.id;
}

/** Marks all messages from a given message id onwards as superseeded (won't be used in the conversation anymore). */
function* supersedeMessagesFrom(chatId: string, fromMessageId: string): Steps<void> {
	const [fromMessage] = yield* rows((executor) =>
		executor
			.select({ createdAt: s.chatMessage.createdAt })
			.from(s.chatMessage)
			.where(and(eq(s.chatMessage.id, fromMessageId), eq(s.chatMessage.chatId, chatId))),
	);

	if (!fromMessage) {
		return;
	}

	yield* write((executor) =>
		executor
			.update(s.chatMessage)
			.set({ supersededAt: new Date() })
			.where(
				and(
					eq(s.chatMessage.chatId, chatId),
					gte(s.chatMessage.createdAt, fromMessage.createdAt),
					isNull(s.chatMessage.supersededAt),
				),
			),
	);
}

/**
 * Restores a previously superseded version of a message turn as the active
 * branch, superseding whatever conversation currently follows the turn.
 */
export const switchMessageVersion = async (chatId: string, targetMessageId: string): Promise<void> => {
	await runStepsInTransaction(function* () {
		const [target] = yield* rows((executor) =>
			executor
				.select({
					versionGroupId: s.chatMessage.versionGroupId,
					supersededAt: s.chatMessage.supersededAt,
				})
				.from(s.chatMessage)
				.where(and(eq(s.chatMessage.id, targetMessageId), eq(s.chatMessage.chatId, chatId))),
		);

		const versionGroupId = target?.versionGroupId;
		const targetSupersededAt = target?.supersededAt;
		if (!versionGroupId || !targetSupersededAt) {
			return;
		}

		const groupRows = yield* rows((executor) =>
			executor
				.select({ createdAt: s.chatMessage.createdAt })
				.from(s.chatMessage)
				.where(and(eq(s.chatMessage.chatId, chatId), eq(s.chatMessage.versionGroupId, versionGroupId))),
		);

		if (groupRows.length === 0) {
			return;
		}

		const forkPoint = new Date(Math.min(...groupRows.map((row) => row.createdAt.getTime())));

		yield* write((executor) =>
			executor
				.update(s.chatMessage)
				.set({ supersededAt: new Date() })
				.where(
					and(
						eq(s.chatMessage.chatId, chatId),
						isNull(s.chatMessage.supersededAt),
						gte(s.chatMessage.createdAt, forkPoint),
					),
				),
		);

		yield* write((executor) =>
			executor
				.update(s.chatMessage)
				.set({ supersededAt: null })
				.where(and(eq(s.chatMessage.chatId, chatId), eq(s.chatMessage.supersededAt, targetSupersededAt))),
		);

		yield* write((executor) => executor.update(s.chat).set({ updatedAt: new Date() }).where(eq(s.chat.id, chatId)));
	});
};

export const createChat = async (
	newChat: NewChat,
	newUserMessage: {
		text: string;
		source?: UIMessage['source'];
		citations?: CitationData[];
		slackMessageKey?: string;
	},
	additionalParts: UIMessagePart[] = [],
): Promise<[DBChat, DBChatMessage]> => {
	return runStepsInTransaction(function* (): Steps<[DBChat, DBChatMessage]> {
		const [savedChat] = yield* rows((executor) => executor.insert(s.chat).values(newChat).returning());

		const messageId = crypto.randomUUID();
		const [savedMessage] = yield* rows((executor) =>
			executor
				.insert(s.chatMessage)
				.values({
					id: messageId,
					chatId: savedChat.id,
					senderUserId: savedChat.userId,
					role: 'user',
					source: newUserMessage.source,
					citations: newUserMessage.citations ?? null,
					slackMessageKey: newUserMessage.slackMessageKey,
					versionGroupId: messageId,
				})
				.returning(),
		);

		const parts: UIMessagePart[] = [{ type: 'text', text: newUserMessage.text }, ...additionalParts];
		const dbParts = mapUIPartsToDBParts(parts, savedMessage.id);
		yield* write((executor) => executor.insert(s.messagePart).values(dbParts));

		return [savedChat, savedMessage];
	});
};

export const createForkedChat = async (newChat: NewChat, messages: Array<Omit<UIMessage, 'id'>>): Promise<DBChat> => {
	return runStepsInTransaction(function* () {
		const [savedChat] = yield* rows((executor) => executor.insert(s.chat).values(newChat).returning());

		if (messages.length === 0) {
			return savedChat;
		}

		const baseTime = Date.now();
		const messageRows = messages.map((message, i) => ({
			id: crypto.randomUUID(),
			chatId: savedChat.id,
			role: message.role,
			isForked: true,
			citations: message.citations ?? null,
			createdAt: new Date(baseTime + 2 * i),
		}));
		const failedReplyRows = messages.flatMap((message, i) =>
			message.failedRequestError
				? [
						{
							id: crypto.randomUUID(),
							chatId: savedChat.id,
							role: 'assistant' as const,
							isForked: true,
							errorMessage: message.failedRequestError,
							createdAt: new Date(baseTime + 2 * i + 1),
						},
					]
				: [],
		);

		yield* write((executor) => executor.insert(s.chatMessage).values([...messageRows, ...failedReplyRows]));

		const allParts = remapToolCallIds(
			messages.flatMap((message, i) => mapUIPartsToDBParts(message.parts, messageRows[i].id)),
		);

		if (allParts.length > 0) {
			yield* write((executor) => executor.insert(s.messagePart).values(allParts));
		}

		return savedChat;
	});
};

/**
 * Assigns fresh tool call IDs so forked parts don't collide with the source chat's unique constraint, and points
 * the chart mentions of the messages at the copies.
 */
const remapToolCallIds = (parts: NewMessagePart[]): NewMessagePart[] => {
	const idMap = new Map<string, string>();
	const remappedParts = parts.map((part) => {
		if (!part.toolCallId) {
			return part;
		}
		if (!idMap.has(part.toolCallId)) {
			idMap.set(part.toolCallId, crypto.randomUUID());
		}
		return { ...part, toolCallId: idMap.get(part.toolCallId) };
	});
	return remappedParts.map((part) => (part.type === 'text' ? remapChartMentions(part, idMap) : part));
};

function remapChartMentions(part: NewMessagePart, idMap: Map<string, string>): NewMessagePart {
	if (!part.text) {
		return part;
	}
	const text = replaceChartAndQueryReferences(part.text, {
		chart: (toolCallId) => `@[${toChartMentionId(idMap.get(toolCallId) ?? toolCallId)}]`,
		query: (queryId) => `@[${toQueryMentionId(queryId)}]`,
	});
	return { ...part, text };
}

export type UpsertedMessage = Omit<UIMessage, 'id'> & {
	id?: string;
	chatId: string;
	senderUserId?: string;
	stopReason?: StopReason;
	error?: unknown;
	tokenUsage?: TokenUsage;
	llmProvider?: LlmProvider;
	llmModelId?: string;
	llmConfigId?: string;
	versionGroupId?: string;
	slackMessageKey?: string;
};

type UpsertMessageOptions = {
	isSnapshot?: boolean;
	slackCursor?: { threadId: string; messageTs: string; historyFailed?: boolean };
};

export const upsertMessage = async (
	message: UpsertedMessage,
	options: UpsertMessageOptions = {},
): Promise<{ messageId: string }> => {
	return runStepsInTransaction(() => upsertMessageSteps(message, options));
};

export function* upsertMessageSteps(
	message: UpsertedMessage,
	options: UpsertMessageOptions = {},
): Steps<{ messageId: string }> {
	const messageId = message.id ?? crypto.randomUUID();
	const messageValues = {
		id: messageId,
		chatId: message.chatId,
		senderUserId: message.senderUserId,
		role: message.role,
		stopReason: message.stopReason,
		errorMessage: getErrorMessage(message.error),
		llmProvider: message.llmProvider,
		llmModelId: message.llmModelId,
		llmConfigId: message.llmConfigId,
		source: message.source,
		isForked: message.isForked,
		citations: message.citations ?? null,
		slackMessageKey: message.slackMessageKey,
		versionGroupId: message.versionGroupId ?? (message.role === 'user' ? messageId : undefined),
		...message.tokenUsage,
	};
	if (options.isSnapshot) {
		yield* write((executor) =>
			executor.insert(s.chatMessage).values(messageValues).onConflictDoNothing({ target: s.chatMessage.id }),
		);
		if (yield* isMessageSettled(messageId)) {
			return { messageId };
		}
	} else {
		const { id, versionGroupId, ...updateValues } = messageValues;
		void id;
		void versionGroupId;
		yield* write((executor) =>
			executor
				.insert(s.chatMessage)
				.values(messageValues)
				.onConflictDoUpdate({
					target: s.chatMessage.id,
					set: stripUndefined(updateValues),
				}),
		);
	}

	yield* write((executor) => executor.delete(s.messagePart).where(eq(s.messagePart.messageId, messageId)));
	const dbParts = mapUIPartsToDBParts(message.parts, messageId);
	if (dbParts.length) {
		const partsToInsert = yield* remapToolCallIdsCollidingWithOtherMessages(dbParts, messageId);
		yield* write((executor) => executor.insert(s.messagePart).values(partsToInsert));
	}

	yield* write((executor) =>
		executor
			.update(s.chat)
			.set({
				updatedAt: new Date(),
				...(options.slackCursor && slackHistoryUpdate(options.slackCursor)),
			})
			.where(eq(s.chat.id, message.chatId)),
	);

	return { messageId };
}

function slackHistoryUpdate({ threadId, messageTs, historyFailed }: NonNullable<UpsertMessageOptions['slackCursor']>) {
	const sameThread = sql`${s.chat.slackThreadId} = ${threadId}`;
	const afterCursor = sql`(${s.chat.lastProcessedSlackTs} is null or ${s.chat.lastProcessedSlackTs} < ${messageTs})`;
	if (historyFailed) {
		return {
			slackHistoryRetryTs: sql`case when ${sameThread} and ${afterCursor}
				and (${s.chat.slackHistoryRetryTs} is null or ${s.chat.slackHistoryRetryTs} < ${messageTs})
				then ${messageTs} else ${s.chat.slackHistoryRetryTs} end`,
		};
	}
	return {
		lastProcessedSlackTs: sql`case when ${sameThread} and ${afterCursor}
			then ${messageTs} else ${s.chat.lastProcessedSlackTs} end`,
		slackHistoryRetryTs: sql`case when ${sameThread} and ${s.chat.slackHistoryRetryTs} <= ${messageTs}
			then null else ${s.chat.slackHistoryRetryTs} end`,
	};
}

/** Locks the message, so an in-flight snapshot waits for the final save and never overwrites it. */
function* isMessageSettled(messageId: string): Steps<boolean> {
	const [message] = yield* rows((executor) =>
		lockForUpdate(
			executor
				.select({ stopReason: s.chatMessage.stopReason })
				.from(s.chatMessage)
				.where(eq(s.chatMessage.id, messageId)),
		),
	);
	return Boolean(message?.stopReason);
}

/**
 * Some providers return tool call ids that are only unique within a single request (e.g. `functions.execute_sql:0`),
 * so resending a message or starting a new chat re-emits ids that already exist. The unique constraint on
 * `tool_call_id` only tolerates one such id, so any that already belong to another message are namespaced with
 * the message id to keep them globally unique while staying stable across re-persists of the same message.
 */
function* remapToolCallIdsCollidingWithOtherMessages(
	parts: NewMessagePart[],
	messageId: string,
): Steps<NewMessagePart[]> {
	const toolCallIds = parts.map((part) => part.toolCallId).filter((id): id is string => Boolean(id));
	if (toolCallIds.length === 0) {
		return parts;
	}

	const existing = yield* rows((executor) =>
		executor
			.select({ toolCallId: s.messagePart.toolCallId })
			.from(s.messagePart)
			.where(and(inArray(s.messagePart.toolCallId, toolCallIds), ne(s.messagePart.messageId, messageId))),
	);
	if (existing.length === 0) {
		return parts;
	}

	const collidingIds = new Set(existing.map((row) => row.toolCallId));
	return parts.map((part) =>
		part.toolCallId && collidingIds.has(part.toolCallId)
			? { ...part, toolCallId: namespaceToolCallId(messageId, part.toolCallId) }
			: part,
	);
}

function namespaceToolCallId(messageId: string, toolCallId: string): string {
	return `${messageId}:${toolCallId}`;
}

function stripUndefined<T extends Record<string, unknown>>(value: T): Partial<T> {
	return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as Partial<T>;
}

/** Erases a chat that never reached its user, such as a fork that failed. A chat its user removes is soft-deleted. */
export const deleteChat = async (chatId: string): Promise<{ projectId: string }> => {
	const [result] = await db
		.delete(s.chat)
		.where(eq(s.chat.id, chatId))
		.returning({ projectId: s.chat.projectId })
		.execute();
	return result;
};

/**
 * Removes a chat for its owner and for everyone it was shared with, yet keeps its row and its messages: budgets and
 * usage are summed from them, so erasing them would hand the money already spent back to the budget.
 */
export const softDeleteChat = async (chatId: string): Promise<{ projectId: string }> => {
	return runStepsInTransaction(function* () {
		yield* releaseStandaloneStories(chatId);
		yield* write((executor) => executor.delete(s.story).where(eq(s.story.chatId, chatId)));
		yield* write((executor) => executor.delete(s.sharedChat).where(eq(s.sharedChat.chatId, chatId)));
		const [result] = yield* rows((executor) =>
			executor
				.update(s.chat)
				.set({ deletedAt: new Date() })
				.where(eq(s.chat.id, chatId))
				.returning({ projectId: s.chat.projectId }),
		);
		return result;
	});
};

/**
 * A story created outside any chat outlives the chat it was opened in. When another standalone story of its owner
 * took its slug meanwhile, its id makes the slug its own again.
 */
function* releaseStandaloneStories(chatId: string): Steps<void> {
	const stories = yield* rows((executor) =>
		executor
			.select({ id: s.story.id, slug: s.story.slug, projectId: s.story.projectId, userId: s.story.userId })
			.from(s.story)
			.where(and(eq(s.story.chatId, chatId), isNotNull(s.story.projectId), isNotNull(s.story.userId))),
	);

	for (const story of stories) {
		const [slugTaker] = yield* rows((executor) =>
			executor
				.select({ id: s.story.id })
				.from(s.story)
				.where(
					and(
						isNull(s.story.chatId),
						eq(s.story.projectId, story.projectId!),
						eq(s.story.userId, story.userId!),
						eq(s.story.slug, story.slug),
					),
				)
				.limit(1),
		);
		const slug = slugTaker ? `${story.slug}-${story.id}` : story.slug;
		yield* write((executor) =>
			executor.update(s.story).set({ chatId: null, slug }).where(eq(s.story.id, story.id)),
		);
	}
}

export const softDeleteNonStarredChats = async (userId: string): Promise<{ count: number }> => {
	const result = await db
		.update(s.chat)
		.set({ deletedAt: new Date() })
		.where(and(eq(s.chat.userId, userId), eq(s.chat.isStarred, false), isNull(s.chat.deletedAt)))
		.returning({ id: s.chat.id })
		.execute();
	return { count: result.length };
};

export const toggleStarred = async (chatId: string, isStarred: boolean): Promise<void> => {
	await db.update(s.chat).set({ isStarred }).where(eq(s.chat.id, chatId)).execute();
};

export const renameChat = async (chatId: string, title: string): Promise<{ projectId: string }> => {
	const [result] = await db
		.update(s.chat)
		.set({ title })
		.where(eq(s.chat.id, chatId))
		.returning({ projectId: s.chat.projectId })
		.execute();
	return result;
};

export const getOwnerOfChatAndMessage = async (chatId: string, messageId: string): Promise<string | undefined> => {
	const [result] = await db
		.select({
			userId: s.chat.userId,
		})
		.from(s.chat)
		.where(eq(s.chat.id, chatId))
		.innerJoin(s.chatMessage, and(eq(s.chat.id, s.chatMessage.chatId), eq(s.chatMessage.id, messageId)))
		.execute();

	return result?.userId;
};

export const getLastAssistantMessageId = async (chatId: string): Promise<string | null> => {
	const [result] = await db
		.select({ id: s.chatMessage.id })
		.from(s.chatMessage)
		.where(
			and(
				eq(s.chatMessage.chatId, chatId),
				isNull(s.chatMessage.supersededAt),
				eq(s.chatMessage.role, 'assistant'),
			),
		)
		.orderBy(desc(s.chatMessage.createdAt))
		.limit(1)
		.execute();
	return result?.id ?? null;
};

export const attachDiscordMessageId = async (messageId: string, discordMessageId: string): Promise<void> => {
	await db.update(s.chatMessage).set({ discordMessageId }).where(eq(s.chatMessage.id, messageId)).execute();
};

export const getAssistantMessageIdByDiscordMessage = async (
	discordMessageId: string,
	projectId: string,
): Promise<string | null> => {
	const [result] = await db
		.select({ id: s.chatMessage.id })
		.from(s.chatMessage)
		.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
		.where(
			and(
				eq(s.chatMessage.discordMessageId, discordMessageId),
				eq(s.chatMessage.role, 'assistant'),
				isNull(s.chatMessage.supersededAt),
				eq(s.chat.projectId, projectId),
			),
		)
		.limit(1)
		.execute();
	return result?.id ?? null;
};

export const isAssistantMessageInProject = async (messageId: string, projectId: string): Promise<boolean> => {
	const [result] = await db
		.select({ id: s.chatMessage.id })
		.from(s.chatMessage)
		.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
		.where(
			and(eq(s.chatMessage.id, messageId), eq(s.chatMessage.role, 'assistant'), eq(s.chat.projectId, projectId)),
		)
		.limit(1)
		.execute();
	return Boolean(result);
};

export const getChatBySlackThread = async (
	threadId: string,
): Promise<Pick<DBChat, 'id' | 'title' | 'lastProcessedSlackTs' | 'slackHistoryRetryTs'> | null> => {
	const result = await db
		.select({
			id: s.chat.id,
			title: s.chat.title,
			lastProcessedSlackTs: s.chat.lastProcessedSlackTs,
			slackHistoryRetryTs: s.chat.slackHistoryRetryTs,
		})
		.from(s.chat)
		.where(eq(s.chat.slackThreadId, threadId))
		.limit(1)
		.execute();
	return result.at(0) || null;
};

export const getFirstSavedSlackTsForLegacyChat = async (chatId: string, threadId: string): Promise<string | null> => {
	const legacyTurns = db
		.select({ id: s.chatMessage.id })
		.from(s.chatMessage)
		.where(
			and(
				eq(s.chatMessage.chatId, chatId),
				eq(s.chatMessage.role, 'user'),
				eq(s.chatMessage.source, 'slack'),
				isNull(s.chatMessage.slackMessageKey),
			),
		);
	const prefix = `${threadId}:`;
	const [first] = await db
		.select({ key: s.chatMessage.slackMessageKey })
		.from(s.chatMessage)
		.where(
			and(
				eq(s.chatMessage.chatId, chatId),
				like(s.chatMessage.slackMessageKey, `${prefix}%`),
				exists(legacyTurns),
			),
		)
		.orderBy(asc(s.chatMessage.slackMessageKey))
		.limit(1)
		.execute();
	return first?.key?.slice(prefix.length) ?? null;
};

export const getSavedSlackMessageKeys = async (chatId: string, keys: string[]): Promise<Set<string>> => {
	if (keys.length === 0) {
		return new Set();
	}
	const matches = await db
		.select({ key: s.chatMessage.slackMessageKey })
		.from(s.chatMessage)
		.where(and(eq(s.chatMessage.chatId, chatId), inArray(s.chatMessage.slackMessageKey, keys)))
		.execute();
	return new Set(matches.map(({ key }) => key).filter((key) => key !== null));
};

export const attachSlackThread = async (chatId: string, slackThreadId: string): Promise<void> => {
	await db
		.update(s.chat)
		.set({
			slackThreadId,
			lastProcessedSlackTs: sql`case when ${s.chat.slackThreadId} = ${slackThreadId} then ${s.chat.lastProcessedSlackTs} else null end`,
			slackHistoryRetryTs: sql`case when ${s.chat.slackThreadId} = ${slackThreadId} then ${s.chat.slackHistoryRetryTs} else null end`,
		})
		.where(eq(s.chat.id, chatId))
		.execute();
};

export const getChatByTeamsThread = async (threadId: string): Promise<{ id: string; title: string } | null> => {
	const result = await db
		.select({ id: s.chat.id, title: s.chat.title })
		.from(s.chat)
		.where(eq(s.chat.teamsThreadId, threadId))
		.limit(1)
		.execute();
	return result.at(0) || null;
};

export const getChatByTelegramThread = async (threadId: string): Promise<{ id: string; title: string } | null> => {
	const result = await db
		.select({ id: s.chat.id, title: s.chat.title })
		.from(s.chat)
		.where(eq(s.chat.telegramThreadId, threadId))
		.limit(1)
		.execute();
	return result.at(0) || null;
};

export const getChatByMattermostThread = async (threadId: string): Promise<{ id: string; title: string } | null> => {
	const result = await db
		.select({ id: s.chat.id, title: s.chat.title })
		.from(s.chat)
		.where(eq(s.chat.mattermostThreadId, threadId))
		.limit(1)
		.execute();
	return result.at(0) || null;
};

export const attachMattermostThread = async (chatId: string, mattermostThreadId: string): Promise<void> => {
	await db.update(s.chat).set({ mattermostThreadId }).where(eq(s.chat.id, chatId)).execute();
};

export const getChatByDiscordThread = async (threadId: string): Promise<{ id: string; title: string } | null> => {
	const result = await db
		.select({ id: s.chat.id, title: s.chat.title })
		.from(s.chat)
		.where(eq(s.chat.discordThreadId, threadId))
		.limit(1)
		.execute();
	return result.at(0) || null;
};

export const attachDiscordThread = async (chatId: string, discordThreadId: string): Promise<void> => {
	await db.update(s.chat).set({ discordThreadId }).where(eq(s.chat.id, chatId)).execute();
};

export const getChatByWhatsappThread = async (threadId: string): Promise<{ id: string; title: string } | null> => {
	const result = await db
		.select({ id: s.chat.id, title: s.chat.title })
		.from(s.chat)
		.where(eq(s.chat.whatsappThreadId, threadId))
		.limit(1)
		.execute();
	return result.at(0) || null;
};

export const clearWhatsappThread = async (threadId: string): Promise<boolean> => {
	const result = await db
		.update(s.chat)
		.set({ whatsappThreadId: null })
		.where(eq(s.chat.whatsappThreadId, threadId))
		.returning({ id: s.chat.id })
		.execute();
	return result.length > 0;
};

/** Clears the slack thread mapping for the main conversation of a DM, identified by the raw Slack channel ID (e.g. `D123ABC`). The main conversation is the chat with an empty thread timestamp (`slack:<channelId>:`); explicitly opened threads are left untouched. Returns the affected chat IDs so running agents can be stopped. */
export const clearSlackMainThread = async (slackChannelId: string): Promise<string[]> => {
	const result = await db
		.update(s.chat)
		.set({ slackThreadId: null, lastProcessedSlackTs: null, slackHistoryRetryTs: null })
		.where(eq(s.chat.slackThreadId, `slack:${slackChannelId}:`))
		.returning({ id: s.chat.id })
		.execute();
	return result.map((r) => r.id);
};

export type SearchChatResult = {
	id: string;
	title: string;
	createdAt: number;
	updatedAt: number;
	matchedText?: string;
};

export const searchUserChats = async (userId: string, query: string, limit = 10): Promise<SearchChatResult[]> => {
	const searchPattern = `%${query}%`;

	// Search in chat titles
	const titleMatches = await db
		.select({
			id: s.chat.id,
			title: s.chat.title,
			createdAt: s.chat.createdAt,
			updatedAt: s.chat.updatedAt,
		})
		.from(s.chat)
		.where(
			and(
				eq(s.chat.userId, userId),
				isNull(s.chat.deletedAt),
				isNotAutomationRunChat(),
				isNotOnboardingChat(),
				isNotPageScopedChat(),
				isNotTestChat(),
				caseInsensitiveLike(s.chat.title, searchPattern),
			),
		)
		.orderBy(desc(s.chat.updatedAt))
		.limit(limit)
		.execute();

	const titleMatchIds = new Set(titleMatches.map((m) => m.id));

	// Search in message content
	const contentMatches = await db
		.select({
			id: s.chat.id,
			title: s.chat.title,
			createdAt: s.chat.createdAt,
			updatedAt: s.chat.updatedAt,
			matchedText: s.messagePart.text,
		})
		.from(s.chat)
		.innerJoin(s.chatMessage, eq(s.chatMessage.chatId, s.chat.id))
		.innerJoin(s.messagePart, eq(s.messagePart.messageId, s.chatMessage.id))
		.where(
			and(
				eq(s.chat.userId, userId),
				isNull(s.chat.deletedAt),
				isNotAutomationRunChat(),
				isNotOnboardingChat(),
				isNotPageScopedChat(),
				isNotTestChat(),
				caseInsensitiveLike(s.messagePart.text, searchPattern),
			),
		)
		.orderBy(desc(s.chat.updatedAt))
		.limit(limit * 2) // Fetch more to account for duplicates
		.execute();

	// Combine results: title matches first, then content matches (deduplicated)
	const results: SearchChatResult[] = titleMatches.map((m) => ({
		id: m.id,
		title: m.title,
		createdAt: m.createdAt.getTime(),
		updatedAt: m.updatedAt.getTime(),
	}));

	const seenIds = new Set(titleMatchIds);
	for (const m of contentMatches) {
		if (!seenIds.has(m.id)) {
			seenIds.add(m.id);
			results.push({
				id: m.id,
				title: m.title,
				createdAt: m.createdAt.getTime(),
				updatedAt: m.updatedAt.getTime(),
				matchedText: m.matchedText ?? undefined,
			});
		}
	}

	return results.slice(0, limit);
};

export interface PastChatScope {
	userId: string;
	projectId: string;
}

export interface PastChatFilters {
	keywords: string[];
	author?: string;
	excludeChatId: string | null;
}

export interface PastChatSummary {
	id: string;
	title: string;
	authorId: string;
	authorName: string;
	shareId: string | null;
	updatedAt: Date;
}

const PAST_CHATS_SEARCH_LIMIT = 10;

/** The chats of the project the user may open (their own and the ones shared with them), newest first. */
export const searchPastChats = async (scope: PastChatScope, filters: PastChatFilters): Promise<PastChatSummary[]> => {
	const lockedGroupIds = await listLockedUserGroupIdsOfMember(scope.userId);
	return selectPastChats()
		.where(
			and(
				isReadablePastChat(scope, lockedGroupIds),
				...filters.keywords.map(pastChatMentions),
				filters.author ? pastChatAuthorMatches(filters.author) : undefined,
				filters.excludeChatId ? ne(s.chat.id, filters.excludeChatId) : undefined,
			),
		)
		.orderBy(desc(s.chat.updatedAt))
		.limit(PAST_CHATS_SEARCH_LIMIT)
		.execute();
};

/** The chat when the user may open it, null when it does not exist or is not theirs to read. */
export const getPastChatSummary = async (chatId: string, scope: PastChatScope): Promise<PastChatSummary | null> => {
	const lockedGroupIds = await listLockedUserGroupIdsOfMember(scope.userId);
	const [chat] = await selectPastChats()
		.where(and(eq(s.chat.id, chatId), isReadablePastChat(scope, lockedGroupIds)))
		.limit(1)
		.execute();
	return chat ?? null;
};

function selectPastChats() {
	return db
		.select({
			id: s.chat.id,
			title: s.chat.title,
			authorId: s.chat.userId,
			authorName: s.user.name,
			shareId: s.sharedChat.id,
			updatedAt: s.chat.updatedAt,
		})
		.from(s.chat)
		.innerJoin(s.user, eq(s.user.id, s.chat.userId))
		.leftJoin(s.sharedChat, eq(s.sharedChat.chatId, s.chat.id));
}

/** Mirrors the chat history: the user's own chats plus the ones shared with them, in this project only. */
function isReadablePastChat(scope: PastChatScope, lockedGroupIds: readonly string[]) {
	return and(
		eq(s.chat.projectId, scope.projectId),
		isNull(s.chat.deletedAt),
		isNotAutomationRunChat(),
		isNotOnboardingChat(),
		isNotPageScopedChat(),
		isNotTestChat(),
		or(
			eq(s.chat.userId, scope.userId),
			and(eq(s.sharedChat.visibility, 'project'), canEnterSharedChatProject(scope.userId)),
			and(eq(s.sharedChat.visibility, 'specific'), sharedChatGrantsUser(scope.userId, lockedGroupIds)),
		),
	);
}

function pastChatMentions(keyword: string) {
	const pattern = toContainsLikePattern(keyword);
	return sql`(
		lower(${s.chat.title}) like ${pattern} escape '\\'
		or exists (
			select 1
			from ${s.chatMessage}
			inner join ${s.messagePart} on ${s.messagePart.messageId} = ${s.chatMessage.id}
			where ${s.chatMessage.chatId} = ${s.chat.id}
				and ${s.chatMessage.supersededAt} is null
				and ${s.messagePart.type} = 'text'
				and lower(${s.messagePart.text}) like ${pattern} escape '\\'
		)
	)`;
}

function pastChatAuthorMatches(author: string) {
	const pattern = toContainsLikePattern(author);
	return sql`(lower(${s.user.name}) like ${pattern} escape '\\' or lower(${s.user.email}) like ${pattern} escape '\\')`;
}

const caseInsensitiveLike = (column: Parameters<typeof like>[0], pattern: string) => {
	if (dbConfig.dialect === Dialect.Postgres) {
		return sql`${column} ILIKE ${pattern}`;
	}
	// SQLite LIKE is case-insensitive by default for ASCII
	return like(column, pattern);
};

const isNotAutomationRunChat = () => {
	return sql`not exists (select 1 from ${s.automationRun} where ${s.automationRun.chatId} = ${s.chat.id})`;
};

/** Quick questions asked from the page of a story or a shared chat live under it, not in the chat history. */
export const QUICK_QUESTION_FORK_TYPES = [
	'story_question',
	'story_selection',
	'chat_question',
	'chat_selection',
] as const;

export function isQuickQuestionForkType(type: string | undefined): boolean {
	return QUICK_QUESTION_FORK_TYPES.some((quickQuestionType) => quickQuestionType === type);
}

/** Automation editing chats live beside the form of their automation, not in the chat history. */
export const AUTOMATION_EDIT_FORK_TYPE = 'automation_edit';

/** Chats beside the Context Hub, which edit the context files of their user, live on that page. */
export const CONTEXT_EDIT_FORK_TYPE = 'context_edit';

/** Each model call a custom story makes is a chat of its own, kept under the story rather than in the history. */
export const STORY_MODEL_FORK_TYPE = 'story_model';

const PAGE_SCOPED_FORK_TYPES = [
	...QUICK_QUESTION_FORK_TYPES,
	AUTOMATION_EDIT_FORK_TYPE,
	CONTEXT_EDIT_FORK_TYPE,
	STORY_MODEL_FORK_TYPE,
];

/** Leaves out the chats that live on the page they were opened from: quick questions, editing chats, story model calls. */
export const isNotPageScopedChat = () => {
	return sql`coalesce(${forkMetadataField('type')}, '') not in (${sql.join(
		PAGE_SCOPED_FORK_TYPES.map((type) => sql`${type}`),
		sql`, `,
	)})`;
};

export const getLatestAutomationEditChatId = async (userId: string, automationId: string): Promise<string | null> => {
	const [row] = await db
		.select({ chatId: s.chat.id })
		.from(s.chat)
		.where(
			and(
				eq(s.chat.userId, userId),
				isNull(s.chat.deletedAt),
				eq(forkMetadataField('type'), AUTOMATION_EDIT_FORK_TYPE),
				eq(forkMetadataField('id'), automationId),
			),
		)
		.orderBy(desc(s.chat.updatedAt))
		.limit(1)
		.execute();
	return row?.chatId ?? null;
};

export const getLatestContextEditChatId = async (userId: string, projectId: string): Promise<string | null> => {
	const [row] = await db
		.select({ chatId: s.chat.id })
		.from(s.chat)
		.where(
			and(
				eq(s.chat.userId, userId),
				eq(s.chat.projectId, projectId),
				isNull(s.chat.deletedAt),
				eq(forkMetadataField('type'), CONTEXT_EDIT_FORK_TYPE),
			),
		)
		.orderBy(desc(s.chat.updatedAt))
		.limit(1)
		.execute();
	return row?.chatId ?? null;
};

/** Moves the editing chat of a new automation under the automation once it is created. */
export const linkAutomationEditChat = async (
	chatId: string,
	userId: string,
	automation: { id: string; title: string },
): Promise<void> => {
	const forkMetadata = await getForkMetadata(chatId);
	if (forkMetadata?.type !== AUTOMATION_EDIT_FORK_TYPE || forkMetadata.id) {
		return;
	}
	await db
		.update(s.chat)
		.set({ forkMetadata: { ...forkMetadata, id: automation.id, title: automation.title }, title: automation.title })
		.where(and(eq(s.chat.id, chatId), eq(s.chat.userId, userId)))
		.execute();
};

export const listQuickQuestionChats = async (
	userId: string,
	sourceId: string,
): Promise<{ chatId: string; title: string; updatedAt: Date }[]> => {
	return db
		.select({ chatId: s.chat.id, title: s.chat.title, updatedAt: s.chat.updatedAt })
		.from(s.chat)
		.where(
			and(
				eq(s.chat.userId, userId),
				isNull(s.chat.deletedAt),
				inArray(forkMetadataField('type'), [...QUICK_QUESTION_FORK_TYPES]),
				eq(forkMetadataField('id'), sourceId),
			),
		)
		.orderBy(desc(s.chat.updatedAt))
		.execute();
};

function forkMetadataField(field: 'type' | 'id') {
	return dbConfig.dialect === Dialect.Postgres
		? sql<string | null>`${s.chat.forkMetadata}->>${field}`
		: sql<string | null>`json_extract(${s.chat.forkMetadata}, ${`$.${field}`})`;
}

const isNotOnboardingChat = () => {
	return sql`not exists (
		select 1 from ${s.chatMessage}
		where ${s.chatMessage.chatId} = ${s.chat.id}
		and ${s.chatMessage.source} = 'onboarding'
	)`;
};

export const isNotTestChat = () => {
	return sql`not exists (
		select 1 from ${s.chatMessage}
		where ${s.chatMessage.chatId} = ${s.chat.id}
		and ${s.chatMessage.source} = 'test'
	)`;
};

export const getForkMetadata = async (chatId: string): Promise<ForkMetadata | null> => {
	const [result] = await db
		.select({ forkMetadata: s.chat.forkMetadata })
		.from(s.chat)
		.where(eq(s.chat.id, chatId))
		.execute();
	return result?.forkMetadata ?? null;
};

export const getChatProjectId = async (chatId: string): Promise<string | undefined> => {
	const [result] = await db
		.select({ projectId: s.chat.projectId })
		.from(s.chat)
		.where(eq(s.chat.id, chatId))
		.execute();
	return result?.projectId;
};

export const getActiveChatProjectId = async (chatId: string): Promise<string | undefined> => {
	const [result] = await db
		.select({ projectId: s.chat.projectId })
		.from(s.chat)
		.where(and(eq(s.chat.id, chatId), isNull(s.chat.deletedAt)))
		.execute();
	return result?.projectId;
};

export const isOnboardingChat = async (chatId: string): Promise<boolean> => {
	const [result] = await db
		.select({ id: s.chatMessage.id })
		.from(s.chatMessage)
		.where(and(eq(s.chatMessage.chatId, chatId), eq(s.chatMessage.source, 'onboarding')))
		.limit(1)
		.execute();
	return Boolean(result);
};

export const getLatestAssistantModel = async (chatId: string): Promise<LlmSelectedModel | null> => {
	const [result] = await db
		.select({
			provider: s.chatMessage.llmProvider,
			modelId: s.chatMessage.llmModelId,
			llmConfigId: s.chatMessage.llmConfigId,
		})
		.from(s.chatMessage)
		.where(
			and(
				eq(s.chatMessage.chatId, chatId),
				eq(s.chatMessage.role, 'assistant'),
				isNull(s.chatMessage.supersededAt),
				isNotNull(s.chatMessage.llmProvider),
				isNotNull(s.chatMessage.llmModelId),
			),
		)
		.orderBy(desc(s.chatMessage.createdAt))
		.limit(1)
		.execute();

	if (!result?.provider || !result?.modelId) {
		return null;
	}

	return {
		provider: result.provider,
		modelId: result.modelId,
		...(result.llmConfigId && { llmConfigId: result.llmConfigId }),
	};
};

export const getAssistantMessageModels = async (
	chatId: string,
): Promise<Array<{ messageId: string; provider: LlmProvider; modelId: string }>> => {
	const rows = await db
		.select({ messageId: s.chatMessage.id, provider: s.chatMessage.llmProvider, modelId: s.chatMessage.llmModelId })
		.from(s.chatMessage)
		.where(
			and(
				eq(s.chatMessage.chatId, chatId),
				eq(s.chatMessage.role, 'assistant'),
				isNull(s.chatMessage.supersededAt),
				isNotNull(s.chatMessage.llmProvider),
				isNotNull(s.chatMessage.llmModelId),
			),
		)
		.orderBy(asc(s.chatMessage.createdAt))
		.execute();

	return rows.flatMap(({ messageId, provider, modelId }) =>
		provider && modelId ? [{ messageId, provider, modelId }] : [],
	);
};

export const getProjectIdByQueryId = async (queryId: string): Promise<string | undefined> => {
	const owner = await executeSqlQueries.getExecuteSqlOwnerByQueryId(queryId);
	return owner?.projectId;
};

/**
 * Loads a persisted `execute_sql` tool output from the chat's message history
 * and returns just the columns/data, or `null` if no matching query exists.
 * Used to rehydrate query results across agent runs in the same chat.
 */
export const getQueryResultByQueryId = async (
	chatId: string,
	queryId: string,
): Promise<{ columns: string[]; data: Record<string, unknown>[] } | null> => {
	const part = await executeSqlQueries.getExecuteSqlPartByQueryIdInChat(chatId, queryId);
	return part ? extractQueryResultFromToolOutput(part.toolOutput) : null;
};

export const getQueryResultByQueryIdInProject = async (
	projectId: string,
	userId: string,
	queryId: string,
): Promise<{ columns: string[]; data: Record<string, unknown>[]; chatId: string } | null> => {
	const [result] = await db
		.select({ toolOutput: s.messagePart.toolOutput, chatId: s.chat.id })
		.from(s.messagePart)
		.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
		.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
		.where(
			and(
				eq(s.chat.projectId, projectId),
				eq(s.chat.userId, userId),
				isNull(s.chatMessage.supersededAt),
				executeSqlQueries.isQueryToolPart(),
				executeSqlQueries.messagePartQueryIdEquals(queryId),
			),
		)
		.orderBy(desc(s.chatMessage.createdAt), desc(s.messagePart.order))
		.limit(1)
		.execute();

	const extracted = extractQueryResultFromToolOutput(result?.toolOutput);
	if (!extracted || !result?.chatId) {
		return null;
	}
	return { ...extracted, chatId: result.chatId };
};

function extractQueryResultFromToolOutput(
	toolOutput: unknown,
): { columns: string[]; data: Record<string, unknown>[] } | null {
	const output = toolOutput as { columns?: unknown; data?: unknown } | null | undefined;
	if (!output || !Array.isArray(output.columns) || !Array.isArray(output.data)) {
		return null;
	}

	return {
		columns: output.columns as string[],
		data: output.data as Record<string, unknown>[],
	};
}

/** Chats of the user, soft-deleted included, that they started from the web chat. */
export const countUserWebConversations = async (userId: string): Promise<number> => {
	const [row] = await db
		.select({ total: count() })
		.from(s.chat)
		.where(and(eq(s.chat.userId, userId), isNotAutomationRunChat(), isNotPageScopedChat(), hasWebUserMessage()))
		.execute();
	return row?.total ?? 0;
};

/** Integration, MCP, context recommendation, onboarding and test chats record another source on their messages. */
const hasWebUserMessage = () => {
	return sql`exists (
		select 1 from ${s.chatMessage}
		where ${s.chatMessage.chatId} = ${s.chat.id}
		and ${s.chatMessage.role} = 'user'
		and ${s.chatMessage.source} = 'web'
	)`;
};

export async function getChatInfo(
	chatId: string,
): Promise<{ projectId: string; userId: string; title: string } | null> {
	const [row] = await db
		.select({ projectId: s.chat.projectId, userId: s.chat.userId, title: s.chat.title })
		.from(s.chat)
		.where(eq(s.chat.id, chatId))
		.execute();
	return row ?? null;
}

export async function getChatListing(
	chatId: string,
): Promise<{ userId: string; ownerName: string; title: string; updatedAt: Date; deletedAt: Date | null } | null> {
	const [row] = await db
		.select({
			userId: s.chat.userId,
			ownerName: s.user.name,
			title: s.chat.title,
			updatedAt: s.chat.updatedAt,
			deletedAt: s.chat.deletedAt,
		})
		.from(s.chat)
		.innerJoin(s.user, eq(s.user.id, s.chat.userId))
		.where(eq(s.chat.id, chatId))
		.execute();
	return row ?? null;
}

export type ChatSourcePlatform = { sourcePlatform: SourcePlatform; isAutomationRun: boolean };

/** Only the bot thread sets the platform, since any chat can later be continued through MCP. */
export async function listChatSourcePlatforms(chatIds: string[]): Promise<Map<string, ChatSourcePlatform>> {
	if (chatIds.length === 0) {
		return new Map();
	}
	const rows = await db
		.select({
			chatId: s.chat.id,
			slackThreadId: s.chat.slackThreadId,
			teamsThreadId: s.chat.teamsThreadId,
			whatsappThreadId: s.chat.whatsappThreadId,
			telegramThreadId: s.chat.telegramThreadId,
			mattermostThreadId: s.chat.mattermostThreadId,
			discordThreadId: s.chat.discordThreadId,
			isAutomationRun: sql<boolean>`${s.automationRun.id} is not null`.mapWith(Boolean),
		})
		.from(s.chat)
		.leftJoin(s.automationRun, eq(s.automationRun.chatId, s.chat.id))
		.where(inArray(s.chat.id, chatIds))
		.execute();
	return new Map(
		rows.map(({ chatId, isAutomationRun, ...threadIds }) => [
			chatId,
			{ sourcePlatform: deriveSourcePlatform(threadIds), isAutomationRun },
		]),
	);
}

export async function canUserAccessChat(chatId: string, userId: string): Promise<boolean> {
	const [owned] = await db
		.select({ id: s.chat.id })
		.from(s.chat)
		.where(and(eq(s.chat.id, chatId), eq(s.chat.userId, userId)))
		.limit(1)
		.execute();

	if (owned) {
		return true;
	}

	const isProjectMember = sql`exists (
		select 1 from ${s.projectMember}
		where ${s.projectMember.projectId} = ${s.chat.projectId}
		  and ${s.projectMember.userId} = ${userId}
	)`;
	const isOrgMember = sql`exists (
		select 1 from ${s.orgMember}
		where ${s.orgMember.orgId} = ${s.project.orgId}
		  and ${s.orgMember.userId} = ${userId}
	)`;

	const lockedGroupIds = await listLockedUserGroupIdsOfMember(userId);
	const [shared] = await db
		.select({ id: s.sharedChat.id })
		.from(s.sharedChat)
		.innerJoin(s.chat, eq(s.chat.id, s.sharedChat.chatId))
		.innerJoin(s.project, eq(s.project.id, s.chat.projectId))
		.where(
			and(
				eq(s.sharedChat.chatId, chatId),
				or(
					and(eq(s.sharedChat.visibility, 'project'), or(isProjectMember, isOrgMember)),
					and(eq(s.sharedChat.visibility, 'specific'), sharedChatGrantsUser(userId, lockedGroupIds)),
				),
			),
		)
		.limit(1)
		.execute();

	return !!shared;
}

/** The pages shown with page_render in a chat, oldest first, as stored with their message. */
export async function listShownPages(chatId: string): Promise<{ toolInput: unknown; toolOutput: unknown }[]> {
	return db
		.select({ toolInput: s.messagePart.toolInput, toolOutput: s.messagePart.toolOutput })
		.from(s.messagePart)
		.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
		.where(
			and(
				eq(s.chatMessage.chatId, chatId),
				eq(s.messagePart.type, 'tool-page_render'),
				isNull(s.chatMessage.supersededAt),
			),
		)
		.orderBy(asc(s.chatMessage.createdAt), asc(s.messagePart.order))
		.execute();
}

export interface ShownPage {
	partId: string;
	toolOutput: unknown;
}

/** A page shown in a chat, found with its message: the id of its tool call may be saved namespaced with it. */
export async function getShownPage(page: {
	chatId: string;
	messageId: string;
	toolCallId: string;
}): Promise<ShownPage | null> {
	const [shown] = await db
		.select({ partId: s.messagePart.id, toolOutput: s.messagePart.toolOutput })
		.from(s.messagePart)
		.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
		.where(
			and(
				eq(s.chatMessage.chatId, page.chatId),
				eq(s.chatMessage.id, page.messageId),
				inArray(s.messagePart.toolCallId, [
					page.toolCallId,
					namespaceToolCallId(page.messageId, page.toolCallId),
				]),
				eq(s.messagePart.type, 'tool-page_render'),
				isNull(s.chatMessage.supersededAt),
			),
		)
		.limit(1)
		.execute();
	return shown ?? null;
}

/** Replaces a page unless it changed since it was read, so that overlapping edits never erase one another. */
export async function updateShownPage(shown: ShownPage, toolOutput: pageRender.Output): Promise<boolean> {
	const updated = await db
		.update(s.messagePart)
		.set({ toolOutput })
		.where(and(eq(s.messagePart.id, shown.partId), eq(s.messagePart.toolOutput, shown.toolOutput)))
		.returning({ id: s.messagePart.id })
		.execute();
	return updated.length > 0;
}
