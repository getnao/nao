import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getConversationCost, resolveConversationCostTier } from '../../src/utils/conversation-cost';

const mocks = vi.hoisted(() => ({
	getChatCost: vi.fn(),
}));

vi.mock('../../src/queries/usage.queries', () => ({ getChatCost: mocks.getChatCost }));

describe('resolveConversationCostTier', () => {
	it.each([
		[0.5, 1, 0],
		[1, 1, 1],
		[1.99, 1, 1],
		[2, 1, 2],
		[4, 1, 3],
		[40, 1, 3],
		[40, null, 0],
		[null, 1, 0],
	])('puts a cost of %s against a %s threshold in tier %s', (costUsd, warningUsd, tier) => {
		expect(resolveConversationCostTier(costUsd, warningUsd)).toBe(tier);
	});
});

describe('getConversationCost', () => {
	beforeEach(() => {
		mocks.getChatCost.mockReset().mockResolvedValue(5);
	});

	it.each([
		[2, false, { costUsd: 5, tier: 2 }],
		[2, true, { costUsd: 5, tier: 2 }],
		[null, true, { costUsd: 5, tier: 0 }],
		[undefined, true, { costUsd: 5, tier: 0 }],
	])(
		'with a %s threshold and showWithoutWarning %s, returns %j',
		async (warningUsd, showWithoutWarning, expected) => {
			await expect(
				getConversationCost({ projectId: 'project-id', chatId: 'chat-id', warningUsd, showWithoutWarning }),
			).resolves.toEqual(expected);
			expect(mocks.getChatCost).toHaveBeenCalledWith('project-id', 'chat-id');
		},
	);

	it.each([null, undefined])('hides the cost from users when the threshold is %s', async (warningUsd) => {
		await expect(getConversationCost({ projectId: 'project-id', chatId: 'chat-id', warningUsd })).resolves.toEqual({
			costUsd: null,
			tier: 0,
		});
		expect(mocks.getChatCost).not.toHaveBeenCalled();
	});
});
