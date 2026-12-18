// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationCostTier } from '@nao/shared/types';

import {
	ConversationCostPanelWarning,
	ConversationCostWarning,
} from '@/components/chat-input-conversation-cost-warning';
import { TooltipProvider } from '@/components/ui/tooltip';

const mocks = vi.hoisted(() => ({
	navigate: vi.fn(),
	usage: {
		chatId: 'chat-1' as string | undefined,
		contextUsage: undefined as
			| {
					tokensUsed: number;
					contextWindow: number;
					cost: { costUsd: number | null; tier: number };
			  }
			| undefined,
	},
}));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('@/hooks/use-chat-context-usage', () => ({ useChatContextUsage: () => mocks.usage }));

const WARNING_TEXT = /This conversation has already cost/;

beforeEach(() => {
	localStorage.clear();
	mocks.navigate.mockReset();
	setUsage({ tier: 1 });
});

afterEach(() => {
	cleanup();
	localStorage.clear();
});

describe('ConversationCostWarning', () => {
	it('leads with what the conversation has cost so far', () => {
		setUsage({ tier: 1, costUsd: 3.2 });

		render(<ConversationCostWarning />);

		expect(screen.getByRole('status').textContent).toContain(
			'This conversation has already cost $3.20. Each new message re-sends the whole conversation',
		);
	});

	it.each([
		['below the threshold', 0 as const, 12],
		['when the cost is unknown', 1 as const, null],
	])('stays hidden %s', (_label, tier, costUsd) => {
		setUsage({ tier, costUsd });

		render(<ConversationCostWarning />);

		expect(screen.queryByText(WARNING_TEXT)).toBeNull();
	});

	it('hides a dismissed tier until the conversation reaches the next one', () => {
		const { rerender } = render(<ConversationCostWarning />);

		fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
		expect(screen.queryByText(WARNING_TEXT)).toBeNull();

		setUsage({ tier: 2 });
		rerender(<ConversationCostWarning />);
		expect(screen.getByText(WARNING_TEXT)).toBeTruthy();
	});

	it('keeps a dismissed tier hidden for that chat only', () => {
		const { unmount } = render(<ConversationCostWarning />);
		fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
		unmount();

		render(<ConversationCostWarning />);
		expect(screen.queryByText(WARNING_TEXT)).toBeNull();
		cleanup();

		mocks.usage.chatId = 'chat-2';
		render(<ConversationCostWarning />);
		expect(screen.getByText(WARNING_TEXT)).toBeTruthy();
	});

	it.each([
		['the given callback', true],
		['a new chat', false],
	])('starts over with %s', (_label, hasCallback) => {
		const onNewConversation = vi.fn();
		render(<ConversationCostWarning onNewConversation={hasCallback ? onNewConversation : undefined} />);

		fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));

		expect(onNewConversation).toHaveBeenCalledTimes(hasCallback ? 1 : 0);
		expect(mocks.navigate).toHaveBeenCalledTimes(hasCallback ? 0 : 1);
	});

	it('renders the compact overview row with cost tooltip label and new chat button', () => {
		setUsage({ tier: 1, costUsd: 6.4 });
		render(
			<TooltipProvider>
				<ConversationCostPanelWarning />
			</TooltipProvider>,
		);

		expect(screen.getByText('$6.40').getAttribute('aria-label')).toContain('Each message re-sends the whole chat.');
		expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
		expect(mocks.navigate).toHaveBeenCalledWith({ to: '/' });
	});
});

function setUsage({ tier, costUsd = 12 }: { tier: ConversationCostTier; costUsd?: number | null }) {
	mocks.usage = {
		chatId: 'chat-1',
		contextUsage: { tokensUsed: 80_000, contextWindow: 200_000, cost: { costUsd, tier } },
	};
}
