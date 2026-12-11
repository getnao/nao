import type { LlmProvider, LlmSelectedModel } from '@nao/shared/types';
import { ModelMessage, Tool } from 'ai';

import { CompactionLLM } from '../agents/compaction';
import type { ManagedAiUsageContext } from '../agents/managed-ai';
import { disableModelReasoning, getProviderMeta } from '../agents/providers';
import type { DBChat } from '../db/abstractSchema';
import { renderToMarkdown, XML } from '../lib/markdown';
import type { CompactionPart, TokenUsage, UIMessage } from '../types/chat';
import { ICompactionLLM } from '../types/compaction';
import {
	findFirstNonSystemMessageIndex,
	findLastCompactionPart,
	findLastUserMessage,
	findLastUserMessageIndex,
} from '../utils/ai';
import { debugCompaction } from '../utils/debug';
import { resolveAnnotationModelId } from '../utils/llm';
import { sanitizeToolCalls } from '../utils/model-message';
import { scheduleSaveLlmInferenceRecord } from '../utils/schedule-task';
import { resolveUserBackgroundModel } from './background-model.service';
import { ITokenCounter, TokenCounter } from './token-counter';

const CONTEXT_WINDOW_COMPACTION_THRESHOLD = 0.75;

export interface CompactIfNeededOptions extends CompactConversationOptions {
	onCompactionStarted: () => void;
	onCompactionFinished: (result: CompactionPart) => void;
}

interface CompactionResult {
	summary: string;
	usage: TokenUsage;
}

interface CompactConversationOptions {
	chat: Pick<DBChat, 'id' | 'projectId' | 'userId'>;
	modelSelection: LlmSelectedModel;
	runId?: string;
	billingMode?: ManagedAiUsageContext['billingMode'];
	messages: ModelMessage[];
	tools: Record<string, Tool>;
	toolTokens?: number;
	maxOutputTokens: number;
	contextWindow: number;
}

interface ResolvedCompactionLLM {
	llm: ICompactionLLM;
	provider: LlmProvider;
	llmConfigId?: string;
}

interface CompactionServiceOptions {
	createCompactionLlm: (...args: ConstructorParameters<typeof CompactionLLM>) => ICompactionLLM;
	tokenCounter: ITokenCounter;
}

export class CompactionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'CompactionError';
	}
}

/**
 * Compaction state of a single agent run. The AI SDK rebuilds the step input from the original
 * history on every step, so the summary must be reapplied each step and is computed at most once.
 */
export class RunCompaction {
	private _attempted = false;
	private _summary: string | undefined;
	private _cachedToolsRef: Record<string, Tool> | undefined;
	private _cachedToolTokens: number | undefined;

	constructor(private readonly service: CompactionService) {}

	async apply(opts: CompactIfNeededOptions): Promise<void> {
		if (this._attempted) {
			this._reapply(opts.messages);
			return;
		}

		const toolTokens = await this._resolveToolTokens(opts.tools, opts.toolTokens);
		await this.service.compactConversationIfNeeded({
			...opts,
			toolTokens,
			onCompactionStarted: () => {
				this._attempted = true;
				opts.onCompactionStarted();
			},
			onCompactionFinished: (result) => {
				this._summary = result.error ? undefined : result.summary;
				opts.onCompactionFinished(result);
			},
		});
	}

	private async _resolveToolTokens(tools: Record<string, Tool>, provided?: number): Promise<number> {
		if (provided !== undefined) {
			return provided;
		}
		if (this._cachedToolsRef === tools && this._cachedToolTokens !== undefined) {
			return this._cachedToolTokens;
		}
		const estimated = await this.service.estimateToolTokens(tools);
		this._cachedToolsRef = tools;
		this._cachedToolTokens = estimated;
		return estimated;
	}

	private _reapply(messages: ModelMessage[]): void {
		if (this._summary !== undefined) {
			this.service.applySummary(messages, this._summary);
		}
	}
}

export class CompactionService {
	private readonly _tc: ITokenCounter;

	constructor(private readonly options: CompactionServiceOptions) {
		this._tc = options.tokenCounter;
	}

	/** Rebuilds conversation history from the latest stored compaction marker. */
	useLastCompaction(messages: UIMessage[]): Omit<UIMessage, 'id'>[] {
		const [lastCompaction, messageIdx] = findLastCompactionPart(messages);
		if (!lastCompaction) {
			return messages;
		}

		return this._addPartialSummary(messages, lastCompaction.summary, messageIdx);
	}

	/** Rehydrates a partial compaction by prepending the summary to remaining recent messages. */
	private _addPartialSummary(
		messages: UIMessage[],
		compactionSummary: string,
		compactionMessageIdx: number,
	): Omit<UIMessage, 'id'>[] {
		const [_, userMessageBeforeCompactionIdx] = findLastUserMessage(messages, { beforeIdx: compactionMessageIdx });
		if (userMessageBeforeCompactionIdx === undefined) {
			return messages;
		}

		const selectedMessages = messages.slice(userMessageBeforeCompactionIdx);
		return [this._createSummaryUIMessage(compactionSummary), ...selectedMessages];
	}

	/** Replaces the history before the latest user message with the summary, in place. */
	applySummary(messages: ModelMessage[], summary: string): void {
		const firstNonSystemIndex = findFirstNonSystemMessageIndex(messages);
		const lastUserIndex = findLastUserMessageIndex(messages);
		if (firstNonSystemIndex === -1 || lastUserIndex <= firstNonSystemIndex) {
			return;
		}

		messages.splice(
			firstNonSystemIndex,
			lastUserIndex - firstNonSystemIndex,
			this._createSummaryModelMessage(summary),
		);
	}

	private _createSummaryUIMessage(summary: string): Omit<UIMessage, 'id'> {
		return {
			role: 'assistant',
			parts: [{ type: 'text', text: summary }],
		};
	}

	/**
	 * Triggers compaction if the conversation exceeds the configured threshold.
	 */
	async compactConversationIfNeeded({
		onCompactionStarted,
		onCompactionFinished,
		...opts
	}: CompactIfNeededOptions): Promise<CompactionPart | undefined> {
		const shouldCompact = await this._shouldCompact(opts);
		if (!shouldCompact) {
			return undefined;
		}

		onCompactionStarted();

		try {
			const result = await this._compactConversation(opts);
			onCompactionFinished(result);
			return result;
		} catch (error) {
			onCompactionFinished({ summary: '', error: String(error) });
			return undefined;
		}
	}

	estimateToolTokens(tools: Record<string, Tool>): Promise<number> {
		return this._tc.estimateTools(tools);
	}

	private async _shouldCompact({
		messages,
		tools,
		toolTokens: providedToolTokens,
		maxOutputTokens,
		contextWindow,
	}: CompactConversationOptions): Promise<boolean> {
		const messageTokens = this._tc.estimateMessages(messages);
		const toolTokens = providedToolTokens ?? (await this._tc.estimateTools(tools));
		const total = messageTokens + toolTokens + maxOutputTokens;
		const threshold = contextWindow * CONTEXT_WINDOW_COMPACTION_THRESHOLD;

		debugCompaction('token estimate', { messageTokens, toolTokens, total, threshold });
		return total > threshold;
	}

	/**
	 * Compacts the conversation by summarizing the messages up to the latest user message (last user/assistant turn).
	 * All messages after the last user message are kept veribatim in the conversation.
	 */
	private async _compactConversation(opts: CompactConversationOptions): Promise<CompactionResult> {
		const lastUserIndex = this._findLastUserMessageIndex(opts.messages);
		const firstNonSystemIndex = this._findFirstNonSystemMessageIndex(opts.messages);

		if (firstNonSystemIndex > lastUserIndex) {
			throw new CompactionError('User message must come after the first non-system message.');
		}

		const compaction = await this._resolveCompactionLLM(
			opts.chat,
			opts.modelSelection,
			opts.runId,
			opts.billingMode,
		);
		if (!compaction) {
			throw new CompactionError('Failed to resolve LLM.');
		}

		const result = await this._compactUpToLastUserMessage(compaction, opts, firstNonSystemIndex, lastUserIndex);
		this._trackInference(opts, compaction.provider, compaction.llm.modelId, result.usage, compaction.llmConfigId);

		return result;
	}

	private _findLastUserMessageIndex(messages: ModelMessage[]): number {
		const index = findLastUserMessageIndex(messages);
		if (index === -1) {
			throw new CompactionError('Messages must contain a user message.');
		}
		return index;
	}

	private _findFirstNonSystemMessageIndex(messages: ModelMessage[]): number {
		const index = findFirstNonSystemMessageIndex(messages);
		if (index === -1) {
			throw new CompactionError('Messages must contain a non-system message.');
		}
		return index;
	}

	private async _resolveCompactionLLM(
		chat: Pick<DBChat, 'id' | 'projectId' | 'userId'>,
		selectedModel: LlmSelectedModel,
		runId?: string,
		billingMode?: ManagedAiUsageContext['billingMode'],
	): Promise<ResolvedCompactionLLM | undefined> {
		const resolved = await resolveUserBackgroundModel({
			projectId: chat.projectId,
			userId: chat.userId,
			defaultCategory: 'compaction',
			fallback: selectedModel,
			preferredModelId: (selection) =>
				resolveAnnotationModelId(
					chat.projectId,
					selection,
					getProviderMeta(selection.provider).extractorModelId,
				),
			usageContext: {
				userId: chat.userId,
				projectId: chat.projectId,
				chatId: chat.id,
				runId,
				category: 'compaction',
				billingMode,
			},
		});
		if (!resolved) {
			return undefined;
		}
		return {
			llm: this.options.createCompactionLlm(disableModelReasoning(resolved.provider, resolved.model), this._tc),
			provider: resolved.provider,
			llmConfigId: resolved.llmConfigId,
		};
	}

	/** Summarizes conversation up to the latest user message and replaces that range in-place. */
	private async _compactUpToLastUserMessage(
		{ llm, provider }: ResolvedCompactionLLM,
		opts: CompactConversationOptions,
		firstNonSystemIndex: number,
		lastUserIndex: number,
	): Promise<CompactionResult> {
		if (firstNonSystemIndex === lastUserIndex) {
			throw new CompactionError('Conversation must contain non-system messages before the user message.');
		}

		const messagesToSummarize = opts.messages.slice(firstNonSystemIndex, lastUserIndex);
		const { summary, usage } = await llm.compact(sanitizeToolCalls(messagesToSummarize, provider));
		this.applySummary(opts.messages, summary);

		return { summary, usage };
	}

	private _createSummaryModelMessage(summary: string): ModelMessage {
		return {
			role: 'assistant',
			content: renderToMarkdown(
				XML({
					tag: 'conversation-summary',
					children: [summary],
				}),
			),
		};
	}

	private _trackInference(
		opts: CompactConversationOptions,
		provider: LlmProvider,
		modelId: string,
		usage: TokenUsage,
		llmConfigId?: string,
	) {
		scheduleSaveLlmInferenceRecord({
			type: 'compaction',
			projectId: opts.chat.projectId,
			userId: opts.chat.userId,
			chatId: opts.chat.id,
			llmProvider: provider,
			llmModelId: modelId,
			llmConfigId,
			...usage,
		});
	}
}

export const compactionService = new CompactionService({
	createCompactionLlm: (...args) => new CompactionLLM(...args),
	tokenCounter: new TokenCounter(),
});
