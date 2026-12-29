// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReactNode } from 'react';

import { ChatInputSuggestions } from '@/components/chat-input-suggestions';

const mocks = vi.hoisted(() => ({
	messages: [] as unknown[],
	queueOrSendMessage: vi.fn(),
	submitFeedback: vi.fn(),
	inactivityDelays: [] as number[],
	mode: 'default' as 'default' | 'onboarding',
	isFeedbackRequired: false,
	isFeedbackPromptEnabled: true,
	openMcpConnectPopup: vi.fn(),
	mcp: { servers: [] as { name: string; oauthExpired: boolean }[], refresh: vi.fn() },
}));

vi.mock('@tanstack/react-router', () => ({
	Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock('@/contexts/mcp', () => ({ useMcpContext: () => mocks.mcp }));
vi.mock('@/lib/mcp-oauth', () => ({ openMcpConnectPopup: mocks.openMcpConnectPopup }));
vi.mock('@/components/mcp-server-icon', () => ({ McpServerIcon: () => null }));
vi.mock('@/contexts/agent.provider', () => ({
	useAgentContext: () => ({
		isReadonly: false,
		isRunning: false,
		queueOrSendMessage: mocks.queueOrSendMessage,
		mode: mocks.mode,
	}),
	useAgentMessagesSelector: (selector: (messages: unknown[]) => unknown) => selector(mocks.messages),
	useAgentMessagesGetter: () => () => mocks.messages,
}));
vi.mock('@/hooks/use-chat-id', () => ({ useChatId: () => 'chat-1' }));
vi.mock('@/hooks/use-inactivity-trigger', () => ({
	useInactivityTrigger: ({ delayMs }: { delayMs: number }) => {
		mocks.inactivityDelays.push(delayMs);
		return true;
	},
}));
vi.mock('@/hooks/use-story-ids', () => ({ useStoryIds: () => [] }));
vi.mock('@/lib/charts.utils', () => ({ countDisplayCharts: () => 2 }));
vi.mock('@/lib/ai', () => ({
	checkAssistantMessageHasContent: () => true,
	NEW_CHAT_ID: 'new',
}));
vi.mock('@/components/chat-messages/assistant-message-actions', () => ({
	FeedbackDialog: () => null,
	NegativeFeedbackDialog: () => null,
}));
vi.mock('@/hooks/use-message-feedback', () => ({
	useSubmitMessageFeedback: () => ({ isPending: false, mutate: mocks.submitFeedback }),
	useIsConversationFeedbackRequired: () => mocks.isFeedbackRequired,
}));
vi.mock('@/hooks/use-nao-mode', () => ({
	useIsConversationFeedbackPromptEnabled: () => mocks.isFeedbackPromptEnabled,
}));
vi.mock('@/main', () => ({
	trpc: {
		feedback: { submit: { mutationOptions: vi.fn() } },
		chat: { get: { queryKey: vi.fn() } },
	},
}));

const USER_REQUEST = { id: 'user-1', role: 'user', parts: [{ type: 'text', text: 'List my accounts' }] };
const SIGN_IN_REQUEST = {
	id: 'assistant-1',
	role: 'assistant',
	parts: [{ type: 'dynamic-tool', output: { mcpAuthRequired: true, server: 'salesforce' } }],
};

beforeEach(() => {
	localStorage.clear();
	mocks.inactivityDelays = [];
	mocks.mode = 'default';
	mocks.isFeedbackRequired = false;
	mocks.isFeedbackPromptEnabled = true;
	mocks.mcp.servers = [];
	mocks.queueOrSendMessage.mockReset();
	mocks.openMcpConnectPopup.mockReset();
	mocks.messages = [{ id: 'assistant-1', role: 'assistant', parts: [{ type: 'text', text: 'Result' }] }];
	const observerCallbacks = new Map<ResizeObserver, ResizeObserverCallback>();
	globalThis.ResizeObserver = class {
		constructor(callback: ResizeObserverCallback) {
			observerCallbacks.set(this, callback);
		}
		observe() {
			observerCallbacks.get(this)?.([], this);
		}
		unobserve() {}
		disconnect() {
			observerCallbacks.delete(this);
		}
		takeRecords() {
			return [];
		}
	};
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('ChatInputSuggestions', () => {
	it('shows the Story suggestion when Story creation is allowed', () => {
		render(<ChatInputSuggestions storyCreationEnabled />);

		expect(screen.getByText('Would you want to create a story?')).toBeTruthy();
		expect(screen.queryByText('How did this conversation go?')).toBeNull();
	});

	it('shows conversation feedback instead of the Story suggestion when Story creation is denied', () => {
		render(<ChatInputSuggestions storyCreationEnabled={false} />);

		expect(screen.queryByText('Would you want to create a story?')).toBeNull();
		expect(screen.getByText('How did this conversation go?')).toBeTruthy();
	});

	it.each([
		[
			'for onboarding chats',
			() => {
				mocks.mode = 'onboarding';
			},
		],
		[
			'when the project requires conversation feedback',
			() => {
				mocks.isFeedbackRequired = true;
			},
		],
		[
			'when the instance disables the feedback prompt',
			() => {
				mocks.isFeedbackPromptEnabled = false;
			},
		],
	])('does not show conversation feedback %s', (_, arrange) => {
		arrange();

		render(<ChatInputSuggestions storyCreationEnabled={false} />);

		expect(screen.queryByText('How did this conversation go?')).toBeNull();
	});

	it('keeps MCP authentication suggestions when Story creation is denied', () => {
		mocks.messages = [SIGN_IN_REQUEST];

		render(<ChatInputSuggestions storyCreationEnabled={false} />);

		expect(screen.getByText('Connect Salesforce to continue')).toBeTruthy();
		expect(screen.queryByText('Would you want to create a story?')).toBeNull();
	});

	it('asks to reconnect when the sign-in expired', () => {
		mocks.messages = [SIGN_IN_REQUEST];
		mocks.mcp.servers = [{ name: 'salesforce', oauthExpired: true }];

		render(<ChatInputSuggestions storyCreationEnabled={false} />);

		expect(screen.getByText('Your Salesforce sign-in expired')).toBeTruthy();
		expect(screen.getByText('Reconnect')).toBeTruthy();
	});

	it('keeps a mentioned connector visible while the user types', () => {
		const { container } = render(
			<ChatInputSuggestions storyCreationEnabled isHidden mentionedConnector='salesforce' />,
		);

		expect(screen.getByText('Connect Salesforce to use it in this message')).toBeTruthy();
		expect(container.firstElementChild?.hasAttribute('inert')).toBe(false);
	});

	it.each([
		{ origin: 'the agent asked for', mentionedConnector: undefined, resends: 1 },
		{ origin: 'the user mentioned', mentionedConnector: 'salesforce', resends: 0 },
	])('sends the last request again $resends time(s) for a connector $origin', async (scenario) => {
		mocks.messages = [USER_REQUEST, SIGN_IN_REQUEST];
		mocks.openMcpConnectPopup.mockResolvedValue({ connected: true });
		render(<ChatInputSuggestions storyCreationEnabled mentionedConnector={scenario.mentionedConnector} />);

		fireEvent.click(screen.getByText('Connect'));

		await waitFor(() => expect(screen.getByText('Salesforce is connected')).toBeTruthy());
		expect(mocks.queueOrSendMessage).toHaveBeenCalledTimes(scenario.resends);
	});

	it('explains why connecting failed', async () => {
		mocks.messages = [USER_REQUEST, SIGN_IN_REQUEST];
		mocks.openMcpConnectPopup.mockResolvedValue({ connected: false, error: 'Access denied' });
		render(<ChatInputSuggestions storyCreationEnabled />);

		fireEvent.click(screen.getByText('Connect'));

		await waitFor(() => expect(screen.getByText('Access denied')).toBeTruthy());
		expect(mocks.queueOrSendMessage).not.toHaveBeenCalled();
	});

	it('makes a collapsed suggestion inert', () => {
		const { container, rerender } = render(<ChatInputSuggestions storyCreationEnabled />);
		const panel = container.firstElementChild;

		expect(panel?.hasAttribute('inert')).toBe(false);

		rerender(<ChatInputSuggestions storyCreationEnabled isHidden />);

		expect(panel?.hasAttribute('inert')).toBe(true);
	});

	describe('conversation feedback dismissal', () => {
		it('hides the prompt for the chat and pushes the next prompt further out', () => {
			render(<ChatInputSuggestions storyCreationEnabled={false} />);
			expect(mocks.inactivityDelays.at(-1)).toBe(10_000);

			fireEvent.click(screen.getByLabelText('Dismiss'));

			expect(screen.queryByText('How did this conversation go?')).toBeNull();
			expect(mocks.inactivityDelays.at(-1)).toBe(15_000);
			expect(JSON.parse(localStorage.getItem('nao-feedback-prompt-dismiss-count') ?? '0')).toBe(1);
			expect(JSON.parse(localStorage.getItem('nao-feedback-prompt-dismissed-chats') ?? '[]')).toEqual(['chat-1']);
		});

		it('never shows the prompt again for a chat dismissed in a previous session', () => {
			localStorage.setItem('nao-feedback-prompt-dismissed-chats', JSON.stringify(['chat-1']));

			render(<ChatInputSuggestions storyCreationEnabled={false} />);

			expect(screen.queryByText('How did this conversation go?')).toBeNull();
		});

		it('keeps escalating the delay across sessions and caps it', () => {
			localStorage.setItem('nao-feedback-prompt-dismiss-count', JSON.stringify(2));
			const { unmount } = render(<ChatInputSuggestions storyCreationEnabled={false} />);
			expect(mocks.inactivityDelays.at(-1)).toBe(25_000);
			unmount();

			localStorage.setItem('nao-feedback-prompt-dismiss-count', JSON.stringify(50));
			render(<ChatInputSuggestions storyCreationEnabled={false} />);
			expect(mocks.inactivityDelays.at(-1)).toBe(60_000);
		});
	});
});
