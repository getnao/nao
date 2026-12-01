import '../../src/env';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import searchPastChatsTool from '../../src/agents/tools/search-past-chats';
import { type PastChatSummary, searchPastChats as searchPastChatsQuery } from '../../src/queries/chat.queries';
import { createToolContext, executeTool } from '../helpers/tool-context';

vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/queries/chat.queries', () => ({ searchPastChats: vi.fn(async () => []) }));

const context = createToolContext({ userId: 'me', projectId: 'project-1', chatId: 'current-chat' });

beforeEach(() => {
	vi.mocked(searchPastChatsQuery).mockClear();
});

describe('search_past_chats', () => {
	it.each([
		{ input: { query: ' Revenue  revenue REGION ' }, filters: { keywords: ['revenue', 'region'] } },
		{
			input: { query: '"Revenue, region" revenue/total_paid?' },
			filters: { keywords: ['revenue', 'region', 'total_paid'] },
		},
		{ input: { author: ' alice ' }, filters: { keywords: [], author: 'alice' } },
	])('searches the chats of the user with $filters', async ({ input, filters }) => {
		await executeTool(searchPastChatsTool, input, context);

		expect(searchPastChatsQuery).toHaveBeenCalledWith(
			{ userId: 'me', projectId: 'project-1' },
			expect.objectContaining({ excludeChatId: 'current-chat', ...filters }),
		);
	});

	it('links each chat the way the user can open it', async () => {
		vi.mocked(searchPastChatsQuery).mockResolvedValueOnce([
			pastChat({ id: 'own-chat', authorId: 'me', shareId: 'share-of-mine' }),
			pastChat({ id: 'alice-chat', authorId: 'alice', shareId: 'alice-share' }),
		]);

		const output = await executeTool(searchPastChatsTool, {}, context);

		expect(
			output.chats.map(({ chat_id, author, url }) => ({ chat_id, author, path: new URL(url).pathname })),
		).toEqual([
			{ chat_id: 'own-chat', author: 'the user', path: '/own-chat' },
			{ chat_id: 'alice-chat', author: 'Alice', path: '/shared-chat/alice-share' },
		]);
	});
});

function pastChat(overrides: Pick<PastChatSummary, 'id' | 'authorId' | 'shareId'>): PastChatSummary {
	return { title: 'Revenue', authorName: 'Alice', updatedAt: new Date('2026-11-20'), ...overrides };
}
