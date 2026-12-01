// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StoryChatButton } from '@/components/story-chat-button';

const mocks = vi.hoisted(() => ({
	navigate: vi.fn(),
	requestAsk: vi.fn(),
	startChatWithStories: vi.fn(),
	isMobile: false,
	resolvedStory: {
		storyId: 'story-1',
		chatId: 'other-chat',
		slug: 'revenue',
		projectId: 'project-1',
	},
}));

vi.mock('@tanstack/react-query', () => ({
	useQuery: (options: { queryKey?: string }) => QUERY_RESULTS[options.queryKey ?? ''],
}));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('@/main', () => ({
	trpc: {
		project: { getCurrent: { queryOptions: () => ({ queryKey: 'project' }) } },
		story: {
			resolve: { queryOptions: () => ({ queryKey: 'resolve' }) },
			listQuickQuestions: { queryOptions: () => ({ queryKey: 'quick' }) },
			listMentioningChats: { queryOptions: () => ({ queryKey: 'mentioning' }) },
			getOrigin: { queryOptions: () => ({ queryKey: 'origin' }) },
		},
	},
}));
vi.mock('@/hooks/use-is-mobile', () => ({ useIsMobile: () => mocks.isMobile }));
vi.mock('@/hooks/use-keyboard-shortcuts', () => ({ useKeyboardShortcuts: vi.fn() }));
vi.mock('@/hooks/use-project-switch', () => ({ useProjectSwitch: () => async () => false }));
vi.mock('@/hooks/use-start-chat-with-stories', () => ({ useStartChatWithStories: () => mocks.startChatWithStories }));
vi.mock('@/stores/ask-bar', () => ({ requestAsk: mocks.requestAsk }));

const NOW = new Date().toISOString();

const ORIGIN_CHAT = { via: 'chat', chatId: 'origin-chat', title: 'Revenue analysis', updatedAt: NOW };

const QUERY_RESULTS: Record<string, unknown> = {
	resolve: { data: mocks.resolvedStory },
	project: { data: { id: 'project-1' } },
	quick: {
		data: [{ chatId: 'question-chat', title: 'Why did revenue drop?', updatedAt: NOW }],
		isPending: false,
		isError: false,
	},
	origin: { data: null as unknown },
	mentioning: {
		data: { chats: [{ chatId: 'other-chat', title: 'Churn deep dive', updatedAt: NOW }] },
		isPending: false,
		isError: false,
	},
};

describe('StoryChatButton', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(cleanup);

	it('edits the story from the ask bar by default for its owner', () => {
		render(<StoryChatButton storyId='story-1' isOwner canChat />);

		fireEvent.click(screen.getByRole('button', { name: 'Edit story' }));

		expect(mocks.requestAsk).toHaveBeenCalledWith({ chatId: null, shouldHighlight: true });
		expect(mocks.navigate).not.toHaveBeenCalled();
	});

	it('offers to edit the story to someone it is shared with as an editor', () => {
		render(<StoryChatButton storyId='story-1' isOwner={false} canEdit canChat />);

		expect(screen.getByRole('button', { name: 'Edit story' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Ask story' })).toBeNull();
	});

	it('asks about the story by default for anyone else', () => {
		render(<StoryChatButton storyId='story-1' isOwner={false} canChat />);

		fireEvent.click(screen.getByRole('button', { name: 'Ask story' }));

		expect(mocks.requestAsk).toHaveBeenCalledWith({ chatId: null, shouldHighlight: true });
	});
});

describe('StoryChatButton chats', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(cleanup);

	afterEach(() => {
		mocks.isMobile = false;
		(QUERY_RESULTS.origin as { data: unknown }).data = null;
	});

	it('leaves the original chat to the header on larger screens', async () => {
		(QUERY_RESULTS.origin as { data: unknown }).data = ORIGIN_CHAT;
		render(<StoryChatButton storyId='story-1' isOwner canChat />);

		openMenu();

		expect(await screen.findByText('Quick questions')).toBeTruthy();
		expect(screen.getByText('Mentions')).toBeTruthy();
		expect(screen.queryByText('Original chat')).toBeNull();
	});

	it('opens the original chat from the menu on mobile, where the header hides it', async () => {
		mocks.isMobile = true;
		(QUERY_RESULTS.origin as { data: unknown }).data = ORIGIN_CHAT;
		render(<StoryChatButton storyId='story-1' isOwner canChat />);

		openMenu();
		expect(await screen.findByText('Original chat')).toBeTruthy();
		fireEvent.click(screen.getByRole('menuitem', { name: /^Revenue analysis/ }));

		await vi.waitFor(() =>
			expect(mocks.navigate).toHaveBeenCalledWith({ to: '/$chatId', params: { chatId: 'origin-chat' } }),
		);
	});

	it.each([
		[{ via: 'deleted_chat' }, 'This chat was deleted'],
		[{ via: 'member_chat', ownerName: 'Alice' }, "Alice's chat"],
	])('says on mobile why the original chat cannot be opened when it is %o', async (origin, reason) => {
		mocks.isMobile = true;
		(QUERY_RESULTS.origin as { data: unknown }).data = origin;
		render(<StoryChatButton storyId='story-1' isOwner canChat />);

		openMenu();

		const item = await screen.findByRole('menuitem', { name: reason });
		expect(item.getAttribute('aria-disabled')).toBe('true');
	});

	it('opens a quick question in the ask bar and the chat holding the story with the story beside it', async () => {
		render(<StoryChatButton storyId='story-1' isOwner canChat />);

		openMenu();
		fireEvent.click(await screen.findByRole('menuitem', { name: /^Why did revenue drop/ }));
		expect(mocks.requestAsk).toHaveBeenCalledWith({ chatId: 'question-chat' });

		openMenu();
		fireEvent.click(await screen.findByRole('menuitem', { name: /^Churn deep dive/ }));
		await vi.waitFor(() =>
			expect(mocks.navigate).toHaveBeenCalledWith({
				to: '/$chatId',
				params: { chatId: 'other-chat' },
				state: { openStorySlug: 'revenue' },
			}),
		);
	});
});

function openMenu() {
	fireEvent.pointerDown(screen.getByRole('button', { name: 'More ways to talk to this story' }), {
		button: 0,
		ctrlKey: false,
	});
}
