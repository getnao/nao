import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { UIMessage } from '../../src/types/chat';
import { getChatContextUsage } from '../../src/utils/chat-context-usage';

const mocks = vi.hoisted(() => ({
	messages: [] as UIMessage[],
	getConversationCost: vi.fn(async () => ({ costUsd: 3, tier: 1 })),
}));

vi.mock('../../src/queries/chat.queries', () => ({
	getChatProjectId: vi.fn(async () => 'project-id'),
	getChatMessages: vi.fn(async () => mocks.messages),
}));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectById: vi.fn(async () => ({ id: 'project-id', path: null })),
	getAgentSettings: vi.fn(async () => ({ conversationCost: { warningUsd: 2 } })),
}));
vi.mock('../../src/services/user-group-availability.service', () => ({
	resolveAvailableUserGroupAccess: vi.fn(async () => ({ semanticLayerModeOverride: null })),
}));
vi.mock('../../src/agents/tools', () => ({ getTools: vi.fn(() => ({})) }));
vi.mock('../../src/services/memory', () => ({ memoryService: { safeGetUserMemories: vi.fn(async () => []) } }));
vi.mock('../../src/services/chat-artifacts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/chat-artifacts')>()),
	safeGetChatArtifacts: vi.fn(async () => null),
}));
vi.mock('../../src/utils/conversation-cost', () => ({
	getConversationCost: mocks.getConversationCost,
}));
vi.mock('../../src/utils/llm', () => ({ resolveContextWindow: vi.fn(async () => 200_000) }));

const LONG_TEXT = 'revenue by region and month '.repeat(400);

describe('getChatContextUsage', () => {
	beforeEach(() => {
		mocks.messages = [];
	});

	it('measures the empty conversation apart from its messages and returns the chat cost', async () => {
		const empty = await getChatContextUsage({ chatId: 'chat-id', userId: 'user-id' });
		mocks.messages = [userMessage('user-1', LONG_TEXT), assistantMessage('assistant-1', LONG_TEXT)];

		const filled = await getChatContextUsage({ chatId: 'chat-id', userId: 'user-id' });

		expect(empty?.tokensUsed).toBe(empty?.baseTokens);
		expect(filled?.baseTokens).toBe(empty?.baseTokens);
		expect(filled?.tokensUsed).toBeGreaterThan(filled?.baseTokens ?? 0);
		expect(filled?.cost).toEqual({ costUsd: 3, tier: 1 });
		expect(mocks.getConversationCost).toHaveBeenCalledWith({
			projectId: 'project-id',
			chatId: 'chat-id',
			warningUsd: 2,
			showWithoutWarning: undefined,
		});
	});

	it('counts only what follows the last compaction', async () => {
		const history = [
			userMessage('user-1', LONG_TEXT),
			assistantMessage('assistant-1', LONG_TEXT),
			userMessage('user-2', 'And for last week?'),
		];
		mocks.messages = [...history, assistantMessage('assistant-2', 'Here it is.')];
		const beforeCompaction = await getChatContextUsage({ chatId: 'chat-id', userId: 'user-id' });
		mocks.messages = [...history, compactedAssistantMessage('assistant-2', 'Here it is.')];

		const afterCompaction = await getChatContextUsage({ chatId: 'chat-id', userId: 'user-id' });

		expect(afterCompaction?.tokensUsed).toBeLessThan((beforeCompaction?.tokensUsed ?? 0) / 2);
		expect(afterCompaction?.baseTokens).toBe(beforeCompaction?.baseTokens);
	});
});

function userMessage(id: string, text: string): UIMessage {
	return { id, role: 'user', parts: [{ type: 'text', text }] };
}

function assistantMessage(id: string, text: string): UIMessage {
	return { id, role: 'assistant', parts: [{ type: 'text', text }] };
}

function compactedAssistantMessage(id: string, text: string): UIMessage {
	return {
		id,
		role: 'assistant',
		parts: [
			{ type: 'data-compaction', data: { summary: 'The user looked at revenue by region.' } },
			{ type: 'text', text },
		],
	};
}
