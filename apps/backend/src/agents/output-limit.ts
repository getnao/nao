import {
	type InferUIMessageChunk,
	type ModelMessage,
	parsePartialJson,
	type StepResult,
	type StreamTextTransform,
	type TextStreamPart,
} from 'ai';

import type { AgentTools, UIMessage } from '../types/chat';
import { MALFORMED_TOOL_INPUT_ERROR_TEXT } from '../utils/ai';

type Chunk = InferUIMessageChunk<UIMessage>;

/** Times a turn may go on after a cut-off answer, before the user is told about it and asked to continue. */
export const MAX_OUTPUT_LIMIT_CONTINUATIONS = 2;

export const CONTINUE_AFTER_OUTPUT_LIMIT =
	'Your last response was cut off because it reached the output token limit. ' +
	'Continue from the exact character where it stopped, even in the middle of a word, a table or a code block, ' +
	'without apologizing, recapping or repeating anything. ' +
	'If nothing was written yet, think less and answer now.';

export const TOOL_NOT_RUN_ERROR_TEXT =
	'This tool call did not run, because the response that made it reached the output token limit. ' +
	'The input shown may be incomplete. If the call is still needed, make it again with complete arguments, ' +
	'splitting the work into smaller calls, in separate responses, if it was too long.';

/** Whether the run stopped at the output limit. The agent loop goes on by itself when every tool call has a result. */
export function isCutOff(lastStep: StepResult<AgentTools> | undefined): boolean {
	return (
		lastStep?.finishReason === 'length' &&
		(lastStep.toolCalls.length === 0 ||
			lastStep.content.some((part) => part.type === 'tool-error' && part.error instanceof ToolNotRunError))
	);
}

/** Tool results already say what to do next, so only a cut-off answer needs the request to go on. */
export function continueAfterOutputLimit(messages: ModelMessage[], cutOffResponse: ModelMessage[]): ModelMessage[] {
	const history = [...messages, ...cutOffResponse];
	return cutOffResponse.at(-1)?.role === 'tool'
		? history
		: [...history, { role: 'user', content: CONTINUE_AFTER_OUTPUT_LIMIT }];
}

/**
 * Tells the model why the tool calls of a step that reached the output limit did not run. Without it, the call whose
 * arguments were cut off gets a JSON parsing error, or disappears when the provider never ends it (Anthropic), and the
 * complete calls are left without any result.
 */
export function explainCutOffToolCalls(): StreamTextTransform<AgentTools> {
	return () => {
		const unfinishedInputs = new Map<string, UnfinishedInput>();
		const unansweredCalls = new Map<string, ToolCall>();
		return new TransformStream<Part, Part>({
			async transform(part, controller) {
				if (part.type === 'tool-input-start' && !part.providerExecuted) {
					unfinishedInputs.set(part.id, { toolName: part.toolName, text: '' });
				} else if (part.type === 'tool-input-delta' && unfinishedInputs.has(part.id)) {
					unfinishedInputs.get(part.id)!.text += part.delta;
				} else if (part.type === 'tool-call' && !part.providerExecuted) {
					unfinishedInputs.delete(part.toolCallId);
					unansweredCalls.set(part.toolCallId, part);
				} else if (part.type === 'tool-result' || part.type === 'tool-error') {
					unansweredCalls.delete(part.toolCallId);
				} else if (part.type === 'finish-step') {
					if (part.finishReason === 'length') {
						const unfinishedCalls = await Promise.all([...unfinishedInputs].map(toToolCall));
						unfinishedCalls.forEach((toolCall) => {
							controller.enqueue(toolCall);
						});
						[...unansweredCalls.values(), ...unfinishedCalls].forEach((toolCall) => {
							controller.enqueue(toNotRunError(toolCall));
						});
					}
					unfinishedInputs.clear();
					unansweredCalls.clear();
				}
				controller.enqueue(await explainCutOffInput(part));
			},
		});
	};
}

type Part = TextStreamPart<AgentTools>;

type ToolCall = Extract<Part, { type: 'tool-call' }>;

type UnfinishedInput = { toolName: string; text: string };

class ToolNotRunError extends Error {
	constructor() {
		super(TOOL_NOT_RUN_ERROR_TEXT);
	}
}

async function toToolCall([toolCallId, { toolName, text }]: [string, UnfinishedInput]): Promise<ToolCall> {
	const { value } = await parsePartialJson(text);
	return { type: 'tool-call', toolCallId, toolName, input: value ?? {} } as ToolCall;
}

function toNotRunError({ toolCallId, toolName, input }: ToolCall): Part {
	return { type: 'tool-error', toolCallId, toolName, input, error: new ToolNotRunError() } as Part;
}

async function explainCutOffInput(part: Part): Promise<Part> {
	const isFailedCall = part.type === 'tool-error' || (part.type === 'tool-call' && part.invalid);
	if (!isFailedCall || typeof part.input !== 'string') {
		return part;
	}
	const { value, state } = await parsePartialJson(part.input);
	return state === 'repaired-parse'
		? ({ ...part, input: value, error: new Error(MALFORMED_TOOL_INPUT_ERROR_TEXT) } as Part)
		: part;
}

const ENDING_CHUNK_TYPES = new Set<Chunk['type']>(['text-end', 'finish-step', 'finish']);

/** Writes a run of the agent except for the chunks that end it, returned so that a cut-off text can stay open. */
export async function writeUntilEnding(
	stream: AsyncIterable<Chunk>,
	write: (chunk: Chunk) => void,
	cutOffTextId?: string,
): Promise<Chunk[]> {
	const resume = cutOffTextId === undefined ? undefined : resumeText(cutOffTextId);
	let ending: Chunk[] = [];
	for await (const streamedChunk of stream) {
		for (const chunk of resume?.(streamedChunk) ?? [streamedChunk]) {
			if (ENDING_CHUNK_TYPES.has(chunk.type)) {
				ending.push(chunk);
				continue;
			}
			ending.forEach(write);
			ending = [];
			write(chunk);
		}
	}
	return ending;
}

/**
 * Appends the first text of a run to the text the previous run left open, as models resume in the middle of a word.
 * The reasoning before it is dropped, so it does not land under the answer. A run that starts with anything else
 * closes the open text.
 */
function resumeText(cutOffTextId: string): (chunk: Chunk) => Chunk[] {
	let hasResumed = false;
	let resumedId: string | undefined;
	const reasoning: Chunk[] = [];
	return (chunk) => {
		if (!hasResumed) {
			if (chunk.type === 'start-step') {
				return [];
			}
			if (chunk.type.startsWith('reasoning-')) {
				reasoning.push(chunk);
				return [];
			}
			hasResumed = true;
			if (chunk.type === 'text-start') {
				resumedId = chunk.id;
				return [];
			}
			return [{ type: 'text-end', id: cutOffTextId }, ...reasoning, chunk];
		}
		if ((chunk.type === 'text-delta' || chunk.type === 'text-end') && chunk.id === resumedId) {
			resumedId = chunk.type === 'text-end' ? undefined : resumedId;
			return [{ ...chunk, id: cutOffTextId }];
		}
		return [chunk];
	};
}
