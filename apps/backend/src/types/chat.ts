import { ALLOWED_IMAGE_MEDIA_TYPES, MAX_ATTACHMENTS_PER_MESSAGE, MAX_IMAGE_SIZE_MB } from '@nao/shared/attachments';
import { automationDraftSchema } from '@nao/shared/automation-draft';
import {
	CONTEXT_GRAPH_COLOR_MODES,
	CONTEXT_GRAPH_LENSES,
	CONTEXT_GRAPH_USAGE_SIGNALS,
} from '@nao/shared/context-editor';
import { STORY_BLOCK_PART_KINDS } from '@nao/shared/story-parts';
import {
	type CitationData,
	type ConversationCostTier,
	type LlmProvider,
	MAX_CITATION_TEXT_LENGTH,
	MAX_CITATIONS_PER_MESSAGE,
} from '@nao/shared/types';
import {
	DynamicToolUIPart,
	FinishReason,
	type InferUITools,
	ToolUIPart as ToolUIPartType,
	type UIMessage as UIGenericMessage,
	UIMessagePart as UIGenericMessagePart,
} from 'ai';
import z from 'zod/v4';

import { getTools, uiToolset } from '../agents/tools';
import type { onboardingTools } from '../agents/tools/onboarding';
import { DBAutomationRun, MessageFeedback } from '../db/abstractSchema';
import { llmSelectedModelSchema } from './llm';

export interface ForkMetadata {
	type:
		| 'chat'
		| 'chat_selection'
		| 'chat_question'
		| 'story'
		| 'story_selection'
		| 'story_question'
		| 'automation_edit'
		| 'context_edit'
		| 'story_model';
	id: string;
	title: string;
	authorName: string;
	selectionStart?: number;
	selectionEnd?: number;
	selectionText?: string;
}

export interface UIChat {
	id: string;
	projectId: string;
	title: string;
	isStarred: boolean;
	isOnboarding?: boolean;
	createdAt: number;
	updatedAt: number;
	messages: UIMessage[];
	forkMetadata?: ForkMetadata;
	automationRun?: Pick<
		DBAutomationRun,
		'id' | 'automationId' | 'status' | 'startedAt' | 'completedAt' | 'errorMessage'
	>;
}

/** The model that generated an assistant message. */
export interface MessageModel {
	provider: LlmProvider;
	modelId: string;
	name: string;
}

export interface ChatListItem {
	id: string;
	projectId: string;
	title: string;
	isStarred: boolean;
	createdAt: number;
	updatedAt: number;
}

export const MESSAGE_SOURCES = [
	'slack',
	'teams',
	'telegram',
	'mattermost',
	'discord',
	'whatsapp',
	'web',
	'automationEditor',
	'contextEditor',
	'automation',
	'mcp',
	'contextRecommendations',
	'admin',
	'onboarding',
	'test',
	'storyModel',
	'storyAutoFix',
] as const;

export type MessageSource = (typeof MESSAGE_SOURCES)[number];

export const HUMAN_PROMPT_SOURCES = [
	'web',
	'slack',
	'teams',
	'telegram',
	'mattermost',
	'discord',
	'whatsapp',
] as const satisfies readonly MessageSource[];

export const ACTIVITY_MESSAGE_SOURCES: MessageSource[] = [...HUMAN_PROMPT_SOURCES, 'mcp'];

export type UIMessage = UIGenericMessage<unknown, MessageCustomDataParts, UITools> & {
	feedback?: MessageFeedback;
	source?: MessageSource;
	isForked?: boolean;
	citations?: CitationData[];
	stopReason?: StopReason;
	/** Provider that generated an assistant message. */
	llmProvider?: LlmProvider;
	/** Epoch milliseconds the message was created at. */
	createdAt?: number;
	/** Edit/resend version history for a user message turn. */
	versionInfo?: MessageVersionInfo;
	/** On a user message, the error of the model request it started when that request failed before any answer. */
	failedRequestError?: string;
};

export interface MessageVersionInfo {
	/** 1-based index of the active version among all versions of the turn. */
	currentVersion: number;
	totalVersions: number;
	/** Message ids of every version, ordered oldest to newest. */
	versionIds: string[];
}

export type UITools = InferUITools<typeof uiToolset>;

/** Additional data parts that are not part of the ai sdk data parts */
export type MessageCustomDataParts = {
	/** Sent when a new chat is created */
	newChat: ChatListItem;
	/** Sent when an LLM-generated title replaces the initial placeholder */
	chatTitleUpdate: { title: string };
	/** Maps the client-generated user message ID to the server-generated one */
	newUserMessage: { newId: string };
	/** Sent when conversation compaction is triggered */
	compactionSummaryStarted: null;
	/** Sent when the conversation compaction summary is finished */
	compaction: CompactionPart;
	/** A message the user sent while the agent was running, picked up between two steps */
	steer: SteerPart;
};

export interface SteerPart {
	id: string;
	text: string;
}

export interface CompactionPart {
	/** The summary of the compaction */
	summary: string;
	error?: string;
}

export type UIMessagePart = UIGenericMessagePart<MessageCustomDataParts, UITools>;

/** Tools that are statically defined in the code (e.g. built-in tools) */
export type UIStaticToolPart = ToolUIPartType<UITools>;

export type StaticToolName = keyof UITools;

/** Either a static or dynamic tool part (e.g. MCP tools) */
export type UIToolPart<TToolName extends StaticToolName | undefined = undefined> = TToolName extends StaticToolName
	? UIStaticToolPart & { type: `tool-${TToolName}` }
	: UIStaticToolPart | DynamicToolUIPart;

export type ToolState = UIToolPart['state'];

export type UIMessagePartType = UIMessagePart['type'];

export type StopReason = FinishReason | 'interrupted';

export type TokenUsage = {
	inputTotalTokens: number | undefined;
	inputNoCacheTokens: number | undefined;
	inputCacheReadTokens: number | undefined;
	inputCacheWriteTokens: number | undefined;
	outputTotalTokens: number | undefined;
	outputTextTokens: number | undefined;
	outputReasoningTokens: number | undefined;
	totalTokens: number | undefined;
};

export type TokenCost = {
	inputNoCache?: number;
	inputCacheRead?: number;
	inputCacheWrite?: number;
	output?: number;
	totalCost?: number;
};

export type ContextUsage = {
	tokensUsed: number;
	contextWindow: number | null;
	cost: ConversationCost;
};

export type ConversationCost = {
	costUsd: number | null;
	tier: ConversationCostTier;
};

/** The onboarding profile passes its tools to `getTools` as extra tools. */
export type AgentTools = Awaited<ReturnType<typeof getTools>> & Partial<typeof onboardingTools>;

/**
 * Agent Request Types
 */

export type Mention = z.infer<typeof MentionSchema>;
export const MentionSchema = z.object({
	id: z.string(),
	trigger: z.string(),
	label: z.string(),
});

export const AgentRequestImageSchema = z.object({
	mediaType: z.enum(ALLOWED_IMAGE_MEDIA_TYPES),
	data: z
		.string()
		.min(1)
		.refine((data) => Buffer.byteLength(data, 'base64') <= MAX_IMAGE_SIZE_MB * 1024 * 1024, {
			message: `Image exceeds the ${MAX_IMAGE_SIZE_MB} MB limit`,
		}),
});

/**
 * Documents are uploaded before the message is sent, so the message only names them. The
 * server resolves each path inside the sender's own storage space before trusting it.
 */
const AgentRequestDocumentPathSchema = z.string().min(1).max(1024);

export const CitationDataSchema = z.object({
	start: z.number(),
	end: z.number(),
	text: z.string().max(MAX_CITATION_TEXT_LENGTH),
	storySlug: z.string().optional(),
	storyChatId: z.string().optional(),
	block: z
		.object({
			kind: z.string(),
			title: z.string().optional(),
			queryId: z.string().optional(),
			occurrence: z.number().int().positive().optional(),
			lines: z.object({ start: z.number().int(), end: z.number().int() }).optional(),
			part: z
				.object({
					kind: z.enum(STORY_BLOCK_PART_KINDS),
					label: z.string().max(200).optional(),
					series: z.string().max(200).optional(),
					category: z.string().max(200).optional(),
					value: z.string().max(200).optional(),
				})
				.optional(),
		})
		.optional(),
	intent: z.enum(['ask', 'edit']).optional(),
});

export type AgentRequestUserMessage = z.infer<typeof AgentRequestUserMessageSchema>;
export const AgentRequestUserMessageSchema = z.object({
	text: z.string(),
	images: z.array(AgentRequestImageSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
	documents: z.array(AgentRequestDocumentPathSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
	citations: z.array(CitationDataSchema).max(MAX_CITATIONS_PER_MESSAGE).optional(),
});

const ShownStoryFiltersSchema = z.object({
	storyId: z.string().max(100),
	selections: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
});
export type ShownStoryFilters = z.infer<typeof ShownStoryFiltersSchema>;

export type AgentRequest = z.infer<typeof AgentRequestSchema>;
const contextPathSchema = z.string().max(2_000);
const testRunIdSchema = z.string().max(100).nullable();

/** What the Context Hub shows beside its chat: a context file, a change, the tests, a skill with no file or the graph. */
export const shownContextHubPageSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('overview') }),
	z.object({ type: z.literal('file'), path: contextPathSchema }),
	z.object({ type: z.literal('change'), path: contextPathSchema }),
	z.object({ type: z.literal('tests'), runId: testRunIdSchema }),
	z.object({ type: z.literal('test'), path: contextPathSchema, runId: testRunIdSchema }),
	z.object({ type: z.literal('skills') }),
	z.object({ type: z.literal('personal-skill'), name: z.string().max(64) }),
	z.object({ type: z.literal('share-request'), id: z.string().max(100) }),
	z.object({
		type: z.literal('graph'),
		lens: z.enum(CONTEXT_GRAPH_LENSES),
		colorMode: z.enum(CONTEXT_GRAPH_COLOR_MODES),
		signal: z.enum(CONTEXT_GRAPH_USAGE_SIGNALS),
		selectedId: z.string().max(2_000).nullable(),
	}),
]);
export type ShownContextHubPage = z.infer<typeof shownContextHubPageSchema>;

export const AgentRequestSchema = z.object({
	message: AgentRequestUserMessageSchema,
	chatId: z.string().optional(),
	messageToEditId: z.string().optional(),
	model: llmSelectedModelSchema.optional(),
	mentions: z.array(MentionSchema).optional(),
	timezone: z.string().optional(),
	/** When true, the message runs in admin mode: it queries nao's own usage database instead of the warehouse. */
	adminMode: z.boolean().optional(),
	mode: z.enum(['default', 'onboarding', 'example']).default('default'),
	/** The automation open beside an automation editing chat, as it stands in its form. */
	automationDraft: automationDraftSchema.optional(),
	/** Sent by the chat beside the Context Hub, with what the hub shows the user. */
	contextHub: z.object({ shown: shownContextHubPageSchema.default({ type: 'overview' }) }).optional(),
	/** The story on screen beside the chat or above a quick question, with the filters it is shown with. */
	storyFilters: ShownStoryFiltersSchema.optional(),
});

export interface StoryOriginTurn {
	role: 'user' | 'assistant';
	text: string;
}
