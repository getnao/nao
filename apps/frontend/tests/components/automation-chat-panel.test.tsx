// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestQueryClient } from '../helpers/query-client';
import type { AutomationDraft } from '@nao/shared/automation-draft';
import type { ReactNode } from 'react';

import type { AutomationFormHandle } from '@/components/automations-form';
import type { SubmittedMessage } from '@/hooks/use-agent';
import { AutomationChatPanel } from '@/components/automation-chat-panel';
import { TooltipProvider } from '@/components/ui/tooltip';
import { chatInputRestoreStore } from '@/stores/chat-input-restore';

const FIRST_MESSAGE = 'Run it on weekdays at 8am instead, from @[orders]';
const ORDERS_MENTION = { id: 'orders', label: 'orders', trigger: '@' };
const SUGGESTION = 'Why did the last runs fail?';

const { renderAgentProvider, startEditChat, latestEditChat } = vi.hoisted(() => ({
	renderAgentProvider: vi.fn(),
	startEditChat: vi.fn(async (_input: { automationId?: string; adminMode: boolean }) => ({ chatId: 'chat-1' })),
	latestEditChat: vi.fn(
		async (): Promise<{ chatId: string | null; adminMode: boolean }> => ({
			chatId: null,
			adminMode: false,
		}),
	),
}));

vi.mock('@/main', () => ({
	trpc: {
		automation: {
			latestEditChat: {
				queryOptions: (input: { automationId: string }) => ({
					queryKey: ['automation.latestEditChat', input],
					queryFn: latestEditChat,
				}),
			},
			startEditChat: { mutationOptions: () => ({ mutationFn: startEditChat }) },
		},
	},
}));
vi.mock('@/components/chat-input', async () => {
	const { useState } = await import('react');
	const { FollowUpFiller } = await import('@/contexts/set-chat-input-callback');

	function ChatInput({ onSubmitMessage }: { onSubmitMessage?: (message: SubmittedMessage) => Promise<void> }) {
		const [text, setText] = useState('');
		const submit = () => {
			void onSubmitMessage?.({ text: FIRST_MESSAGE, mentions: [ORDERS_MENTION] });
		};

		return (
			<>
				<FollowUpFiller onFill={setText} />
				<output aria-label='Message'>{text}</output>
				<button type='button' onClick={submit}>
					Send
				</button>
			</>
		);
	}

	return { ChatInput };
});
vi.mock('@/components/ask-bar', () => ({
	PendingMessageSender: ({ message }: { message?: SubmittedMessage }) => (
		<p>{message ? `Sending: ${message.text}` : 'Nothing to send'}</p>
	),
}));
vi.mock('@/contexts/agent.provider', () => ({
	AgentProvider: ({
		children,
		...props
	}: {
		children: ReactNode;
		adminMode?: boolean;
		getRequestBody?: () => Record<string, unknown>;
	}) => {
		renderAgentProvider(props);
		return children;
	},
}));
vi.mock('@/components/chat-messages/chat-messages', () => ({ ChatMessagesContent: () => null }));
vi.mock('@/components/ui/conversation', () => ({
	Conversation: ({ children }: { children: ReactNode }) => children,
	ConversationContent: ({ children }: { children: ReactNode }) => children,
	ConversationScrollButton: () => null,
}));
vi.mock('@/hooks/use-automation-draft-updates', () => ({ useAutomationDraftUpdates: () => undefined }));

describe('AutomationChatPanel', () => {
	afterEach(() => {
		cleanup();
		renderAgentProvider.mockClear();
		startEditChat.mockClear();
		chatInputRestoreStore.clear();
	});

	it('starts the conversation of a saved automation with its first message', async () => {
		renderPanel({ automationId: 'automation-1' });

		fireEvent.click(await screen.findByRole('button', { name: 'Send' }));

		expect(await screen.findByText(`Sending: ${FIRST_MESSAGE}`)).toBeDefined();
		expect(startEditChat.mock.calls[0][0]).toEqual({ automationId: 'automation-1', adminMode: false });
	});

	it('reports the conversation started for a new automation', async () => {
		const onChatStarted = vi.fn();
		renderPanel({ onChatStarted });

		fireEvent.click(await screen.findByRole('button', { name: 'Send' }));

		expect(await screen.findByText(`Sending: ${FIRST_MESSAGE}`)).toBeDefined();
		expect(onChatStarted).toHaveBeenCalledWith('chat-1');
	});

	it('writes a picked suggestion in the input, without sending it', async () => {
		renderPanel({ automationId: 'automation-1' });

		fireEvent.click(await screen.findByRole('button', { name: SUGGESTION }));

		expect(screen.getByRole('status', { name: 'Message' }).textContent).toBe(SUGGESTION);
		expect(startEditChat).not.toHaveBeenCalled();
	});

	it('keeps the editor chat in the automation form mode', async () => {
		renderPanel({ adminMode: true });

		await waitFor(() =>
			expect(renderAgentProvider).toHaveBeenCalledWith(expect.objectContaining({ adminMode: true })),
		);
	});

	it.each([false, true])(
		'resumes with saved admin mode %s and uses the form mode for a new chat',
		async (savedMode) => {
			latestEditChat.mockResolvedValueOnce({ chatId: 'saved-chat', adminMode: savedMode });
			renderPanel({ automationId: 'automation-1', adminMode: !savedMode });

			await screen.findByRole('button', { name: 'New conversation' });
			expect(renderAgentProvider.mock.lastCall?.[0].adminMode).toBe(savedMode);

			fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
			fireEvent.click(screen.getByRole('button', { name: 'Send' }));

			await screen.findByText(`Sending: ${FIRST_MESSAGE}`);
			expect(startEditChat.mock.calls[0][0]).toEqual({ automationId: 'automation-1', adminMode: !savedMode });
			expect(renderAgentProvider.mock.lastCall?.[0].adminMode).toBe(!savedMode);
		},
	);

	it('keeps the selected form data source separate from the existing chat mode', async () => {
		const draft: AutomationDraft = {
			title: 'Usage report',
			prompt: 'Summarize usage.',
			cron: '',
			adminMode: false,
			webhookEnabled: true,
			eventTriggers: {},
			mcpEnabled: false,
			integrations: {},
		};
		const formHandleRef = {
			current: {
				getDraft: () => draft,
				applyDraftUpdate: vi.fn(),
			},
		};
		const { rerenderWithMode } = renderPanel({ adminMode: false, formHandleRef });
		fireEvent.click(await screen.findByRole('button', { name: 'Send' }));
		await screen.findByText(`Sending: ${FIRST_MESSAGE}`);

		draft.adminMode = true;
		rerenderWithMode(true);
		const providerProps = renderAgentProvider.mock.calls.at(-1)?.[0];

		expect(providerProps.adminMode).toBe(false);
		expect(providerProps.getRequestBody().automationDraft.adminMode).toBe(true);
	});

	it('gives the message back to the input when the conversation fails to start', async () => {
		startEditChat.mockRejectedValueOnce(new Error('offline'));
		renderPanel({ automationId: 'automation-1' });

		fireEvent.click(await screen.findByRole('button', { name: 'Send' }));

		expect(await screen.findByRole('alert')).toBeDefined();
		expect(chatInputRestoreStore.getSnapshot()).toEqual({
			text: FIRST_MESSAGE,
			images: [],
			documents: [],
			mentions: [ORDERS_MENTION],
		});
	});

	it('leaves other chat inputs alone when the start fails after the panel is gone', async () => {
		const start = deferStart();
		const { unmount } = renderPanel({ automationId: 'automation-1' });
		fireEvent.click(await screen.findByRole('button', { name: 'Send' }));
		await waitFor(() => expect(startEditChat).toHaveBeenCalled());

		unmount();
		await start.fail();

		expect(chatInputRestoreStore.getSnapshot()).toBeUndefined();
	});
});

/** Holds the next start pending until the test fails it, then waits for the failure to be handled. */
function deferStart() {
	let reject = (_error: Error) => {};
	startEditChat.mockImplementationOnce(() => {
		return new Promise((_resolve, rejectStart) => {
			reject = rejectStart;
		});
	});

	return {
		fail: async () => {
			reject(new Error('offline'));
			await new Promise((resolve) => setTimeout(resolve));
		},
	};
}

function renderPanel({
	formHandleRef = { current: null },
	...props
}: {
	automationId?: string;
	adminMode?: boolean;
	onChatStarted?: (chatId: string) => void;
	formHandleRef?: { current: AutomationFormHandle | null };
}) {
	const queryClient = createTestQueryClient();
	const panel = (adminMode: boolean) => (
		<AutomationChatPanel
			{...props}
			adminMode={adminMode}
			formHandleRef={formHandleRef}
			isOpen
			onOpenChange={() => undefined}
		/>
	);
	const view = render(panel(props.adminMode ?? false), {
		wrapper: ({ children }) => (
			<QueryClientProvider client={queryClient}>
				<TooltipProvider>{children}</TooltipProvider>
			</QueryClientProvider>
		),
	});
	return { ...view, rerenderWithMode: (adminMode: boolean) => view.rerender(panel(adminMode)) };
}
