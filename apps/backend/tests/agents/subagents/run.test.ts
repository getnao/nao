import type { task } from '@nao/shared/tools';
import { tool } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { runSubagent } from '../../../src/agents/subagents/run';
import type { SubagentDefinition } from '../../../src/agents/subagents/types';
import { createToolContext } from '../../helpers/tool-context';

vi.mock('../../../src/utils/schedule-task', () => ({ scheduleSaveLlmInferenceRecord: vi.fn() }));

const MAX_STEPS = 3;

describe('runSubagent', () => {
	it('disables tools on the last step so a model that keeps searching still writes its report', async () => {
		const model = searchingUntilToolsAreDisabledModel();

		const output = await lastOutput(
			runSubagent(definition(), {
				prompt: 'Find the error columns.',
				context: createToolContext(),
				model: {
					selection: { provider: 'openai', modelId: 'mock' },
					config: { model, providerOptions: {}, contextWindow: 100_000 },
				},
			}),
		);

		expect(model.doStreamCalls.map((call) => call.toolChoice?.type)).toEqual(['auto', 'auto', 'none']);
		expect(output.steps).toHaveLength(MAX_STEPS - 1);
		expect(output.report).toBe('Report: fct_messages.is_tool_error');
	});

	it('adds Anthropic prompt cache breakpoints on every step of a multi-step subagent loop', async () => {
		const model = searchingUntilToolsAreDisabledModel();

		await lastOutput(
			runSubagent(definition(), {
				prompt: 'Find the error columns.',
				context: createToolContext(),
				model: {
					selection: { provider: 'anthropic', modelId: 'claude-sonnet-4-6' },
					config: { model, providerOptions: {}, contextWindow: 200_000 },
				},
			}),
		);

		expect(model.doStreamCalls).toHaveLength(MAX_STEPS);
		for (const call of model.doStreamCalls) {
			const lastMessage = call.prompt.at(-1);
			const hasBreakpoint =
				Boolean(lastMessage?.providerOptions?.anthropic?.cacheControl) ||
				(Array.isArray(lastMessage?.content) &&
					lastMessage.content.some((part) => Boolean(part.providerOptions?.anthropic?.cacheControl)));
			expect(hasBreakpoint).toBe(true);
		}
	});
});

function definition(): SubagentDefinition {
	return {
		type: 'explore',
		description: 'Explores the context.',
		maxSteps: MAX_STEPS,
		tools: {
			grep: tool({ inputSchema: z.object({ pattern: z.string() }), execute: async () => 'no match' }),
		},
		systemPrompt: () => 'Explore the context.',
	};
}

async function lastOutput(outputs: AsyncGenerator<task.Output>): Promise<task.Output> {
	let last: task.Output | undefined;
	for await (const output of outputs) {
		last = output;
	}
	return last!;
}

/** A model that calls a tool on every step it is allowed to, like one that never stops exploring on its own. */
function searchingUntilToolsAreDisabledModel() {
	let callIndex = 0;
	return new MockLanguageModelV3({
		doStream: async ({ toolChoice }) => {
			callIndex += 1;
			const content =
				toolChoice?.type === 'none'
					? [
							{ type: 'text-start', id: 'report' },
							{ type: 'text-delta', id: 'report', delta: 'Report: fct_messages.is_tool_error' },
							{ type: 'text-end', id: 'report' },
						]
					: [
							{
								type: 'tool-call',
								toolCallId: `call_${callIndex}`,
								toolName: 'grep',
								input: JSON.stringify({ pattern: `error_${callIndex}` }),
							},
						];
			return {
				stream: new ReadableStream({
					start(controller) {
						controller.enqueue({ type: 'stream-start', warnings: [] });
						content.forEach((part) => controller.enqueue(part));
						controller.enqueue({
							type: 'finish',
							finishReason: {
								unified: toolChoice?.type === 'none' ? 'stop' : 'tool-calls',
								raw: undefined,
							},
							usage: {
								inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
								outputTokens: { total: 1, text: 1, reasoning: 0 },
							},
						});
						controller.close();
					},
				}),
			};
		},
	});
}
