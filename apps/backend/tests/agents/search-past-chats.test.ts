import '../../src/env';

import type { searchPastChats } from '@nao/shared/tools';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import searchPastChatsTool from '../../src/agents/tools/search-past-chats';
import { type PastChatSummary, searchPastChats as searchPastChatsQuery } from '../../src/queries/chat.queries';
import { hasEffectiveWarehouseRestrictions } from '../../src/services/user-group-context-access.service';
import { createToolContext, executeTool } from '../helpers/tool-context';

vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/queries/chat.queries', () => ({ searchPastChats: vi.fn(async () => []) }));
vi.mock('../../src/services/user-group-context-access.service', () => ({
	hasEffectiveWarehouseRestrictions: vi.fn(async () => false),
}));

const context = createToolContext({ userId: 'me', projectId: 'project-1', chatId: 'current-chat' });

beforeEach(() => {
	vi.mocked(searchPastChatsQuery).mockClear();
});

describe('search_past_chats', () => {
	it.each([
		{
			input: { query: ' Revenue  revenue REGION ' },
			restricted: false,
			filters: { keywords: ['revenue', 'region'], matchOthersAnswers: true, limit: 10 },
		},
		{
			input: { query: '"Revenue, region" revenue/total_paid?' },
			restricted: false,
			filters: { keywords: ['revenue', 'region', 'total_paid'] },
		},
		{
			input: { query: 'revenue', limit: 3 },
			restricted: true,
			filters: { keywords: ['revenue'], matchOthersAnswers: false, limit: 3 },
		},
		{
			input: { author: ' alice ' },
			restricted: true,
			filters: { keywords: [], author: 'alice', matchOthersAnswers: true },
		},
		{
			input: { updated_after: '2026-11-01', updated_before: '2026-11-30' },
			restricted: false,
			filters: {
				updatedAfter: new Date('2026-11-01T00:00:00.000Z'),
				updatedBefore: new Date('2026-11-30T23:59:59.999Z'),
			},
		},
	])('searches the chats of the user with $filters', async ({ input, restricted, filters }) => {
		vi.mocked(hasEffectiveWarehouseRestrictions).mockResolvedValue(restricted);

		await executeTool(searchPastChatsTool, input, context);

		expect(searchPastChatsQuery).toHaveBeenCalledWith(
			{ userId: 'me', projectId: 'project-1' },
			expect.objectContaining({ excludeChatId: 'current-chat', ...filters }),
		);
	});

	it('rejects a date that does not exist', async () => {
		await expect(executeTool(searchPastChatsTool, { updated_after: '2026-02-30' }, context)).rejects.toThrow(
			'"2026-02-30" is not a valid date.',
		);
		expect(searchPastChatsQuery).not.toHaveBeenCalled();
	});

	it('links each chat the way the user can open it and shortens long first questions', async () => {
		vi.mocked(searchPastChatsQuery).mockResolvedValueOnce([
			pastChat({ id: 'own-chat', authorId: 'me', shareId: 'share-of-mine', firstQuestion: 'q'.repeat(500) }),
			pastChat({ id: 'alice-chat', authorId: 'alice', shareId: 'alice-share', firstQuestion: null }),
		]);

		const output = await executeTool(searchPastChatsTool, {}, context);

		expect(output.chats.map(toLink)).toEqual([
			{ chat_id: 'own-chat', is_own: true, share_id: null, path: '/own-chat' },
			{ chat_id: 'alice-chat', is_own: false, share_id: 'alice-share', path: '/shared-chat/alice-share' },
		]);
		expect(output.chats[0].first_question).toMatch(/^q+ … q+$/);
		expect(output.chats[0].first_question!.length).toBeLessThanOrEqual(300);
		expect(output.chats[1].first_question).toBeNull();
	});
});

function pastChat(overrides: Pick<PastChatSummary, 'id' | 'authorId' | 'shareId' | 'firstQuestion'>): PastChatSummary {
	return { title: 'Revenue', authorName: 'Someone', updatedAt: new Date('2026-11-20'), ...overrides };
}

function toLink({ chat_id, is_own, share_id, url }: searchPastChats.Chat) {
	return { chat_id, is_own, share_id, path: new URL(url).pathname };
}
