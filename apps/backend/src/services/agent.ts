import {
	canRoleManagePersonalSkills,
	CITATION_MENTION_TRIGGER,
	type CustomBoundarySet,
	getConnectorFromMentionId,
	getSchemaKeyFromMentionId,
	isMcpServerGranted,
	isSkillGranted,
	isTableMentionId,
	type McpAccess,
	NAO_INTERNAL_MCP_SERVER,
	normalizeCitationMarkers,
	quoteCitationTokens,
} from '@nao/shared';
import { fileExtension, getImageIdFromUrl } from '@nao/shared/attachments';
import { markSupersededExecuteSqlParts } from '@nao/shared/execute-sql-parts';
import { storyAttachmentSource } from '@nao/shared/story-image';
import type { StoryBlockPart, StoryBlockPartKind } from '@nao/shared/story-parts';
import { STORY_ELEMENT_BLOCK_KIND } from '@nao/shared/story-parts';
import { story } from '@nao/shared/tools';
import type { CitationData, LlmProvider, LlmSelectedModel, StoryBlockReference, UserRole } from '@nao/shared/types';
import { CODE_CITATION_KIND } from '@nao/shared/types';
import {
	type ContentPart,
	convertToModelMessages,
	createUIMessageStream,
	FinishReason,
	generateText,
	hasToolCall,
	InferUIMessageChunk,
	ModelMessage,
	type OutputInterface,
	type PrepareStepResult,
	stepCountIs,
	type StepResult,
	type StopCondition,
	StreamTextResult,
	ToolLoopAgent,
	type ToolSet,
	UIMessageStreamWriter,
} from 'ai';
import { Effect } from 'effect';

import type { ManagedAiUsageContext } from '../agents/managed-ai';
import type { AgentProfile } from '../agents/profiles/types';
import {
	disableModelReasoning,
	fitThinkingBudget,
	getProviderMeta,
	ProviderModelResult,
	ProviderOptionsMap,
	withPromptCacheKey,
} from '../agents/providers';
import { interactiveStopConditions } from '../agents/stop-conditions';
import { getSystemPromptOverride, hasNaoPromptPlaceholder, injectNaoPrompt } from '../agents/system-prompts';
import { llmTelemetry } from '../agents/telemetry';
import { protectInternalToolResults } from '../agents/tool-result-clearing';
import { getTools, uiToolset } from '../agents/tools';
import { createWebSearchTools } from '../agents/tools/web-search';
import { getConnections, getTableColumnsContent, getUserRules, listSchemaTableFqdns } from '../agents/user-rules';
import { ChatForkContextPrompt, MessagingProviderSystemPrompt, SystemPrompt } from '../components/ai';
import { DBChat, type DBProject } from '../db/abstractSchema';
import { env } from '../env';
import { renderToMarkdown } from '../lib/markdown';
import * as chatQueries from '../queries/chat.queries';
import * as imageQueries from '../queries/image.queries';
import * as projectQueries from '../queries/project.queries';
import { AgentSettings } from '../types/agent-settings';
import {
	AgentTools,
	ForkMetadata,
	Mention,
	MessageCustomDataParts,
	ShownStoryFilters,
	SteerPart,
	TokenCost,
	TokenUsage,
	UIMessage,
	UIMessagePart,
} from '../types/chat';
import type { ModelCosts, ModelInferenceSettings } from '../types/llm';
import { Provider } from '../types/messaging-provider';
import { ChatlessToolContext, McpToolContext, QueryResult, ToolContext } from '../types/tools';
import {
	convertToTokenUsage,
	excludeFailedRequests,
	findLastUserMessage,
	getLastUserMessageText,
	settleToolParts,
} from '../utils/ai';
import { assertBudgetNotExceeded } from '../utils/budget';
import { normalizeCitationMarkersStream } from '../utils/citation-markers-stream';
import { drainUIMessageStream } from '../utils/drain-ui-message-stream';
import { fromPromise, repeatInBackground } from '../utils/effect-runtime';
import { HandlerError } from '../utils/error';
import {
	attachServingLlmConfig,
	computeProjectModelCost,
	resolveAnnotationModelId,
	resolveDefaultChatModel,
	resolveProviderModel,
	resolveProviderSettings,
} from '../utils/llm';
import { logger } from '../utils/logger';
import { pruneReasoningBeforeCurrentTurn, sanitizeToolCalls } from '../utils/model-message';
import { extractConfiguredDatabases, readProjectContext } from '../utils/nao-config';
import { getAssistantMessageTrackingProperties } from '../utils/posthog.utils';
import { addPromptCache, cachedSystemInstructions } from '../utils/prompt-cache';
import { type QueryResultSummary, summarizeQueryResults } from '../utils/query-results-summary';
import { scheduleSaveLlmInferenceRecord } from '../utils/schedule-task';
import { AnchoredSteer, insertSteerMessages, splitSteeredMessages } from '../utils/steering';
import { STORY_LIBRARY_MOUNT } from '../utils/story-library';
import { sanitizeTitle, TITLE_MAX_OUTPUT_TOKENS, titleFromPrompt, titleGenerationUserMessage } from '../utils/title';
import { collectToolErrors } from '../utils/tool-errors-stream';
import { isStoragePath } from '../utils/tools';
import { formatErrorMessageForUI, truncateMiddle } from '../utils/utils';
import { replaceForeignWebToolParts } from '../utils/web-tool-parts';
import { assertUserIsActive } from './account-status.service';
import { resolveUserBackgroundModel } from './background-model.service';
import { listChartPlugins } from './chart-plugin';
import {
	appendChatArtifacts,
	collapseStoryToolOutputs,
	describeChartAndQueryMentions,
	safeGetChatArtifacts,
} from './chat-artifacts';
import { assertProjectCloudBillingAccess, assertProjectUserHasSeat } from './cloud-billing-access.service';
import { compactionService, RunCompaction } from './compaction';
import { assertManagedAiCreditsAvailable } from './credit-wallet.service';
import { canDrawBoards } from './dbt-charts.service';
import { forgetPreviewScreenshots } from './inline-page';
import { mcpService } from './mcp';
import { memoryService } from './memory';
import { hasNaoInternalMcpTools } from './nao-internal-mcp';
import { posthog, PostHogEvent } from './posthog';
import { getProjectRuntimeEnvVars } from './project-runtime-env';
import { answerWithoutAgent } from './quick-answer';
import { sandboxSecretService } from './sandbox-secret.service';
import { resolveSemanticLayerMode } from './semantic-layer.service';
import { skillService } from './skill';
import { readableSourcesFromSettings } from './source-reader';
import { buildRunSqlQueryTag, type SqlQuerySource } from './sql-query-tag.service';
import { isStorageEnabled } from './storage';
import { canGrepUserFiles } from './storage/user-files';
import {
	releaseAgentStoryEditLocks,
	renewAgentStoryEditLocks,
	STORY_EDIT_LOCK_RENEW_MS,
} from './story-edit-lock.service';
import { customStoryAuthoringError } from './story-mount';
import { resolveStoryOriginConversationSafely } from './story-origin';
import { addStoryQuestionReference, resolveLinkedStory } from './story-question';
import {
	describeShownStoryFilters,
	keepStoryReferencesThroughCompaction,
	listTrustedStoriesForPrompt,
	safeExpandStoryReferences,
} from './story-reference';
import { resolveProjectContextAccess } from './user-group-context-access.service';
import {
	type AgentUserGroupAccess,
	appendAgentUserGroupRestrictions,
	resolveAgentUserGroupAccess,
} from './user-group-feature-access.service';
import { resolveUserModelSelection } from './user-group-llm-access.service';
import { safeListPersonalSkillsForAgent } from './user-skill.service';
import { getWarehouseAccessTokenForUser } from './warehouse-access-token.service';

export interface AgentRunResult {
	text: string;
	usage: TokenUsage;
	cost: TokenCost;
	finishReason: FinishReason;
	/** Duration of the agent run in milliseconds */
	durationMs: number;
	/** Response messages in ModelMessage format - can be used directly for follow-up calls */
	responseMessages: ModelMessage[];
	/** Raw steps from the agent - can be used to extract tool calls if needed */
	steps: ReadonlyArray<{
		toolCalls: ReadonlyArray<{ toolName: string; toolCallId: string; input: unknown }>;
		toolResults: ReadonlyArray<{ toolCallId: string; output?: unknown }>;
		content: ReadonlyArray<ContentPart<ToolSet>>;
	}>;
	/** All message parts (step-starts, tool calls, text) for persisting to the DB */
	responseParts: UIMessagePart[];
	/** The structured answer of a profile that asks for one (`AgentProfile.output`). */
	output?: unknown;
	/** Rows returned by every `execute_sql` call of the run, keyed by query id */
	queryResults: Map<string, QueryResult>;
}

/** Context of a user-sent message, reported with the `message_sent` event once the answer is finished. */
export interface MessageSentTracking {
	isNewChat: boolean;
	domainHost: string | undefined;
}

export type AgentChat = Pick<DBChat, 'id' | 'projectId' | 'userId'> & {
	forkMetadata?: ForkMetadata | null;
};

/** Dependencies a tool resolver receives once a run's context has been resolved. */
export interface AgentToolsContext {
	chat: AgentChat;
	agentSettings: AgentSettings | null;
	toolContext: ToolContext;
	/** Web-search tools resolved from project settings, or null when web search is disabled. */
	webTools: Record<string, unknown> | null;
	/** Custom GeoJSON boundary sets defined by the project admin. */
	customBoundaries: CustomBoundarySet[];
}

/** Builds the tool set a run should expose. Callers pass one to `create` to customise tools. */
export type AgentToolsResolver = (context: AgentToolsContext) => AgentTools | Promise<AgentTools>;

export function resolveStoryMode(
	mentions: Mention[] | undefined,
	access: AgentUserGroupAccess,
): 'classic' | 'custom' | null {
	if (!access.features.storyCreation) {
		return null;
	}
	const mentioned = (id: string) => Boolean(mentions?.some((mention) => mention.id === id));
	if (env.CUSTOM_STORIES_ENABLED && access.features.customStoryCreation && mentioned(story.CUSTOM_MENTION_ID)) {
		return 'custom';
	}
	return mentioned(story.MENTION_ID) ? 'classic' : null;
}

/** The MCP servers a message mentions, except those the user's groups do not grant. */
export function getMentionedConnectors(mentions: Mention[] | undefined, access: McpAccess): string[] {
	const servers = (mentions ?? []).flatMap((mention) => getConnectorFromMentionId(mention.id) ?? []);
	return [...new Set(servers)].filter((server) => isMcpServerGranted(access, server));
}

const MAX_SCHEMA_TABLES_WITH_COLUMNS = 15;
const MAX_SCHEMA_TABLES_NAMED = 200;

const EXISTING_STORY_FIRST = `If a story in /${STORY_LIBRARY_MOUNT} already answers the request, whatever its format, hand it over instead of creating a duplicate and offer to build a new one`;

const STORY_MODE_INSTRUCTIONS = {
	classic: `[Story mode: present your response as an interactive nao Story using the story tool (format "classic"), combining markdown and charts. ${EXISTING_STORY_FIRST}]`,
	custom: `[Custom story mode: present your response as a custom story: call the story tool with format "custom" and build the app with @nao/story-kit blocks. ${EXISTING_STORY_FIRST}]`,
} as const;

export async function buildToolContext(opts: {
	projectId: string;
	userId: string;
	chatId: string;
	querySource: SqlQuerySource;
	project?: DBProject | null;
	userRole?: UserRole | null;
	agentSettings?: AgentSettings | null;
	adminMode?: boolean;
	supportsCustomCharts?: boolean;
	modelSelection?: LlmSelectedModel;
	usageRunId?: string;
	managedAiBillingMode?: ManagedAiUsageContext['billingMode'];
	contextFolder?: string;
}): Promise<ToolContext> {
	const base = await _buildContextBase(opts);
	return {
		...base,
		chatId: opts.chatId,
		adminMode: opts.adminMode ?? false,
		...(opts.modelSelection && { modelSelection: opts.modelSelection }),
		...(opts.usageRunId && { usageRunId: opts.usageRunId }),
		...(opts.managedAiBillingMode && { managedAiBillingMode: opts.managedAiBillingMode }),
	};
}

export async function buildChatlessToolContext(opts: {
	projectId: string;
	userId: string;
	querySource: SqlQuerySource;
}): Promise<ChatlessToolContext> {
	const base = await _buildContextBase(opts);
	return { ...base, chatId: null, adminMode: false };
}

export async function buildMcpToolContext(opts: {
	projectId: string;
	userId: string;
	agentSettings?: AgentSettings | null;
}): Promise<McpToolContext> {
	const base = await _buildContextBase({ ...opts, querySource: 'mcp', supportsCustomCharts: false });
	return {
		...base,
		chatId: null,
		storyCreationEnabled: base.userGroupFeatures.includes('storyCreation'),
	};
}

async function _buildContextBase(opts: {
	projectId: string;
	userId: string;
	chatId?: string;
	querySource: SqlQuerySource;
	project?: DBProject | null;
	userRole?: UserRole | null;
	agentSettings?: AgentSettings | null;
	supportsCustomCharts?: boolean;
	/** A copy of the context to run against instead of the project folder, such as a draft being tested. */
	contextFolder?: string;
}): Promise<Omit<ToolContext, 'chatId'>> {
	const project =
		opts.project?.id === opts.projectId && opts.project.path
			? opts.project
			: await projectQueries.retrieveProjectById(opts.projectId);
	if (!project.path) {
		throw new HandlerError('BAD_REQUEST', 'Project path does not exist.');
	}
	const projectFolder = opts.contextFolder ?? project.path;
	const agentSettings = opts.agentSettings !== undefined ? opts.agentSettings : (project.agentSettings ?? null);
	const rolePromise =
		opts.userRole !== undefined
			? Promise.resolve(opts.userRole)
			: projectQueries.getUserRoleInProject(opts.projectId, opts.userId);
	const [role, envVars, warehouseAccessToken, personalSkills] = await Promise.all([
		rolePromise,
		getProjectRuntimeEnvVars(opts.projectId, project),
		getWarehouseAccessTokenForUser(opts.userId, opts.projectId),
		safeListPersonalSkillsForAgent(opts.projectId, opts.userId),
	]);
	const contextAccess = await resolveProjectContextAccess(opts.projectId, opts.userId, projectFolder, {
		userRole: role,
		project,
	});
	const sqlQueryTag = await buildRunSqlQueryTag({
		projectFolder,
		agentSettings,
		projectId: opts.projectId,
		userId: opts.userId,
		chatId: opts.chatId,
		source: opts.querySource,
		groupAccess: contextAccess.userRulesGroupAccess,
	});
	return {
		projectFolder,
		userId: opts.userId,
		projectId: opts.projectId,
		supportsCustomCharts: opts.supportsCustomCharts !== false,
		agentSettings,
		semanticLayerMode: resolveSemanticLayerMode(
			projectFolder,
			agentSettings,
			contextAccess.semanticLayerModeOverride,
		),
		sqlQueryTag,
		envVars,
		warehouseTableAccess: contextAccess.warehouseTableAccess,
		warehouseColumnSecurity: contextAccess.warehouseColumnSecurity,
		warehouseRowSecurity: contextAccess.warehouseRowSecurity,
		docsContextAccess: contextAccess.docsContextAccess,
		filesContextAccess: contextAccess.filesContextAccess,
		mcpAccess: contextAccess.mcpAccess,
		skillsAccess: contextAccess.skillsAccess,
		userGroupFeatures: contextAccess.userGroupFeatures,
		userRulesGroupAccess: contextAccess.userRulesGroupAccess,
		preloadedSkillNames: contextAccess.preloadedSkillNames,
		personalSkills,
		canManagePersonalSkills: canRoleManagePersonalSkills(
			role,
			contextAccess.userGroupFeatures.includes('personalSkills'),
		),
		warehouseAccessToken,
		queryResults: new Map(),
		generatedArtifacts: { charts: [], maps: [], stories: [] },
	};
}

async function assertModelBudget(
	projectId: string,
	model: LlmSelectedModel,
	userId?: string,
	project?: DBProject | null,
): Promise<void> {
	await assertBudgetNotExceeded(projectId, model.provider, userId, project);
}

export class AgentService {
	private _agents = new Map<string, AgentManager>();
	private _storyLockRenewals = new Map<string, () => Promise<void>>();

	async assertRunAvailable(
		projectId: string,
		modelSelection?: LlmSelectedModel,
		userId?: string,
		unbilledManagedAiUsage = false,
		options?: { project?: DBProject | null },
	): Promise<LlmSelectedModel> {
		const resolved = await this._getResolvedLlmSelectedModel(projectId, modelSelection, userId, options?.project);
		await assertModelBudget(projectId, resolved, userId, options?.project);
		if (resolved.provider === 'nao' && !unbilledManagedAiUsage) {
			const orgId =
				options?.project?.id === projectId
					? options.project.orgId
					: (await projectQueries.getProjectById(projectId))?.orgId;
			if (orgId) {
				await assertManagedAiCreditsAvailable(orgId);
			}
		}
		return resolved;
	}

	/** Resolves the concrete model a run will use (project default when none is configured). */
	async resolveModelSelection(
		projectId: string,
		modelSelection?: LlmSelectedModel,
		userId?: string,
	): Promise<LlmSelectedModel> {
		return this._getResolvedLlmSelectedModel(projectId, modelSelection, userId);
	}

	async create(
		chat: AgentChat,
		modelSelection: LlmSelectedModel | undefined,
		profile: AgentProfile,
		options: {
			billingAccessVerifiedProjectId?: string;
			/** Omits chat attribution when the run uses a transient, unpersisted chat. */
			attributeUsageToChat?: boolean;
			/** Skips the budget check when the caller already ran `assertRunAvailable` for this request. */
			isBudgetChecked?: boolean;
			/** Records managed usage without charging an organization wallet. */
			unbilledManagedAiUsage?: boolean;
			/** Runs against this copy of the context instead of the project folder. */
			contextFolder?: string;
			/** Settings that win over the ones configured for the model. */
			inferenceOverrides?: ModelInferenceSettings;
			/** Already-loaded project row to avoid redundant project lookups. */
			project?: DBProject | null;
			/** Already-resolved model from `assertRunAvailable`. */
			resolvedModel?: LlmSelectedModel;
			/** True when the caller already verified the user's seat in the project's org. */
			seatVerified?: boolean;
			/** Already-resolved role of `chat.userId` in `chat.projectId`. */
			userRole?: UserRole | null;
		} = {},
	): Promise<AgentManager> {
		const knownProject = options.project?.id === chat.projectId ? options.project : null;
		await assertUserIsActive(chat.userId);
		await Promise.all([
			options.billingAccessVerifiedProjectId !== chat.projectId
				? assertProjectCloudBillingAccess(chat.projectId)
				: Promise.resolve(),
			options.seatVerified
				? Promise.resolve()
				: assertProjectUserHasSeat(knownProject ?? chat.projectId, chat.userId),
		]);
		await this._disposeAgent(chat.id);
		const resolvedLlmSelectedModel =
			options.resolvedModel ??
			(await this._getResolvedLlmSelectedModel(chat.projectId, modelSelection, chat.userId, knownProject));
		if (!options.isBudgetChecked) {
			await assertModelBudget(chat.projectId, resolvedLlmSelectedModel, chat.userId, knownProject);
		}
		const usageContext: ManagedAiUsageContext = {
			userId: chat.userId,
			projectId: chat.projectId,
			chatId: options.attributeUsageToChat === false ? undefined : chat.id,
			runId: crypto.randomUUID(),
			category: profile.usageCategory ?? 'chat',
			billingMode: options.unbilledManagedAiUsage ? 'unbilled' : 'wallet',
		};
		const project = knownProject ?? (await projectQueries.getProjectById(chat.projectId).catch(() => null));
		const [agentSettings, customBoundaries] = project
			? [project.agentSettings ?? null, project.mapSettings?.customBoundaries ?? []]
			: await Promise.all([
					projectQueries.getAgentSettings(chat.projectId),
					projectQueries.getCustomBoundaries(chat.projectId),
				]);
		const [modelConfig, , toolContext, linkedStory, webTools] = await Promise.all([
			this._getModelConfig(chat.projectId, resolvedLlmSelectedModel, usageContext, options.inferenceOverrides),
			safeInitializeProjectState(chat.projectId, project?.path),
			this._getToolContext({
				projectId: chat.projectId,
				chatId: chat.id,
				userId: chat.userId,
				querySource: profile.source,
				project,
				userRole: options.userRole,
				agentSettings,
				adminMode: profile.queriesAppDatabase,
				supportsCustomCharts: profile.supportsCustomCharts,
				modelSelection: resolvedLlmSelectedModel,
				usageRunId: usageContext.runId,
				managedAiBillingMode: usageContext.billingMode,
				contextFolder: options.contextFolder,
			}),
			resolveLinkedStory(chat),
			this._resolveWebTools(chat.projectId, resolvedLlmSelectedModel, agentSettings),
		]);
		toolContext.linkedStory = linkedStory;
		toolContext.readsPastChats = !profile.excludesMemories;
		const agentTools = await profile.tools({ chat, agentSettings, toolContext, webTools, customBoundaries });
		const userGroupAccess = resolveAgentUserGroupAccess(toolContext.userGroupFeatures, agentTools);
		const agent = new AgentManager(
			chat,
			profile,
			modelConfig,
			resolvedLlmSelectedModel,
			() => this._forgetAgent(chat.id, agent),
			new AbortController(),
			agentTools,
			toolContext,
			userGroupAccess,
			usageContext,
			customBoundaries,
		);
		this._agents.set(chat.id, agent);
		this._keepStoryEditLocks(chat.id);
		return agent;
	}

	protected async _getResolvedLlmSelectedModel(
		projectId: string,
		modelSelection?: LlmSelectedModel,
		userId?: string,
		knownProject?: DBProject | null,
	): Promise<LlmSelectedModel> {
		if (userId) {
			return resolveUserModelSelection(projectId, userId, modelSelection, knownProject);
		}
		if (modelSelection) {
			return attachServingLlmConfig(projectId, modelSelection);
		}

		const defaultModel = await resolveDefaultChatModel(projectId);
		if (defaultModel) {
			return defaultModel;
		}

		throw new HandlerError('BAD_REQUEST', 'No model config found');
	}

	private async _getToolContext(opts: Parameters<typeof buildToolContext>[0]): Promise<ToolContext> {
		return buildToolContext(opts);
	}

	private async _disposeAgent(chatId: string): Promise<void> {
		const agent = this._agents.get(chatId);
		if (!agent) {
			return;
		}
		agent.stop();
		await this._forgetAgent(chatId, agent);
	}

	private async _forgetAgent(chatId: string, agent: AgentManager): Promise<void> {
		if (this._agents.get(chatId) !== agent) {
			return;
		}
		this._agents.delete(chatId);
		this._stopStoryEditLockRenewal(chatId);
		await releaseAgentStoryEditLocks(chatId).catch((error) =>
			logger.error(`Failed to release the story edit locks of an agent run: ${String(error)}`, {
				source: 'agent',
				context: { chatId },
			}),
		);
	}

	private _keepStoryEditLocks(chatId: string): void {
		this._stopStoryEditLockRenewal(chatId);
		const renewal = fromPromise(() => renewAgentStoryEditLocks(chatId)).pipe(
			Effect.catch((error) =>
				Effect.sync(() =>
					logger.error(`Failed to renew the story edit locks of an agent run: ${String(error)}`, {
						source: 'agent',
						context: { chatId },
					}),
				),
			),
		);
		this._storyLockRenewals.set(
			chatId,
			repeatInBackground('Story edit lock renewal', renewal, STORY_EDIT_LOCK_RENEW_MS),
		);
	}

	private _stopStoryEditLockRenewal(chatId: string): void {
		void this._storyLockRenewals.get(chatId)?.();
		this._storyLockRenewals.delete(chatId);
	}

	get(chatId: string): AgentManager | undefined {
		return this._agents.get(chatId);
	}

	private async _resolveWebTools(
		projectId: string,
		modelSelection: LlmSelectedModel,
		agentSettings: AgentSettings | null,
	): Promise<Record<string, unknown> | null> {
		if (!agentSettings?.webSearch?.enabled) {
			return null;
		}
		const settings = await resolveProviderSettings(projectId, modelSelection.provider, modelSelection.llmConfigId);
		if (!settings) {
			return null;
		}
		return createWebSearchTools(modelSelection.provider, settings);
	}

	protected async _getModelConfig(
		projectId: string,
		modelSelection: LlmSelectedModel,
		usageContext?: ManagedAiUsageContext,
		inferenceOverrides?: ModelInferenceSettings,
	): Promise<ProviderModelResult> {
		const result = await resolveProviderModel(
			projectId,
			modelSelection.provider,
			modelSelection.modelId,
			true,
			usageContext,
			inferenceOverrides,
			modelSelection.llmConfigId,
		);
		if (!result) {
			throw new HandlerError('BAD_REQUEST', 'The selected model could not be resolved.');
		}
		return result;
	}
}

export const MAX_OUTPUT_TOKENS = 16_000;

export class AgentManager {
	private readonly _agent: ToolLoopAgent<never, AgentTools, OutputInterface>;
	private readonly _finished: Promise<void>;
	private _resolveFinished: (() => void) | undefined;
	private _streamWriter?: UIMessageStreamWriter<UIMessage>;
	private _systemPrompt = '';
	private _runCompaction = new RunCompaction(compactionService);
	private _pendingSteers: SteerPart[] = [];
	private _steers: AnchoredSteer[] = [];
	private _streamResult?: StreamTextResult<AgentTools, OutputInterface>;
	private _streamError: unknown;

	constructor(
		readonly chat: AgentChat,
		private readonly _profile: AgentProfile,
		private readonly _modelConfig: ProviderModelResult,
		private readonly _modelSelection: LlmSelectedModel,
		private readonly _onDispose: () => void,
		private readonly _abortController: AbortController,
		private readonly _agentTools: AgentTools,
		private readonly _toolContext: ToolContext,
		private readonly _userGroupAccess: AgentUserGroupAccess,
		private readonly _usageContext: ManagedAiUsageContext,
		private readonly _customBoundaries?: CustomBoundarySet[],
	) {
		this._finished = new Promise((resolve) => {
			this._resolveFinished = resolve;
		});
		const callSettings = this._modelConfig.callSettings ?? {};
		const provider = this._modelSelection.provider;
		const providerOptions = this._protectInternalToolResults();
		const providerParams = Object.values(providerOptions)[0];
		this._agent = new ToolLoopAgent({
			model: this._modelConfig.model,
			providerOptions,
			tools: this._agentTools,
			maxOutputTokens: this._maxOutputTokens,
			...(this._profile.output && { output: this._profile.output }),
			...(callSettings.temperature !== undefined && { temperature: callSettings.temperature }),
			...(callSettings.topP !== undefined && { topP: callSettings.topP }),
			...(callSettings.topK !== undefined && { topK: callSettings.topK }),
			prepareCall: async (args) => ({
				...args,
				instructions: cachedSystemInstructions(this._systemPrompt, this._modelSelection),
			}),
			prepareStep: async ({ messages, steps }) => this._prepareStep(messages, steps),
			stopWhen: this._stopConditions,
			experimental_context: this._toolContext,
			experimental_telemetry: llmTelemetry('nao-agent', {
				sessionId: this.chat.id,
				userId: this.chat.userId,
				tags: [provider],
				projectId: this.chat.projectId,
				model: this._modelSelection.modelId,
				...(callSettings.temperature !== undefined && { temperature: callSettings.temperature }),
				...(callSettings.topP !== undefined && { topP: callSettings.topP }),
				...(callSettings.topK !== undefined && { topK: callSettings.topK }),
				...(callSettings.maxOutputTokens !== undefined && { maxOutputTokens: callSettings.maxOutputTokens }),
				...(providerParams &&
					Object.keys(providerParams).length > 0 && { providerOptions: JSON.stringify(providerParams) }),
			}),
		});
	}

	private get _maxOutputTokens(): number {
		const modelLimit = this._modelConfig.callSettings?.maxOutputTokens ?? MAX_OUTPUT_TOKENS;
		return Math.min(modelLimit, this._profile.maxOutputTokens ?? modelLimit);
	}

	private get _stopConditions(): StopCondition<AgentTools>[] {
		if (this._profile.maxSteps) {
			return [stepCountIs(this._profile.maxSteps)];
		}
		const turnEndingToolCalls = (this._profile.turnEndingTools ?? []).map((toolName) => hasToolCall(toolName));
		return [...interactiveStopConditions, ...turnEndingToolCalls];
	}

	private async _prepareStep(
		messages: ModelMessage[],
		steps: StepResult<AgentTools>[],
	): Promise<PrepareStepResult<AgentTools>> {
		const workingMessages: ModelMessage[] =
			this._systemPrompt && messages[0]?.role !== 'system'
				? [{ role: 'system', content: this._systemPrompt }, ...messages]
				: messages;
		await this._runCompaction.apply({
			chat: this.chat,
			modelSelection: this._modelSelection,
			runId: this._usageContext.runId,
			billingMode: this._usageContext.billingMode,
			messages: workingMessages,
			tools: this._agentTools,
			maxOutputTokens: this._maxOutputTokens,
			contextWindow: this._modelConfig.contextWindow,
			onCompactionStarted: () => {
				this._streamWriter?.write({
					type: 'data-compactionSummaryStarted',
					data: null,
				});
			},
			onCompactionFinished: (result) => {
				this._streamWriter?.write({
					type: 'data-compaction',
					data: result,
				});
			},
		});

		this._pickUpPendingSteers(steps);
		const conversationMessages = insertSteerMessages(
			pruneReasoningBeforeCurrentTurn(
				workingMessages[0]?.role === 'system' ? workingMessages.slice(1) : workingMessages,
			),
			this._steers,
		);
		const stepMessages = this._addCache(conversationMessages);
		return {
			...this._profile.stepTools?.(steps),
			messages: stepMessages,
			providerOptions: this._protectInternalToolResults(stepMessages),
		};
	}

	/** Steers wait for the tools of a step to finish, then follow their results in the next step. */
	private _pickUpPendingSteers(steps: StepResult<AgentTools>[]): void {
		const lastToolCall = steps
			.at(-1)
			?.toolCalls.filter((toolCall) => toolCall && !toolCall.providerExecuted)
			.at(-1);
		if (!lastToolCall || this._pendingSteers.length === 0) {
			return;
		}
		for (const steer of this._pendingSteers) {
			this._steers.push({ ...steer, afterToolCallId: lastToolCall.toolCallId });
			this._streamWriter?.write({ type: 'data-steer', data: steer });
		}
		this._pendingSteers = [];
	}

	private _protectInternalToolResults(history: ModelMessage[] = []): ProviderOptionsMap {
		return withPromptCacheKey(
			protectInternalToolResults(
				fitThinkingBudget(this._modelConfig.providerOptions, this._maxOutputTokens),
				Object.keys(this._agentTools),
				history,
			),
			this._modelSelection.provider,
			`nao:${this.chat.projectId}:${this._profile.source}`,
		);
	}

	get generatedArtifacts(): ToolContext['generatedArtifacts'] {
		return this._toolContext.generatedArtifacts;
	}

	getQueryResult(queryId: string): QueryResult | undefined {
		return this._toolContext.queryResults.get(queryId);
	}

	get queryResultsSummary(): QueryResultSummary[] {
		return summarizeQueryResults(this._toolContext.queryResults);
	}

	/** The first error of the last stream as the provider raised it, before the stream turns it into text. */
	get streamError(): unknown {
		return this._streamError;
	}

	stream(
		uiMessages: UIMessage[],
		opts: {
			events?: Partial<MessageCustomDataParts>;
			mentions?: Mention[];
			timezone?: string;
			chatUrl?: string;
			storyFilters?: ShownStoryFilters;
			tracking?: MessageSentTracking;
		} = {},
	): ReadableStream<InferUIMessageChunk<UIMessage>> {
		let error: unknown = undefined;
		let result: StreamTextResult<AgentTools, OutputInterface> | undefined;
		const assistantMessageId = crypto.randomUUID();
		this._usageContext.messageId = assistantMessageId;
		const toolErrors = new Set<unknown>();
		this._streamError = undefined;
		const handleError = (err: unknown): string => {
			error = err;
			this._streamError ??= err;
			logger.error(`Agent stream error: ${String(err)}`, {
				source: 'agent',
				projectId: this.chat.projectId,
				context: { chatId: this.chat.id, modelId: this._modelSelection.modelId },
			});
			return formatErrorMessageForUI(err);
		};
		const handleStreamPartError = (err: unknown): string => {
			return toolErrors.has(err) ? formatErrorMessageForUI(err) : handleError(err);
		};

		return createUIMessageStream<UIMessage>({
			execute: async ({ writer }) => {
				writer.write({ type: 'start', messageId: assistantMessageId });

				if (opts.events?.newChat) {
					writer.write({
						type: 'data-newChat',
						data: opts.events.newChat,
					});
				}

				if (opts.events?.newUserMessage) {
					writer.write({
						type: 'data-newUserMessage',
						data: opts.events.newUserMessage,
					});
				}

				if (await this._answerWithoutAgent(writer, uiMessages, opts.mentions)) {
					return;
				}

				this._streamWriter = writer;
				const messages = await this._buildModelMessages(
					uiMessages,
					opts.mentions,
					opts.timezone,
					opts.chatUrl,
					opts.storyFilters,
				);

				result = await this._agent.stream({
					messages,
					abortSignal: this._abortController.signal,
					experimental_transform: [normalizeCitationMarkersStream(), collectToolErrors(toolErrors)],
				});
				this._streamResult = result;

				// Extract memory immediately after the request to the agent is sent
				if (!this._profile.excludesMemories) {
					this._scheduleMemoryExtraction(uiMessages);
				}

				if (opts.events?.newChat) {
					this._scheduleTitleGeneration(getLastUserMessageText(uiMessages));
				}

				writer.merge(
					result.toUIMessageStream({
						sendStart: false,
						onError: handleStreamPartError,
					}),
				);
			},
			onError: handleError,
			onFinish: async (e) => {
				try {
					const stopReason = e.isAborted ? 'interrupted' : e.finishReason;
					const tokenUsage = await this._getTotalUsage(result);
					const [settledMessage] = await settleToolParts([e.responseMessage]);
					if (opts.tracking) {
						this._trackMessageSent(opts.tracking, settledMessage, stopReason, error);
					}
					await chatQueries.upsertMessage({
						...settledMessage,
						chatId: this.chat.id,
						senderUserId: this.chat.userId,
						source: this._profile.source,
						stopReason,
						error,
						tokenUsage,
						llmProvider: this._modelSelection.provider,
						llmModelId: this._modelSelection.modelId,
						llmConfigId: this._modelSelection.llmConfigId,
					});
				} finally {
					this._finish();
				}
			},
		});
	}

	/** A web message a quick-answer gate covers, such as a chart restyle, is answered by the decision model, without the LLM. */
	private async _answerWithoutAgent(
		writer: UIMessageStreamWriter<UIMessage>,
		uiMessages: UIMessage[],
		mentions?: Mention[],
	): Promise<boolean> {
		if (this._profile.source !== 'web' || mentions?.length) {
			return false;
		}
		return answerWithoutAgent(writer, {
			messages: uiMessages,
			tools: this._agentTools,
			context: this._toolContext,
			abortSignal: this._abortController.signal,
			settings: this._toolContext.agentSettings ?? {},
		});
	}

	/**
	 * Prepares the UI messages and builds them into model messages with memory and compaction summary.
	 */
	private async _buildModelMessages(
		uiMessages: UIMessage[],
		mentions?: Mention[],
		timezone?: string,
		chatUrl?: string,
		storyFilters?: ShownStoryFilters,
	): Promise<ModelMessage[]> {
		const settledUiMessages = await settleToolParts(excludeFailedRequests(uiMessages));
		const artifacts = await safeGetChatArtifacts(this.chat.id, settledUiMessages, this.chat.projectId);
		const uiMessagesWithPortableWebTools = replaceForeignWebToolParts(
			settledUiMessages,
			this._modelSelection.provider,
		);
		const uiMessagesWithoutStaleQueries = markSupersededExecuteSqlParts(uiMessagesWithPortableWebTools);
		const uiMessagesWithCollapsedStories = artifacts
			? collapseStoryToolOutputs(uiMessagesWithoutStaleQueries, artifacts)
			: uiMessagesWithoutStaleQueries;
		const uiMessagesWithStoryMode = this._addStoryMode(uiMessagesWithCollapsedStories, mentions);
		const uiMessagesWithSkills = this._addSkills(uiMessagesWithStoryMode, mentions);
		const uiMessagesWithCitation = this._addCitationContext(uiMessagesWithSkills);
		const uiMessagesWithStoryFilters = await this._addStoryFilterContext(uiMessagesWithCitation, storyFilters);
		const uiMessagesWithDbContext = this._addDatabaseContext(uiMessagesWithStoryFilters, mentions);
		const uiMessagesWithConnectors = this._addMentionedConnectors(uiMessagesWithDbContext, mentions);
		const uiMessagesWithChartAndQueryMentions = describeChartAndQueryMentions(uiMessagesWithConnectors);
		const uiMessagesWithStoryQuestion = addStoryQuestionReference(
			uiMessagesWithChartAndQueryMentions,
			this.chat.forkMetadata,
		);
		const uiMessagesWithCompaction = keepStoryReferencesThroughCompaction(
			uiMessagesWithStoryQuestion,
			compactionService.useLastCompaction(uiMessagesWithStoryQuestion),
		);
		const uiMessagesWithStoryReferences = await safeExpandStoryReferences(uiMessagesWithCompaction, {
			userId: this.chat.userId,
			projectId: this.chat.projectId,
		});
		const uiMessagesWithArtifacts = artifacts
			? appendChatArtifacts(uiMessagesWithStoryReferences, artifacts)
			: uiMessagesWithStoryReferences;
		const uiMessagesWithResolvedAttachments = await resolveAttachments(uiMessagesWithArtifacts, {
			showsImageLinks: 'story' in this._agentTools,
		});

		const selectedSystemPrompt =
			(await this._profile.systemPrompt?.({ timezone, chat: this.chat })) ??
			(await this._buildProjectSystemPrompt(timezone, chatUrl));
		const systemPrompt = appendAgentUserGroupRestrictions(selectedSystemPrompt, this._userGroupAccess);
		this._systemPrompt = systemPrompt;
		this._runCompaction = new RunCompaction(compactionService);
		const conversationMessages = splitSteeredMessages(
			uiMessagesWithResolvedAttachments.filter((message) => message.role !== 'system'),
		);

		const modelMessages = await convertToModelMessages<UIMessage>(conversationMessages, {
			tools: withReplayedTools(this._agentTools),
		});

		return sanitizeToolCalls(modelMessages, this._modelSelection.provider);
	}

	private async _buildProjectSystemPrompt(timezone?: string, chatUrl?: string): Promise<string> {
		const provider = this._profile.messagingProvider;
		const override = getSystemPromptOverride(this._toolContext.projectFolder, provider);
		let systemPrompt: string;
		if (override && !hasNaoPromptPlaceholder(override)) {
			systemPrompt = override;
		} else {
			const defaultPrompt = await this._buildDefaultSystemPrompt(provider, timezone, chatUrl);
			systemPrompt = override ? injectNaoPrompt(override, defaultPrompt) : defaultPrompt;
		}

		return this._profile.promptAppendix ? `${systemPrompt}\n\n${this._profile.promptAppendix}` : systemPrompt;
	}

	private async _buildDefaultSystemPrompt(provider?: Provider, timezone?: string, chatUrl?: string): Promise<string> {
		const userRules = this._profile.excludesUserRules
			? undefined
			: getUserRules(this._toolContext.projectFolder, this._toolContext.userRulesGroupAccess);
		const connections = getConnections(this._toolContext.projectFolder);
		const configuredDatabases = extractConfiguredDatabases(this._toolContext.projectFolder);
		const { repos, templates, presence: contextPresence } = readProjectContext(this._toolContext.projectFolder);
		const repoNames = repos.map((repo) => repo.name);
		const skills = skillService
			.getSkills(this.chat.projectId)
			.filter((skill) => isSkillGranted(this._toolContext.skillsAccess, skill.name));
		const preloadedSkills = skillService.getPreloadedSkills(
			this.chat.projectId,
			this._toolContext.preloadedSkillNames,
		);
		const customCharts = this._toolContext.supportsCustomCharts
			? listChartPlugins(this._toolContext.projectFolder)
			: [];
		const toolNames = Object.keys(this._agentTools);
		const [memories, projectMcpServers, sandboxSecrets, trustedStories, mapBoundaries] = await Promise.all([
			this._profile.excludesMemories
				? Promise.resolve([])
				: memoryService.safeGetUserMemories(this.chat.userId, this.chat.projectId, this.chat.id, {
						projectMemoryEnabled: this._toolContext.agentSettings?.memoryEnabled,
					}),
			mcpService.getEnabledServers(this.chat.projectId, this._toolContext.mcpAccess),
			toolNames.includes('execute_sandboxed_code')
				? sandboxSecretService.safeListDefinitions(this.chat.userId, this.chat.projectId)
				: Promise.resolve([]),
			toolNames.includes('list') && toolNames.includes('read')
				? listTrustedStoriesForPrompt({ userId: this.chat.userId, projectId: this.chat.projectId })
				: Promise.resolve([]),
			this._customBoundaries !== undefined
				? Promise.resolve(this._customBoundaries)
				: projectQueries.getCustomBoundaries(this.chat.projectId),
		]);
		const allowedMcpServers = this._profile.mcpServers;
		const mcpServers = [
			...projectMcpServers,
			...(toolNames.includes('mcp_call') && hasNaoInternalMcpTools(this._toolContext)
				? [NAO_INTERNAL_MCP_SERVER]
				: []),
		].filter((server) => !allowedMcpServers || allowedMcpServers.includes(server));
		const basePrompt = renderToMarkdown(
			SystemPrompt({
				memories,
				userRules,
				connections,
				configuredDatabases,
				skills,
				preloadedSkills,
				personalSkills: this._toolContext.personalSkills,
				customCharts,
				mapBoundaries,
				readableSources: readableSourcesFromSettings(this._toolContext.agentSettings),
				mcpServers,
				sandboxSecrets,
				trustedStories,
				semanticLayerMode: this._toolContext.semanticLayerMode,
				templates,
				repoNames,
				contextPresence,
				timezone,
				role: this._profile.role,
				toolNames,
				options: {
					savedFilesEnabled: isStorageEnabled(),
					canGrepSavedFiles: canGrepUserFiles(),
					customStoriesEnabled: customStoryAuthoringError(this._toolContext.userGroupFeatures) === null,
					dbtChartsEnabled: canDrawBoards(this._toolContext),
					canMakeStoriesLive:
						mcpServers.includes(NAO_INTERNAL_MCP_SERVER) &&
						this._toolContext.userGroupFeatures.includes('storyCreation'),
					queryTablesEnabled: this._profile.source === 'web',
				},
			}),
		);
		const renderedPrompt = provider
			? renderToMarkdown(MessagingProviderSystemPrompt({ basePrompt, provider, chatUrl }))
			: basePrompt;
		return this.chat.forkMetadata
			? renderToMarkdown(
					ChatForkContextPrompt({
						basePrompt: renderedPrompt,
						forkMetadata: this.chat.forkMetadata,
						linkedStory: this._toolContext.linkedStory,
						storyOriginConversation: await resolveStoryOriginConversationSafely(this.chat),
					}),
				)
			: renderedPrompt;
	}

	private _trackMessageSent(
		tracking: MessageSentTracking,
		assistantMessage: UIMessage,
		stopReason: string | undefined,
		error: unknown,
	): void {
		posthog.capture(this.chat.userId, PostHogEvent.MessageSent, {
			project_id: this.chat.projectId,
			chat_id: this.chat.id,
			model_id: this._modelSelection.modelId,
			is_new_chat: tracking.isNewChat,
			source: this._profile.source,
			domain_host: tracking.domainHost,
			stop_reason: stopReason,
			...getAssistantMessageTrackingProperties(assistantMessage, error),
		});
	}

	private _scheduleMemoryExtraction(uiMessages: UIMessage[]): void {
		memoryService.safeScheduleMemoryExtraction({
			userId: this.chat.userId,
			projectId: this.chat.projectId,
			chatId: this.chat.id,
			messages: uiMessages,
			provider: this._modelSelection.provider,
			modelId: this._modelSelection.modelId,
			llmConfigId: this._modelSelection.llmConfigId,
			runId: this._usageContext.runId,
			billingMode: this._usageContext.billingMode,
		});
	}

	private _scheduleTitleGeneration(userMessageText: string): void {
		this._generateTitle(userMessageText).catch((err) => {
			logger.error(`Title generation failed: ${String(err)}`, {
				source: 'agent',
				projectId: this.chat.projectId,
				context: { chatId: this.chat.id },
			});
		});
	}

	private async _generateTitle(userMessageText: string): Promise<void> {
		const resolved = await resolveUserBackgroundModel({
			projectId: this.chat.projectId,
			userId: this.chat.userId,
			defaultCategory: 'title',
			fallback: this._modelSelection,
			preferredModelId: (selection) =>
				resolveAnnotationModelId(
					this.chat.projectId,
					selection,
					getProviderMeta(selection.provider).summaryModelId,
				),
			usageContext: {
				userId: this.chat.userId,
				projectId: this.chat.projectId,
				chatId: this.chat.id,
				runId: this._usageContext.runId,
				category: 'title',
				billingMode: this._usageContext.billingMode,
			},
		});
		if (!resolved) {
			return;
		}
		const { provider, model: modelResult } = resolved;

		const { text, usage } = await generateText({
			...disableModelReasoning(provider, modelResult),
			system: 'Generate a short, descriptive title (3-8 words) for this conversation based on the user message. Always generate a title, no matter the input. Only capitalize the first letter of the title and nouns. Answer with the title alone, without quotes or any other text.',
			messages: [
				{
					role: 'user',
					content: titleGenerationUserMessage(userMessageText),
				},
			],
			maxOutputTokens: TITLE_MAX_OUTPUT_TOKENS,
			experimental_telemetry: llmTelemetry('nao-generate-title', {
				sessionId: this.chat.id,
				userId: this.chat.userId,
				tags: [provider],
			}),
		});

		this._trackTitleGenerationInference(
			provider,
			modelResult.model.modelId,
			convertToTokenUsage(usage),
			resolved.llmConfigId,
		);

		const title = sanitizeTitle(text) || titleFromPrompt(userMessageText);
		if (!title) {
			return;
		}

		await chatQueries.renameChat(this.chat.id, title);

		try {
			this._streamWriter?.write({ type: 'data-chatTitleUpdate', data: { title } });
		} catch {
			// Stream may already be closed — the DB is updated regardless
		}
	}

	private _trackTitleGenerationInference(
		provider: LlmProvider,
		modelId: string,
		usage: TokenUsage,
		llmConfigId?: string,
	): void {
		scheduleSaveLlmInferenceRecord({
			type: 'title_generation',
			projectId: this.chat.projectId,
			userId: this.chat.userId,
			chatId: this.chat.id,
			llmProvider: provider,
			llmModelId: modelId,
			llmConfigId,
			...usage,
		});
	}

	private async _getTotalUsage(
		result: StreamTextResult<ReturnType<typeof getTools>, never> | undefined,
	): Promise<TokenUsage | undefined> {
		if (!result) {
			return undefined;
		}

		try {
			// totalUsage promise will throw if an error occured during the streaming
			return convertToTokenUsage(await result.totalUsage);
		} catch (error) {
			void error;
			return undefined;
		}
	}

	/**
	 * Runs the agent without persisting anything. `replyTo` can answer the end of a turn with a user
	 * message, and the run goes on with the same tools and query results until it returns nothing.
	 */
	async generate(
		uiMessages: UIMessage[],
		opts: {
			timezone?: string;
			chatUrl?: string;
			costs?: ModelCosts;
			replyTo?: (turn: AgentRunResult) => string | null;
		} = {},
	): Promise<AgentRunResult> {
		const startTime = performance.now();
		const messages = await this._buildModelMessages(uiMessages, undefined, opts.timezone, opts.chatUrl);
		try {
			let turn = await this._generateTurn(messages, opts.costs);
			const turns = [turn];
			let reply = opts.replyTo?.(turn);
			while (reply) {
				const replyMessage: ModelMessage = { role: 'user', content: reply };
				messages.push(...turn.responseMessages, replyMessage);
				turn = await this._generateTurn(messages, opts.costs);
				turns.push({ ...turn, responseMessages: [replyMessage, ...turn.responseMessages] });
				reply = opts.replyTo?.(turn);
			}
			return { ...combineAgentRuns(turns), durationMs: Math.round(performance.now() - startTime) };
		} finally {
			this._finish();
		}
	}

	private async _generateTurn(messages: ModelMessage[], costs?: ModelCosts): Promise<AgentRunResult> {
		const startTime = performance.now();
		this._runCompaction = new RunCompaction(compactionService);
		const result = await this._agent.generate({
			messages,
			abortSignal: this._abortController.signal,
		});
		const usage = convertToTokenUsage(result.totalUsage);

		return {
			text: normalizeCitationMarkers(result.text),
			usage,
			cost: await this._computeCost(usage, costs),
			finishReason: result.finishReason ?? 'stop',
			durationMs: Math.round(performance.now() - startTime),
			responseMessages: result.response.messages,
			steps: result.steps as AgentRunResult['steps'],
			responseParts: [],
			queryResults: this._toolContext.queryResults,
		};
	}

	/**
	 * Runs the agent like an interactive chat, so the answer is persisted and can be replayed,
	 * and waits for the whole loop to finish. For background runs that need the outcome (e.g. tests).
	 */
	async streamToCompletion(uiMessages: UIMessage[]): Promise<AgentRunResult> {
		const startTime = performance.now();
		await drainUIMessageStream(this.stream(uiMessages));
		await this.waitUntilFinished();

		const result = this._streamResult;
		if (!result) {
			throw new Error('The agent run did not start.');
		}
		const [text, totalUsage, finishReason, steps, response, output] = await Promise.all([
			result.text,
			result.totalUsage,
			result.finishReason,
			result.steps,
			result.response,
			this._profile.output ? result.output : undefined,
		]);
		const usage = convertToTokenUsage(totalUsage);

		return {
			text: normalizeCitationMarkers(text),
			usage,
			cost: await this._computeCost(usage),
			finishReason: finishReason ?? 'stop',
			durationMs: Math.round(performance.now() - startTime),
			responseMessages: response.messages,
			steps: steps as AgentRunResult['steps'],
			responseParts: [],
			queryResults: this._toolContext.queryResults,
			...(this._profile.output && { output }),
		};
	}

	private async _computeCost(usage: TokenUsage, costs?: ModelCosts): Promise<TokenCost> {
		return computeProjectModelCost(this.chat.projectId, this._modelSelection, usage, costs);
	}

	checkIsUserOwner(userId: string): boolean {
		return this.chat.userId === userId;
	}

	stop(): void {
		this._abortController.abort();
	}

	/** Returns false when the run cannot pick the message up anymore. */
	steer(steer: SteerPart): boolean {
		if (this.isStopped || !this._streamWriter) {
			return false;
		}
		this._pendingSteers.push(steer);
		return true;
	}

	get isStopped(): boolean {
		return this._abortController.signal.aborted;
	}

	waitUntilFinished(): Promise<void> {
		return this._finished;
	}

	private _markFinished(): void {
		this._resolveFinished?.();
		this._resolveFinished = undefined;
	}

	private _finish(): void {
		try {
			forgetPreviewScreenshots(this._toolContext.usageRunId ?? this.chat.id);
			this._onDispose();
		} finally {
			this._markFinished();
		}
	}

	private _addCitationContext(messages: UIMessage[]): UIMessage[] {
		const messagesWithQuotes = quoteEarlierCitations(messages);
		const [lastUserMessage] = findLastUserMessage(messagesWithQuotes);
		const citations = lastUserMessage?.citations;
		if (!citations?.length) {
			return messagesWithQuotes;
		}

		return this._transformLastUserMessageText(messagesWithQuotes, (text) => {
			const context = describeCitations(citations, text);
			return text ? `${context}\n\n${text}` : context;
		});
	}

	private async _addStoryFilterContext(
		messages: UIMessage[],
		storyFilters?: ShownStoryFilters,
	): Promise<UIMessage[]> {
		const context = await describeShownStoryFilters(this.chat, storyFilters);
		if (!context) {
			return messages;
		}
		return this._transformLastUserMessageText(messages, (text) => `${context}\n\n${text}`);
	}

	private _addStoryMode(messages: UIMessage[], mentions?: Mention[]): UIMessage[] {
		const mode = resolveStoryMode(mentions, this._userGroupAccess);
		if (!mode) {
			return messages;
		}
		const instruction = STORY_MODE_INSTRUCTIONS[mode];
		return this._transformLastUserMessageText(messages, (text) => `${instruction}\n\n${text}`);
	}

	private _addSkills(messages: UIMessage[], mentions?: Mention[]): UIMessage[] {
		const skillMention = mentions?.find(
			(m) =>
				m.trigger === '/' &&
				(isSkillGranted(this._toolContext.skillsAccess, m.id) || this._findPersonalSkill(m.id) !== undefined),
		);
		const skillContent = skillMention ? this._getMentionedSkillContent(skillMention.id) : undefined;
		if (!skillMention || !skillContent) {
			return messages;
		}
		const skill = truncateMiddle(skillContent, 16_000);
		return this._transformLastUserMessageText(messages, (text) =>
			this._expandSkillMention(text, skillMention, skill),
		);
	}

	/** A project skill wins over a personal skill of the same name, as the skills listing does. */
	private _getMentionedSkillContent(name: string): string | undefined {
		if (isSkillGranted(this._toolContext.skillsAccess, name)) {
			const projectContent = skillService.getSkillContent(this.chat.projectId, name);
			if (projectContent) {
				return projectContent;
			}
		}
		return this._findPersonalSkill(name)?.body;
	}

	private _findPersonalSkill(name: string) {
		return this._toolContext.personalSkills?.find((skill) => skill.name === name);
	}

	private _expandSkillMention(text: string, mention: Mention, skill: string): string {
		const tokens = [`${mention.trigger}[${mention.label}]`, `${mention.trigger}[${mention.id}]`];
		const matchedToken = tokens.find((token) => text.includes(token));
		if (matchedToken) {
			return text.replaceAll(matchedToken, () => skill).trim();
		}
		const rest = text.trim();
		return rest ? `${skill}\n\n${rest}` : skill;
	}

	private _addDatabaseContext(messages: UIMessage[], mentions?: Mention[]): UIMessage[] {
		const mentionIds = mentions?.filter((m) => m.trigger === '@').map((m) => m.id) ?? [];
		const schemaKeys = mentionIds.map(getSchemaKeyFromMentionId).filter((key): key is string => key !== null);
		const contextParts = [
			...mentionIds.filter(isTableMentionId).map((fqdn) => this._tableContext(fqdn)),
			...schemaKeys.map((schemaKey) => this._schemaContext(schemaKey)),
		].filter((part): part is string => part !== undefined);

		if (contextParts.length === 0) {
			return messages;
		}

		const dbContext = contextParts.join('\n\n');
		return this._transformLastUserMessageText(
			messages,
			(text) => `${text}\n\n---\nReferenced tables:\n${dbContext}`,
		);
	}

	private _addMentionedConnectors(messages: UIMessage[], mentions?: Mention[]): UIMessage[] {
		const servers = getMentionedConnectors(mentions, this._toolContext.mcpAccess);
		if (servers.length === 0) {
			return messages;
		}
		return this._transformLastUserMessageText(
			messages,
			(text) => `${text}\n\n---\nThe user wants you to use these MCP servers: ${servers.join(', ')}`,
		);
	}

	private _tableContext(fqdn: string): string | undefined {
		const content = getTableColumnsContent(
			this._toolContext.projectFolder,
			fqdn,
			this._toolContext.warehouseTableAccess,
			this._toolContext.warehouseColumnSecurity,
		);
		return content ? `[Table: ${fqdn}]\n${content}` : undefined;
	}

	/** Only the first tables of a large schema come with their columns, the next ones are named, the rest counted. */
	private _schemaContext(schemaKey: string): string | undefined {
		const fqdns = listSchemaTableFqdns(
			this._toolContext.projectFolder,
			schemaKey,
			this._toolContext.warehouseTableAccess,
		);
		if (fqdns.length === 0) {
			return undefined;
		}
		const detailedTables = fqdns.slice(0, MAX_SCHEMA_TABLES_WITH_COLUMNS).map((fqdn) => this._tableContext(fqdn));
		const otherTables = fqdns.slice(MAX_SCHEMA_TABLES_WITH_COLUMNS, MAX_SCHEMA_TABLES_NAMED);
		const unnamedCount = Math.max(fqdns.length - MAX_SCHEMA_TABLES_NAMED, 0);
		return [
			`[Schema: ${schemaKey}] ${fqdns.length} tables`,
			...detailedTables,
			otherTables.length > 0 ? `Other tables of ${schemaKey}: ${otherTables.join(', ')}` : undefined,
			unnamedCount > 0
				? `${unnamedCount} more tables of ${schemaKey} are not listed: search the context for them.`
				: undefined,
		]
			.filter((part): part is string => part !== undefined)
			.join('\n\n');
	}

	private _transformLastUserMessageText(messages: UIMessage[], transform: (text: string) => string): UIMessage[] {
		const [lastUserMessage, lastUserMessageIndex] = findLastUserMessage(messages);
		if (!lastUserMessage) {
			return messages;
		}

		const textPartIndex = lastUserMessage.parts.findIndex((part) => part.type === 'text');
		if (textPartIndex === -1) {
			return messages;
		}

		const textPart = lastUserMessage.parts[textPartIndex] as { type: 'text'; text: string };
		const updatedMessages = [...messages];
		const newParts = [...lastUserMessage.parts];
		newParts[textPartIndex] = { type: 'text', text: transform(textPart.text) };
		updatedMessages[lastUserMessageIndex] = { ...lastUserMessage, parts: newParts };
		return updatedMessages;
	}

	/**
	 * Add Anthropic cache breakpoints to messages.
	 * Applies to direct Anthropic, Vertex Claude, and Bedrock Anthropic models.
	 * The one-hour system breakpoint is applied separately to instructions.
	 */
	private _addCache(messages: ModelMessage[]): ModelMessage[] {
		return addPromptCache(messages, this._modelSelection);
	}

	getModelId(): string {
		return this._modelSelection.modelId;
	}

	getModelSelection(): LlmSelectedModel {
		return { ...this._modelSelection };
	}
}

type MessageLike = Omit<UIMessage, 'id'>;

/**
 * Turns the attachments of a conversation into something a provider can consume.
 *
 * An image is inlined: its `/i/{id}` URL becomes the raw base64 payload. The AI SDK's
 * `convertToModelMessages` maps `FileUIPart.url` → `FilePart.data`, and a data-URL string
 * (data:…) would be misread as a link to download — the mediaType already travels in its
 * own field, so the bare base64 string is what the provider needs.
 *
 * A document in permanent storage is replaced by a line naming where it lives. Its bytes
 * stay out of the context window; the model reads the path when the question needs it.
 */
async function resolveAttachments<T extends MessageLike>(
	messages: T[],
	options: { showsImageLinks: boolean },
): Promise<T[]> {
	const imageData = await loadImageData(messages);

	return messages.map((message) => ({
		...message,
		parts: message.parts.flatMap((part): UIMessagePart[] => {
			if (part.type !== 'file') {
				return [part];
			}

			const imageId = getImageIdFromUrl(part.url);
			if (imageId) {
				const base64Data = imageData.get(imageId);
				if (!base64Data) {
					return [part];
				}
				const inlinedImage = { ...part, url: base64Data };
				return options.showsImageLinks ? [inlinedImage, describeAttachedImage(imageId)] : [inlinedImage];
			}

			if (isStoragePath(part.url)) {
				return [{ type: 'text' as const, text: describeStoredAttachment(part) }];
			}

			return [part];
		}),
	}));
}

async function loadImageData(messages: MessageLike[]): Promise<Map<string, string>> {
	const imageIds = new Set<string>();
	for (const message of messages) {
		for (const part of message.parts) {
			const imageId = part.type === 'file' ? getImageIdFromUrl(part.url) : undefined;
			if (imageId) {
				imageIds.add(imageId);
			}
		}
	}

	const imageData = new Map<string, string>();
	await Promise.all(
		[...imageIds].map(async (id) => {
			const image = await imageQueries.getImageById(id);
			if (image) {
				imageData.set(id, image.data);
			}
		}),
	);

	return imageData;
}

/** The link a story shows the image with, since the model only receives its pixels. */
function describeAttachedImage(imageId: string): UIMessagePart {
	return { type: 'text', text: `[The image above is ${storyAttachmentSource(imageId)}]` };
}

function describeStoredAttachment(part: { url: string; mediaType: string; filename?: string }): string {
	const name = part.filename ?? part.url.split('/').pop();
	const workbookHint =
		fileExtension(name ?? '') === 'xlsx'
			? ' Reading a workbook gives you its sheet names and the shape of each, which is what you need before querying one.'
			: '';

	return `[The user attached ${name} (${part.mediaType}) to this message. It is saved at ${part.url}. Its contents are not included here: read that path when you need them.${workbookHint}]`;
}

/** Only the last message has its citations described in full; earlier ones read with each quote in place of `❝[n]`. */
function quoteEarlierCitations(messages: UIMessage[]): UIMessage[] {
	const [, lastUserMessageIndex] = findLastUserMessage(messages);
	return messages.map((message, index) => {
		const citations = message.citations;
		if (index === lastUserMessageIndex || message.role !== 'user' || !citations?.length) {
			return message;
		}
		const parts = message.parts.map((part) =>
			part.type === 'text' ? { ...part, text: quoteCitationTokens(part.text, citations) } : part,
		);
		return { ...message, parts };
	});
}

/** Citations placed inline appear in the text as `❝[n]`; older messages carry them apart from the text. */
function describeCitations(citations: CitationData[], text: string): string {
	const isPlacedInline = text.includes(`${CITATION_MENTION_TRIGGER}[`);
	if (citations.length === 1 && !isPlacedInline) {
		return describeCitation(citations[0]);
	}
	const numbered = citations.map((citation, index) => `${index + 1}. ${describeCitation(citation)}`);
	const reference = isPlacedInline
		? `In their message, ${CITATION_MENTION_TRIGGER}[n] stands for element n`
		: 'They may refer to them by number';
	return `The user cites ${citations.length} story elements. ${reference}:\n${numbered.join('\n')}`;
}

function describeCitation({ start, end, text, storySlug, block, intent }: CitationData): string {
	if (!block) {
		const position = end > start ? ` (chars ${start}–${end})` : '';
		return `[The user is referring to the following text selection${position}:\n"${text}"]`;
	}
	if (block.kind === CODE_CITATION_KIND) {
		return `[The user is asking about ${describeCode(block)} of ${describeStory(storySlug)}:\n\`\`\`\n${text}\n\`\`\`]`;
	}
	if (intent === 'ask') {
		const quote = text && text !== block.title ? `:\n"${text}"` : '';
		return `[The user is asking about ${describeStoryElement(block)} of ${describeStory(storySlug)}${quote}]`;
	}
	if (!storySlug) {
		return `[The user is referring to ${describeStoryElement(block)} of an inline page shown in this chat. Apply their request to that block in the page's app.jsx, then show the page again with page_preview and page_render.]`;
	}
	return `[The user is referring to ${describeStoryElement(block)} of ${describeStory(storySlug)}. Apply their request to that block in the story's source and publish again.]`;
}

function describeStory(storySlug: string | undefined): string {
	return storySlug ? `the story "${storySlug}"` : 'the story they are looking at';
}

function describeCode({ title, lines }: StoryBlockReference): string {
	const source = title ? `the file ${title}` : 'the source';
	if (!lines) {
		return `code from ${source}`;
	}
	const range = lines.start === lines.end ? `line ${lines.start}` : `lines ${lines.start}–${lines.end}`;
	return `${range} of ${source}`;
}

export function describeStoryElement(block: StoryBlockReference): string {
	if (block.kind === 'text') {
		return 'a passage of text';
	}
	if (block.part?.kind === 'element') {
		return describeSelectableElement(block.part, block.kind === STORY_ELEMENT_BLOCK_KIND ? undefined : block);
	}
	if (!block.part) {
		return describeBlock(block);
	}
	return `${describePart(block.part)} ${PARTS_INSIDE_BLOCK.has(block.part.kind) ? 'in' : 'of'} ${describeBlock(block)}`;
}

function describeBlock({ kind, title, queryId }: StoryBlockReference): string {
	const titled = title ? ` ${JSON.stringify(title)}` : '';
	const query = queryId ? `, reading ${queryId}` : '';
	return `the ${kind} block${titled}${query}`;
}

function describeSelectableElement({ label, value }: StoryBlockPart, block?: StoryBlockReference): string {
	const detail = value ? ` (${JSON.stringify(value)})` : '';
	const place = block ? ` in ${describeBlock(block)}` : '';
	return `the element ${JSON.stringify(label ?? '')}${detail}${place}, marked with selectable() in the story's source`;
}

const PARTS_INSIDE_BLOCK: ReadonlySet<StoryBlockPartKind> = new Set(['data-point', 'cell']);

const PART_NOUNS: Record<StoryBlockPartKind, string> = {
	title: 'title',
	description: 'description',
	'x-axis': 'x-axis name',
	'y-axis': 'y-axis name',
	'axis-tick': 'axis tick',
	'legend-item': 'legend entry',
	'data-point': 'data point',
	'reference-line': 'reference line',
	'kpi-name': 'KPI name',
	'kpi-value': 'KPI value',
	'kpi-comparison': 'KPI comparison',
	column: 'column',
	cell: 'cell',
	element: 'element',
};

function describePart({ kind, label, series, category, value }: StoryBlockPart): string {
	const isCell = kind === 'cell';
	const name = kind === 'data-point' ? (category ?? label) : isCell ? (series ?? label) : label;
	const secondary = isCell ? { word: 'row', text: category } : { word: 'series', text: series };
	const parts = [`the ${PART_NOUNS[kind]}`];
	if (name) {
		parts.push(JSON.stringify(name));
	}
	if (secondary.text && secondary.text !== name) {
		parts.push(`of ${secondary.word} ${JSON.stringify(secondary.text)}`);
	}
	if (value) {
		parts.push(`(value ${value})`);
	}
	return parts.join(' ');
}

/** Messaging and automation entry points may be the first to reach a project after a restart. */
async function safeInitializeProjectState(projectId: string, knownProjectPath?: string | null): Promise<void> {
	await Promise.all([
		skillService.initializeSkills(projectId, knownProjectPath).catch((error) => {
			logger.warn(`Failed to initialize skills for project ${projectId}: ${String(error)}`, { source: 'agent' });
		}),
		mcpService.initializeMcpState(projectId, knownProjectPath).catch((error) => {
			logger.warn(`Failed to initialize MCP for project ${projectId}: ${String(error)}`, { source: 'agent' });
		}),
	]);
}

/** One result for a conversation of several turns: the last turn's answer, with the totals and traces of all of them. */
export function combineAgentRuns([firstTurn, ...nextTurns]: AgentRunResult[]): AgentRunResult {
	return nextTurns.reduce<AgentRunResult>(
		(combined, turn) => ({
			...turn,
			usage: sumCounts(combined.usage, turn.usage),
			cost: sumCounts(combined.cost, turn.cost),
			durationMs: combined.durationMs + turn.durationMs,
			responseMessages: [...combined.responseMessages, ...turn.responseMessages],
			steps: [...combined.steps, ...turn.steps],
			responseParts: [...combined.responseParts, ...turn.responseParts],
			queryResults: new Map([...combined.queryResults, ...turn.queryResults]),
		}),
		firstTurn,
	);
}

function sumCounts<T extends Partial<Record<keyof T, number>>>(first: T, second: T): T {
	const keys = new Set([...Object.keys(first), ...Object.keys(second)] as (keyof T)[]);
	return Object.fromEntries(
		[...keys].map((key) => {
			const [a, b] = [first[key], second[key]];
			return [key, a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0)];
		}),
	) as T;
}

// Singleton instance of the agent service
export const agentService = new AgentService();

/**
 * A past call of a tool this run lacks, such as `page_render` once custom stories are off, must still replay through
 * its `toModelOutput`: otherwise its whole output, built page included, reaches the model as JSON.
 */
function withReplayedTools(agentTools: AgentTools): AgentTools {
	return { ...uiToolset, ...agentTools } as AgentTools;
}
