// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { StickToBottom } from 'use-stick-to-bottom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubResizeObserver } from '../../helpers/browser-stubs';
import { createTestQueryClient } from '../../helpers/query-client';

import { ChatMessagesContent } from '@/components/chat-messages/chat-messages';

const mocks = vi.hoisted(() => {
	const question = { id: 'user-message', role: 'user', parts: [{ type: 'text', text: 'How did revenue do?' }] };
	const streamingAnswer = {
		id: 'assistant-message',
		role: 'assistant',
		parts: [{ type: 'text', text: 'Revenue grew', state: 'streaming' }],
	};
	const doneRead = {
		type: 'tool-read',
		toolCallId: 'read-1',
		state: 'output-available',
		input: { file_path: 'rules.md' },
	};
	const runningRead = {
		type: 'tool-read',
		toolCallId: 'read-2',
		state: 'input-available',
		input: { file_path: 'queries.sql' },
	};
	const exploringAnswer = { id: 'assistant-message', role: 'assistant', parts: [doneRead, runningRead] };
	const writingAfterWorkAnswer = {
		id: 'assistant-message',
		role: 'assistant',
		parts: [
			doneRead,
			{ ...runningRead, state: 'output-available' },
			{ type: 'text', text: 'Revenue grew', state: 'streaming' },
		],
	};
	return {
		agent: { isRunning: false, isCatchingUp: false },
		question,
		streamingAnswer,
		exploringAnswer,
		writingAfterWorkAnswer,
		messages: [question] as object[],
		density: 'compact',
	};
});

vi.mock('@/contexts/agent.provider', () => ({
	useAgentContext: () => mocks.agent,
	useAgentMessages: () => mocks.messages,
}));
vi.mock('@/main', () => ({
	trpc: { chat: { getForkMetadata: { queryOptions: () => ({ queryKey: ['fork'], queryFn: async () => null }) } } },
}));
vi.mock('@/queries/use-chat-query', () => ({ useChatQuery: () => ({ data: false }) }));
vi.mock('@/hooks/use-chat-id', () => ({ useChatId: () => 'chat-1' }));
vi.mock('@/hooks/use-branding', () => ({ useAppName: () => 'nao' }));
vi.mock('@/hooks/use-tool-call-density', () => ({ useToolCallDensity: () => [mocks.density] }));
vi.mock('@/hooks/use-scroll-to-bottom-on-new-user-message', () => ({ useScrollToBottomOnNewUserMessage: () => {} }));
vi.mock('@/components/chat-messages/user-message', () => ({ UserMessage: () => <p>Question</p> }));
vi.mock('@/components/chat-messages/chat-error', () => ({ ChatError: () => null }));
vi.mock('@/components/chat-messages/assistant-message-actions', () => ({ AssistantMessageActions: () => null }));
vi.mock('@/components/chat-messages/chat-review', () => ({ ChatReviewThread: () => null }));
vi.mock('@/components/chat-messages/citation-text', () => ({
	AssistantTextWithCitation: ({ text }: { text: string }) => <p>{text}</p>,
}));
vi.mock('@/components/ui/conversation', () => ({ ConversationEmptyState: () => null }));

beforeEach(() => {
	stubResizeObserver();
});

afterEach(() => {
	cleanup();
	mocks.agent = { isRunning: false, isCatchingUp: false };
	mocks.messages = [mocks.question];
	mocks.density = 'compact';
});

const DONE_READ = { type: 'tool-read', toolCallId: 'read-9', state: 'output-available', input: { file_path: 'a.md' } };
const STEER = { type: 'data-steer', data: { text: 'Only 2025' } };
const DONE_TEXT = { type: 'text', text: 'Revenue grew', state: 'done' };

describe('ChatMessagesContent', () => {
	it('shows a discreet loader while the chat catches up on a running answer', async () => {
		mocks.agent = { isRunning: false, isCatchingUp: true };

		renderMessages();

		expect(await screen.findByText('Catching up on the answer…')).toBeTruthy();
	});

	it('shows no catch-up loader once the chat caught up', async () => {
		renderMessages();

		await screen.findByText('Question');
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(screen.queryByText('Catching up on the answer…')).toBeNull();
	});

	it('keeps the thinking loader under an answer that is still streaming', async () => {
		mocks.agent = { isRunning: true, isCatchingUp: false };
		mocks.messages = [mocks.question, mocks.streamingAnswer];

		renderMessages();

		await screen.findByText('Revenue grew');
		expect(screen.getByText(/^(Crunching|Analyzing|Thinking)$/)).toBeTruthy();
	});

	it.each(['compact', 'focused'])(
		'lets the running %s row lead with the logo instead of repeating the loader under it',
		async (density) => {
			mocks.agent = { isRunning: true, isCatchingUp: false };
			mocks.density = density;
			mocks.messages = [mocks.question, mocks.exploringAnswer];

			renderMessages();

			expect(await screen.findByText(/^Working( for \d+s)?$/)).toBeTruthy();
			expect(screen.queryByText(/^(Crunching|Analyzing|Thinking)$/)).toBeNull();
		},
	);

	it('brings the loader back once the focused row is done but the answer is still going', async () => {
		mocks.agent = { isRunning: true, isCatchingUp: false };
		mocks.density = 'focused';
		mocks.messages = [mocks.question, mocks.writingAfterWorkAnswer];

		renderMessages();

		expect(await screen.findByText(/^Worked( for \d+s)?$/)).toBeTruthy();
		expect(screen.getByText(/^(Crunching|Analyzing|Thinking)$/)).toBeTruthy();
	});

	it.each([
		['one work row shows the time of the whole answer', [], ['Worked for 12s']],
		['work rows split by a steer show no time', [STEER, DONE_READ], ['Worked', 'Worked']],
	])('in a stored answer, %s', async (_label, laterParts, titles) => {
		mocks.density = 'focused';
		mocks.messages = [
			{ ...mocks.question, createdAt: 1_000 },
			{ ...mocks.writingAfterWorkAnswer, createdAt: 13_000, parts: [DONE_READ, ...laterParts, DONE_TEXT] },
		];

		renderMessages();

		await screen.findByText('Revenue grew');
		expect(screen.getAllByText(/^Worked/).map((element) => element.textContent)).toEqual(titles);
	});

	it('removes the thinking loader once the answer is complete', async () => {
		mocks.messages = [mocks.question, mocks.streamingAnswer];

		renderMessages();

		await screen.findByText('Revenue grew');
		expect(screen.queryByText(/^(Crunching|Analyzing|Thinking)$/)).toBeNull();
	});
});

function renderMessages() {
	return render(
		<QueryClientProvider client={createTestQueryClient()}>
			<StickToBottom>
				<ChatMessagesContent />
			</StickToBottom>
		</QueryClientProvider>,
	);
}
