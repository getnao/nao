import type { InferUIMessageChunk, ModelMessage } from 'ai';

import type { UIMessage } from '../types/chat';

type Chunk = InferUIMessageChunk<UIMessage>;

/** Times a turn may go on after a cut-off answer, before the user is told about it and asked to continue. */
export const MAX_OUTPUT_LIMIT_CONTINUATIONS = 2;

export const CONTINUE_AFTER_OUTPUT_LIMIT =
	'Your last response was cut off because it reached the output token limit. ' +
	'Continue from the exact character where it stopped, even in the middle of a word, a table or a code block, ' +
	'without apologizing, recapping or repeating anything. ' +
	'If nothing was written yet, think less and answer now.';

export function continueAfterOutputLimit(messages: ModelMessage[], cutOffResponse: ModelMessage[]): ModelMessage[] {
	return [...messages, ...cutOffResponse, { role: 'user', content: CONTINUE_AFTER_OUTPUT_LIMIT }];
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
