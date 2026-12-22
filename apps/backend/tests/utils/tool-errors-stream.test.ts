import { streamText, tool } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { collectToolErrors } from '../../src/utils/tool-errors-stream';

const USAGE = {
	inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 1, text: 1, reasoning: 0 },
};

describe('collectToolErrors', () => {
	it('records the failed tool call that the UI stream reports, and not a failed model call', async () => {
		const toolError = new Error('Access denied: nao_config.yaml');
		const modelError = new Error('Provider unavailable');
		const toolErrors = new Set<unknown>();
		const reportedErrors: unknown[] = [];

		const result = streamText({
			model: modelCallingToolThenFailing(modelError),
			tools: {
				read: tool({
					inputSchema: z.object({ path: z.string() }),
					execute: async () => {
						throw toolError;
					},
				}),
			},
			stopWhen: () => false,
			experimental_transform: collectToolErrors(toolErrors),
			prompt: 'go',
		});
		const uiStream = result.toUIMessageStream({
			onError: (error) => {
				reportedErrors.push(error);
				return String(error);
			},
		});
		for await (const _chunk of uiStream) {
			continue;
		}

		expect(reportedErrors).toContain(toolError);
		expect(reportedErrors).toContain(modelError);
		expect([...toolErrors]).toEqual([toolError]);
	});

	it('records every error the UI stream reports for a tool call with invalid arguments', async () => {
		const modelError = new Error('Provider unavailable');
		const toolErrors = new Set<unknown>();
		const reportedErrors: unknown[] = [];

		const result = streamText({
			model: modelCallingToolThenFailing(modelError, '{}'),
			tools: { read: tool({ inputSchema: z.object({ path: z.string() }), execute: async () => 'never' }) },
			stopWhen: () => false,
			experimental_transform: collectToolErrors(toolErrors),
			prompt: 'go',
		});
		const uiStream = result.toUIMessageStream({
			onError: (error) => {
				reportedErrors.push(error);
				return String(error);
			},
		});
		for await (const _chunk of uiStream) {
			continue;
		}

		expect(reportedErrors.filter((error) => !toolErrors.has(error))).toEqual([modelError]);
		expect(toolErrors.size).toBeGreaterThan(0);
	});
});

function modelCallingToolThenFailing(modelError: Error, input = JSON.stringify({ path: 'nao_config.yaml' })) {
	let callCount = 0;
	return new MockLanguageModelV3({
		doStream: async () => {
			callCount += 1;
			if (callCount > 1) {
				throw modelError;
			}
			return {
				stream: new ReadableStream({
					start(controller) {
						controller.enqueue({ type: 'stream-start', warnings: [] });
						controller.enqueue({
							type: 'tool-call',
							toolCallId: 'call_1',
							toolName: 'read',
							input,
						});
						controller.enqueue({
							type: 'finish',
							finishReason: { unified: 'tool-calls', raw: 'tool_use' },
							usage: USAGE,
						});
						controller.close();
					},
				}),
			};
		},
	});
}
