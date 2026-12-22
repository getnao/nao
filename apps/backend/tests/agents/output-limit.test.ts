import type { InferUIMessageChunk, TextStreamPart } from 'ai';
import { describe, expect, it } from 'vitest';

import { explainCutOffToolCalls, TOOL_NOT_RUN_ERROR_TEXT, writeUntilEnding } from '../../src/agents/output-limit';
import type { AgentTools, UIMessage } from '../../src/types/chat';
import { MALFORMED_TOOL_INPUT_ERROR_TEXT } from '../../src/utils/ai';

type Chunk = InferUIMessageChunk<UIMessage>;

const START_STEP: Chunk = { type: 'start-step' };
const ENDING: Chunk[] = [{ type: 'finish-step' }, { type: 'finish', finishReason: 'length' }];
const THOUGHT: Chunk[] = [
	{ type: 'reasoning-start', id: '0' },
	{ type: 'reasoning-end', id: '0' },
];
const TOOL_CALL: Chunk = { type: 'tool-input-start', toolCallId: 'call-1', toolName: 'execute_sql' };

describe('writeUntilEnding', () => {
	it('keeps back the chunks that end the run, and only those', async () => {
		const run = [START_STEP, ...text('1', 'First'), ...text('2', 'Second'), ...ENDING];

		expect(await writeRun(run)).toEqual({
			written: [START_STEP, ...text('1', 'First'), ...text('2', 'Second').slice(0, 2)],
			ending: [{ type: 'text-end', id: '2' }, ...ENDING],
		});
	});

	it('appends the first text to the cut-off one, without the reasoning before it', async () => {
		const run = [START_STEP, ...THOUGHT, ...text('1', 'dium-sized'), TOOL_CALL, ...text('1', 'Next'), ...ENDING];

		expect((await writeRun(run, 'cut-off')).written).toEqual([
			{ type: 'text-delta', id: 'cut-off', delta: 'dium-sized' },
			{ type: 'text-end', id: 'cut-off' },
			TOOL_CALL,
			...text('1', 'Next').slice(0, 2),
		]);
	});

	it.each([
		{ name: 'starts with a tool call', next: [TOOL_CALL] },
		{ name: 'only contains reasoning', next: ENDING },
	])('closes the cut-off text when the run $name', async ({ next }) => {
		const { written, ending } = await writeRun([START_STEP, ...THOUGHT, ...next], 'cut-off');

		expect([...written, ...ending]).toEqual([{ type: 'text-end', id: 'cut-off' }, ...THOUGHT, ...next]);
	});
});

describe('explainCutOffToolCalls', () => {
	const PARSING_ERROR = 'JSON parsing failed';

	it.each([
		{
			name: 'explains arguments that were cut off',
			input: '{"sql_query":"SELECT 1',
			expected: { input: { sql_query: 'SELECT 1' }, error: new Error(MALFORMED_TOOL_INPUT_ERROR_TEXT) },
		},
		{
			name: 'gives an object as the input when the arguments were not one',
			input: '["SELECT 1',
			expected: { input: {}, error: new Error(MALFORMED_TOOL_INPUT_ERROR_TEXT) },
		},
		{
			name: 'keeps the parsing error of arguments that are complete but broken',
			input: '{"sql_query": SELECT 1}',
			expected: { input: '{"sql_query": SELECT 1}', error: PARSING_ERROR },
		},
	])('$name', async ({ input, expected }) => {
		const [part] = await explain([{ type: 'tool-error', toolCallId: '1', input, error: PARSING_ERROR }]);

		expect(part).toMatchObject(expected);
	});

	it('answers a call the provider never ended with the input it started', async () => {
		const parts = await explain([
			{ type: 'tool-input-start', id: '1', toolName: 'execute_sql' },
			{ type: 'tool-input-delta', id: '1', delta: '{"sql_query":' },
			{ type: 'tool-input-delta', id: '1', delta: '"SELECT 1' },
			{ type: 'finish-step', finishReason: 'length' },
		]);

		const toolCall = { toolCallId: '1', toolName: 'execute_sql', input: { sql_query: 'SELECT 1' } };
		expect(parts.slice(-3)).toEqual([
			{ type: 'tool-call', ...toolCall },
			{ type: 'tool-error', ...toolCall, error: new Error(TOOL_NOT_RUN_ERROR_TEXT) },
			{ type: 'finish-step', finishReason: 'length' },
		]);
	});

	it.each([
		{ finishReason: 'length', errors: [{ toolCallId: '2', error: new Error(TOOL_NOT_RUN_ERROR_TEXT) }] },
		{ finishReason: 'tool-calls', errors: [] },
	])(
		'answers the calls left without a result when a step ends with $finishReason',
		async ({ finishReason, errors }) => {
			const parts = await explain([
				{ type: 'tool-call', toolCallId: '1', input: {} },
				{ type: 'tool-call', toolCallId: '2', input: {} },
				{ type: 'tool-result', toolCallId: '1', output: {} },
				{ type: 'finish-step', finishReason },
			]);

			expect(parts.filter((part) => part.type === 'tool-error')).toEqual(
				errors.map((error) => expect.objectContaining(error)),
			);
		},
	);
});

type Part = TextStreamPart<AgentTools>;

async function explain(parts: object[]): Promise<Part[]> {
	const transform = explainCutOffToolCalls()({ tools: {} as AgentTools, stopStream: () => {} });
	return Array.fromAsync(ReadableStream.from(parts as Part[]).pipeThrough(transform));
}

function text(id: string, delta: string): Chunk[] {
	return [
		{ type: 'text-start', id },
		{ type: 'text-delta', id, delta },
		{ type: 'text-end', id },
	];
}

async function writeRun(chunks: Chunk[], cutOffTextId?: string) {
	const written: Chunk[] = [];
	const ending = await writeUntilEnding(ReadableStream.from(chunks), (chunk) => written.push(chunk), cutOffTextId);
	return { written, ending };
}
