import '../../src/env';

import type { LanguageModelV3CallOptions } from '@ai-sdk/provider';
import type { ModelMessage } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';

import { testRunAgent } from '../../src/agents/profiles/test-run';
import clarification from '../../src/agents/tools/clarification';
import { AgentManager } from '../../src/services/agent';
import { compactionService } from '../../src/services/compaction';
import type { AgentTools } from '../../src/types/chat';
import { createToolContext } from '../helpers/tool-context';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});
vi.mock('../../src/utils/logger', () => import('../helpers/logger-mock'));

describe('AgentManager.generate', () => {
	it('answers the end of a turn with the reply it is given, and goes on with the same agent and history', async () => {
		const prompts: LanguageModelV3CallOptions['prompt'][] = [];
		const agent = agentManager(
			mockModel(prompts, [
				{
					type: 'tool-call',
					toolCallId: 'call-1',
					toolName: 'clarification',
					input: JSON.stringify({ question: 'Which product?' }),
				},
				{ type: 'text', text: 'Here are the IDE users.' },
			]),
		);
		const replyTo = vi.fn().mockReturnValueOnce('Users of the IDE.').mockReturnValue(null);
		Object.assign(agent, {
			_runCompaction: {
				apply: async ({ messages }: { messages: ModelMessage[] }) =>
					compactionService.applySummary(messages, 'A summary from before the reply.'),
			},
		});

		const result = await agent.generate(
			[{ id: 'message-1', role: 'user', parts: [{ type: 'text', text: 'Active users?' }] }],
			{ replyTo },
		);

		expect(replyTo).toHaveBeenCalledTimes(2);
		expect(prompts).toHaveLength(2);
		expect(prompts[1].at(-1)).toEqual({
			role: 'user',
			content: [{ type: 'text', text: 'Users of the IDE.' }],
			providerOptions: undefined,
		});
		expect(prompts[1].map((message) => message.role)).toEqual(['user', 'assistant', 'tool', 'user']);
		expect(result.text).toBe('Here are the IDE users.');
		expect(result.steps).toHaveLength(2);
		expect(result.usage.totalTokens).toBe(4);
		expect(result.responseMessages.filter((message) => message.role === 'user')).toEqual([
			{ role: 'user', content: 'Users of the IDE.' },
		]);
	});
});

/** Builds the messages from the UI messages alone, without the system prompt read from the project folder. */
function agentManager(model: MockLanguageModelV3): AgentManager {
	const agent = new AgentManager(
		{ id: 'chat-1', projectId: 'project-1', userId: 'user-1' },
		testRunAgent,
		{ model, providerOptions: {}, contextWindow: 100_000 },
		{ provider: 'openai', modelId: 'gpt-5-mini' },
		() => {},
		new AbortController(),
		{ clarification } as unknown as AgentTools,
		createToolContext(),
		{ features: {} as never, restrictedFeatures: [] },
		{ category: 'test' },
	);
	vi.spyOn(
		agent as unknown as { _buildModelMessages: () => Promise<ModelMessage[]> },
		'_buildModelMessages',
	).mockResolvedValue([{ role: 'user', content: 'Active users?' }]);
	return agent;
}

/** A model answering each call with the next content part, and recording the prompt it got. */
function mockModel(
	prompts: LanguageModelV3CallOptions['prompt'][],
	answers: Awaited<ReturnType<MockLanguageModelV3['doGenerate']>>['content'][number][],
): MockLanguageModelV3 {
	return new MockLanguageModelV3({
		doGenerate: async ({ prompt }) => {
			prompts.push(prompt.filter((message) => message.role !== 'system'));
			const answer = answers[prompts.length - 1];
			return {
				content: [answer],
				finishReason:
					answer.type === 'tool-call'
						? { unified: 'tool-calls', raw: 'tool_use' }
						: { unified: 'stop', raw: 'stop' },
				usage: {
					inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
					outputTokens: { total: 1, text: 1, reasoning: 0 },
				},
				warnings: [],
			};
		},
	});
}
