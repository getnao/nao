import { describe, expect, it, vi } from 'vitest';

import { getChatContextUsage } from '../../src/utils/chat-context-usage';

const mocks = vi.hoisted(() => ({
	safeGetConversationCost: vi.fn(async () => ({ costUsd: 3, tier: 1 })),
}));

vi.mock('../../src/queries/chat.queries', () => ({
	getChatProjectId: vi.fn(async () => 'project-id'),
	getChatMessages: vi.fn(async () => []),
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
	safeGetConversationCost: mocks.safeGetConversationCost,
}));
vi.mock('../../src/utils/llm', () => ({ resolveContextWindow: vi.fn(async () => 200_000) }));

describe('getChatContextUsage', () => {
	it.each([undefined, true])(
		'returns the chat cost against the project threshold, showCostWithoutWarning %s',
		async (showCostWithoutWarning) => {
			const usage = await getChatContextUsage({ chatId: 'chat-id', userId: 'user-id', showCostWithoutWarning });

			expect(usage?.cost).toEqual({ costUsd: 3, tier: 1 });
			expect(mocks.safeGetConversationCost).toHaveBeenCalledWith({
				projectId: 'project-id',
				chatId: 'chat-id',
				warningUsd: 2,
				showWithoutWarning: showCostWithoutWarning,
			});
		},
	);
});
