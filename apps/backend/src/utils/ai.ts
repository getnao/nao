import type { LlmProvider } from '@nao/shared/types';
import { isToolUIPart, LanguageModelUsage, ModelMessage, parsePartialJson } from 'ai';

import { resolveModelPrices } from '../agents/model-prices';
import { type ITokenCounter, tokenCounter } from '../services/token-counter';
import { CompactionPart, TokenCost, TokenUsage, UIMessage, UIMessagePart, UIToolPart } from '../types/chat';
import type { CustomModelMetadata, ModelCosts } from '../types/llm';

const SETTLED_TOOL_STATES = new Set<string>(['output-available', 'output-error', 'output-denied']);

const INTERRUPTED_TOOL_ERROR_TEXT = 'The tool call was interrupted by the user before it could complete.';

const FAILED_REQUEST_ERROR_MAX_LENGTH = 300;

export const MALFORMED_TOOL_INPUT_ERROR_TEXT =
	'The arguments of this tool call were cut off before they formed valid JSON, so the tool did not run. ' +
	'The input shown is what could be recovered from the partial arguments. ' +
	'If the call is still needed, make it again with complete arguments, splitting the work into smaller calls if they were too long.';

export const CONTINUE_AFTER_OUTPUT_LIMIT =
	'Your last response was cut off because it reached the output token limit. ' +
	'Continue from the exact character where it stopped, even in the middle of a word, a table or a code block, ' +
	'without apologizing, recapping or repeating anything. ' +
	'If nothing was written yet, think less and answer now.';

export const convertToTokenUsage = (usage: LanguageModelUsage): TokenUsage => ({
	inputTotalTokens: usage.inputTokens,
	inputNoCacheTokens: usage.inputTokenDetails.noCacheTokens,
	inputCacheReadTokens: usage.inputTokenDetails.cacheReadTokens,
	inputCacheWriteTokens:
		usage.inputTokenDetails.cacheWriteTokens !== undefined ? usage.inputTokenDetails.cacheWriteTokens : 0,
	outputTotalTokens: usage.outputTokens,
	outputTextTokens: usage.outputTokenDetails.textTokens,
	outputReasoningTokens: usage.outputTokenDetails.reasoningTokens,
	totalTokens: usage.totalTokens,
});

export function sumTokenUsages(usages: TokenUsage[]): TokenUsage {
	return usages.reduce((total, usage) => {
		const keys = Object.keys(usage) as (keyof TokenUsage)[];
		const sums = keys.map((key) => [key, addTokens(total[key], usage[key])]);
		return Object.fromEntries(sums) as TokenUsage;
	});
}

/** Leaves out the runs that failed before their provider reported a usage, whose promise rejects. */
export async function sumReportedUsages(usages: PromiseLike<LanguageModelUsage>[]): Promise<TokenUsage | undefined> {
	const settled = await Promise.allSettled(usages);
	const reported = settled.flatMap((usage) =>
		usage.status === 'fulfilled' ? [convertToTokenUsage(usage.value)] : [],
	);
	return reported.length > 0 ? sumTokenUsages(reported) : undefined;
}

function addTokens(left: number | undefined, right: number | undefined): number | undefined {
	return left === undefined && right === undefined ? undefined : (left ?? 0) + (right ?? 0);
}

export const convertToCost = (
	usage: TokenUsage,
	provider: LlmProvider,
	modelId: string,
	customModels: CustomModelMetadata[] = [],
	costs?: ModelCosts,
): TokenCost => {
	const declaredCosts = customModels.find((m) => m.id === modelId)?.costPerM;
	const costPerM = resolveModelPrices(provider, modelId, declaredCosts) ?? costs;

	if (!costPerM) {
		return {
			inputNoCache: undefined,
			inputCacheRead: undefined,
			inputCacheWrite: undefined,
			output: undefined,
			totalCost: undefined,
		};
	}

	const cost = {
		inputNoCache: ((usage.inputNoCacheTokens ?? 0) * (costPerM.inputNoCache ?? 0)) / 1_000_000,
		inputCacheRead: ((usage.inputCacheReadTokens ?? 0) * (costPerM.inputCacheRead ?? 0)) / 1_000_000,
		inputCacheWrite: ((usage.inputCacheWriteTokens ?? 0) * (costPerM.inputCacheWrite ?? 0)) / 1_000_000,
		output: ((usage.outputTotalTokens ?? 0) * (costPerM.output ?? 0)) / 1_000_000,
	};

	return {
		...cost,
		totalCost: Object.values(cost).reduce((acc, curr) => acc + curr, 0),
	};
};

export const extractLastTextFromMessage = (message: UIMessage): string => {
	for (let i = message.parts.length - 1; i >= 0; i--) {
		const part = message.parts[i];
		if (part.type === 'text' && part.text) {
			return part.text;
		}
	}
	return '';
};

export const findLastUserMessage = (
	messages: UIMessage[],
	{
		beforeIdx,
	}: {
		beforeIdx?: number;
	} = {},
): [message: UIMessage, idx: number] | [undefined, undefined] => {
	// Start at beforeIdx if provided, otherwise start at the end of the messages
	const endIdx = Math.min(messages.length - 1, beforeIdx ?? Infinity);
	for (let i = endIdx; i >= 0; i--) {
		if (messages[i].role === 'user') {
			return [messages[i], i];
		}
	}
	return [undefined, undefined];
};

export const getLastUserMessageText = (messages: UIMessage[]): string => {
	const [lastUserMessage] = findLastUserMessage(messages);
	if (!lastUserMessage) {
		return '';
	}
	return extractLastTextFromMessage(lastUserMessage);
};

export const createChatTitle = ({ text }: { text: string }) => {
	return text.slice(0, 64);
};

export const checkAssistantMessageHasContent = (message: UIMessage): boolean =>
	message.parts.some(
		(part) =>
			part.type !== 'step-start' &&
			part.type !== 'tool-suggest_follow_ups' &&
			part.type !== 'reasoning' &&
			part.type !== 'data-newChat' &&
			part.type !== 'data-newUserMessage',
	);

export const joinAllTextParts = (message: UIMessage, separator: string = '\n'): string => {
	return message.parts
		.filter((part) => part.type === 'text')
		.map((part) => part.text)
		.join(separator)
		.trim();
};

/**
 * A user message whose request failed before any answer, such as an image the model cannot read,
 * would make every later request fail too, so the model gets a note in its place.
 */
export function excludeFailedRequests(messages: UIMessage[]): UIMessage[] {
	const lastIndex = messages.length - 1;
	return messages.map((message, index) =>
		message.failedRequestError && index < lastIndex
			? toFailedRequestNote(message, message.failedRequestError)
			: message,
	);
}

function toFailedRequestNote(message: UIMessage, error: string): UIMessage {
	const text = `[A user message was excluded here because the model request it started failed with: "${error.slice(0, FAILED_REQUEST_ERROR_MAX_LENGTH)}". Its text and attachments are not shown.]`;
	return { ...message, parts: [{ type: 'text', text }] };
}

/** Leaves every tool part in a settled state the next model request can be built from. */
export function settleToolParts(messages: UIMessage[]): Promise<UIMessage[]> {
	return recoverMalformedToolInputs(settleInterruptedToolParts(messages));
}

export function settleInterruptedToolParts(messages: UIMessage[]): UIMessage[] {
	return messages.map((message) => {
		if (message.role !== 'assistant') {
			return message;
		}
		let changed = false;
		const newParts = message.parts.map((part) => {
			if (!isToolUIPart(part) || isToolPartSettled(part)) {
				return part;
			}
			changed = true;
			return {
				...part,
				state: 'output-error',
				input: part.input ?? {},
				errorText: INTERRUPTED_TOOL_ERROR_TEXT,
			} as UIMessagePart;
		});
		return changed ? { ...message, parts: newParts } : message;
	});
}

/** A preliminary output is progress a still-running tool streamed, not a settled result. */
function isToolPartSettled(part: Extract<UIMessagePart, { state: string }>): boolean {
	const isPreliminary = 'preliminary' in part && part.preliminary === true;
	return SETTLED_TOOL_STATES.has(part.state) && !isPreliminary;
}

/**
 * A tool call whose arguments failed to parse is `output-error` with no object `input`: the raw
 * text or value lives in `rawInput`. `convertToModelMessages` would send it back as the tool-call
 * input on the next turn, and providers reject anything but an object. The call is given the object
 * recoverable from it; when the text was cut off mid-arguments (max output tokens, a dropped
 * stream), the error is replaced with one the model can act on.
 */
export async function recoverMalformedToolInputs(messages: UIMessage[]): Promise<UIMessage[]> {
	return Promise.all(messages.map(recoverMessageToolInputs));
}

async function recoverMessageToolInputs(message: UIMessage): Promise<UIMessage> {
	if (message.role !== 'assistant') {
		return message;
	}
	let changed = false;
	const newParts = await Promise.all(
		message.parts.map(async (part) => {
			if (!isToolUIPart(part) || !hasMissingInput(part)) {
				return part;
			}
			changed = true;
			return recoverToolPart(part);
		}),
	);
	return changed ? { ...message, parts: newParts } : message;
}

function hasMissingInput(part: UIToolPart): boolean {
	return part.state === 'output-error' && !isPlainObject(part.input);
}

async function recoverToolPart(part: UIToolPart): Promise<UIMessagePart> {
	const rawInput = part.input ?? ('rawInput' in part ? part.rawInput : undefined);
	if (typeof rawInput !== 'string') {
		return { ...part, input: isPlainObject(rawInput) ? rawInput : {} } as UIMessagePart;
	}
	const { value, state } = await parsePartialJson(rawInput);
	const isCutOff = state === 'repaired-parse' || state === 'failed-parse';
	return {
		...part,
		input: isPlainObject(value) ? value : {},
		...(isCutOff && { errorText: MALFORMED_TOOL_INPUT_ERROR_TEXT }),
	} as UIMessagePart;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function findFirstNonSystemMessageIndex(messages: ModelMessage[]): number {
	for (let i = 0; i < messages.length; i++) {
		if (messages[i].role !== 'system') {
			return i;
		}
	}
	return -1;
}

/** Where the current turn starts: the request to continue a cut-off answer is part of the turn it continues. */
export function findLastUserMessageIndex(messages: ModelMessage[]): number {
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role === 'user' && messages[i].content !== CONTINUE_AFTER_OUTPUT_LIMIT) {
			return i;
		}
	}
	return -1;
}

export function findLastCompactionPart(
	messages: UIMessage[],
): [CompactionPart, messageIdx: number] | [undefined, undefined] {
	for (let i = messages.length - 1; i >= 0; i--) {
		for (const part of messages[i].parts) {
			if (part.type === 'data-compaction' && (part.data.summary ?? '').trim() !== '') {
				return [part.data, i];
			}
		}
	}

	return [undefined, undefined];
}

/**
 * Selects as many messages from the end of the conversation that fit within the given budget.
 */
export function selectMessagesInBudget(
	messages: ModelMessage[],
	budget: number,
	tc: ITokenCounter = tokenCounter,
): ModelMessage[] {
	const selectedMessages: ModelMessage[] = [];
	let tokenCount = 0;

	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		const messageTokens = tc.estimateMessages([message]);

		if (message.role === 'tool') {
			const assistantMessage = messages[i - 1];
			if (!assistantMessage || assistantMessage.role !== 'assistant') {
				break;
			}
			const assistantMessageTokens = tc.estimateMessages([assistantMessage]);
			if (tokenCount + assistantMessageTokens + messageTokens > budget) {
				break;
			}
			selectedMessages.unshift(assistantMessage, message);
			tokenCount += assistantMessageTokens + messageTokens;
			i--; // skip the assistant message already included as part of the pair
			continue;
		}

		if (tokenCount + messageTokens > budget) {
			break;
		}
		selectedMessages.unshift(message);
		tokenCount += messageTokens;
	}

	return selectedMessages;
}
