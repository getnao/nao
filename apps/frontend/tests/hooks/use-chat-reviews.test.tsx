// @vitest-environment jsdom

import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useRefreshReviewsOnNotification } from '@/hooks/use-chat-reviews';

const mocks = vi.hoisted(() => ({ invalidateQueries: vi.fn(async (_filter: { queryKey: string[] }) => undefined) }));

vi.mock('@tanstack/react-query', () => ({
	useMutation: vi.fn(),
	useQuery: vi.fn(),
	useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
}));

vi.mock('@/main', () => ({
	trpc: {
		chatReview: { pathKey: () => ['chat-reviews'] },
		chat: { listGrouped: { pathKey: () => ['chat-list'] } },
		project: { getProjectChats: { pathKey: () => ['project-chats'] } },
	},
}));

describe('useRefreshReviewsOnNotification', () => {
	afterEach(() => {
		cleanup();
		mocks.invalidateQueries.mockClear();
	});

	it.each([
		{ case: 'a new notification arrives', counts: [2, 3], refreshes: true },
		{ case: 'the count first loads', counts: [undefined, 4], refreshes: false },
		{ case: 'a notification is read', counts: [3, 2], refreshes: false },
		{ case: 'the count does not change', counts: [3, 3], refreshes: false },
	])('refreshes the reviews and chat lists only when $case: $refreshes', ({ counts, refreshes }) => {
		const { rerender } = renderHook(({ count }) => useRefreshReviewsOnNotification(count), {
			initialProps: { count: counts[0] },
		});

		rerender({ count: counts[1] });

		expect(mocks.invalidateQueries.mock.calls.map(([filter]) => filter)).toEqual(
			refreshes
				? [{ queryKey: ['chat-reviews'] }, { queryKey: ['chat-list'] }, { queryKey: ['project-chats'] }]
				: [],
		);
	});
});
