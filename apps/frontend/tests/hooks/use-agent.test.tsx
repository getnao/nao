// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deferred } from '../helpers/deferred';
import type { AgentState } from '@/hooks/use-agent';
import { useAgent, useSyncMessages } from '@/hooks/use-agent';
import { agentService } from '@/services/agents';
import { chatActivityStore } from '@/stores/chat-activity';

const mocks = vi.hoisted(() => {
	Object.defineProperty(URL, 'createObjectURL', {
		configurable: true,
		value: vi.fn(() => 'blob:test'),
	});
	const trpcProxy = (path: string[]): object =>
		new Proxy(
			{},
			{
				get: (_target, property) => {
					if (property === 'queryOptions') {
						return () => ({ queryKey: path, queryFn: async () => null, enabled: false });
					}
					if (property === 'mutationOptions') {
						return () => ({ mutationFn: async () => ({}) });
					}
					if (property === 'queryKey') {
						return (input: unknown) => ['trpc-query', input];
					}
					return trpcProxy([...path, String(property)]);
				},
			},
		);

	return {
		contextChatId: undefined as string | undefined,
		setChat: vi.fn(),
		trpc: trpcProxy([]),
		useChatQuery: vi.fn((_query: { chatId?: string }): { data?: { messages: unknown[] }; isLoading?: boolean } => ({
			data: undefined,
		})),
	};
});

vi.mock('@/hooks/use-chat-id', () => ({
	useChatId: () => mocks.contextChatId,
}));

vi.mock('@/queries/use-chat-query', () => ({
	useChatQuery: ({ chatId, select }: { chatId?: string; select?: (chat: { messages: unknown[] }) => unknown }) => {
		const result = mocks.useChatQuery({ chatId });
		return select && result.data ? { ...result, data: select(result.data) } : result;
	},
	useSetChat: () => mocks.setChat,
}));

vi.mock('@/main', () => ({ trpc: mocks.trpc }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn(), useParams: () => undefined }));
vi.mock('@/lib/auth-client', () => ({ useSession: () => ({ data: { user: { id: 'user-1' } } }) }));

afterEach(() => {
	cleanup();
	mocks.contextChatId = undefined;
	vi.clearAllMocks();
});

describe('useSyncMessages', () => {
	it('uses the agent chat ID for onboarding message snapshots', () => {
		const agent = {
			chatId: 'onboarding-chat',
			mode: 'onboarding',
			messages: [{ id: 'message-1', role: 'user', parts: [{ type: 'text', text: 'Hello' }] }],
			isRunning: true,
			setMessages: vi.fn(),
		} as unknown as AgentState;

		const { unmount } = renderHook(() => useSyncMessages({ agent }));

		expect(mocks.useChatQuery).toHaveBeenCalledWith({ chatId: 'onboarding-chat' });
		expect(mocks.setChat).not.toHaveBeenCalled();

		unmount();
		expect(mocks.setChat).toHaveBeenCalledWith({ chatId: 'onboarding-chat' }, expect.any(Function));
	});

	it('keeps using the route chat ID for regular chat navigation', () => {
		mocks.contextChatId = 'route-chat';
		const agent = {
			chatId: 'previous-chat',
			mode: 'default',
			messages: [],
			isRunning: false,
			setMessages: vi.fn(),
		} as unknown as AgentState;

		renderHook(() => useSyncMessages({ agent }));

		expect(mocks.useChatQuery).toHaveBeenCalledWith({ chatId: 'route-chat' });
	});

	it.each([
		{ case: 'saves the answer when it ends on its chat', nextChatId: 'running-chat', saved: true },
		{ case: 'keeps the history of a chat opened while another one answers', nextChatId: 'idle-chat', saved: false },
	])('$case', ({ nextChatId, saved }) => {
		mocks.contextChatId = 'running-chat';
		const runningAgent = {
			chatId: 'running-chat',
			mode: 'default',
			messages: [{ id: 'message-1', role: 'user', parts: [{ type: 'text', text: 'Hello' }] }],
			isRunning: true,
			setMessages: vi.fn(),
		} as unknown as AgentState;
		const { rerender } = renderHook((agent: AgentState) => useSyncMessages({ agent }), {
			initialProps: runningAgent,
		});

		mocks.contextChatId = nextChatId;
		rerender({ ...runningAgent, chatId: nextChatId, messages: [], isRunning: false });

		const savedChatIds = mocks.setChat.mock.calls.map(([query]) => query.chatId);
		expect(savedChatIds.includes(nextChatId)).toBe(saved);
	});
});

describe('useAgent stream resume', () => {
	const question = { id: 'user-message', role: 'user', parts: [{ type: 'text', text: 'How did revenue do?' }] };
	const answer = { id: 'assistant-message', role: 'assistant', parts: [{ type: 'text', text: 'It grew.' }] };
	const fetchMock = vi.fn<typeof fetch>();

	beforeEach(() => {
		vi.stubGlobal('fetch', fetchMock);
	});

	afterEach(() => {
		if (mocks.contextChatId) {
			agentService.disposeAgent(mocks.contextChatId);
		}
		fetchMock.mockReset();
		vi.unstubAllGlobals();
	});

	it('replays the answer still running on the server when the chat is reopened', async () => {
		openChat('running-chat', [question]);
		fetchMock.mockResolvedValue(
			toEventStreamResponse([
				{ type: 'start', messageId: 'assistant-message' },
				{ type: 'text-start', id: 'text-1' },
				{ type: 'text-delta', id: 'text-1', delta: 'Revenue grew 12%.' },
				{ type: 'text-end', id: 'text-1' },
				{ type: 'finish' },
			]),
		);

		const { result } = renderAgent();

		await waitFor(() =>
			expect(result.current.messages.at(-1)?.parts).toContainEqual(
				expect.objectContaining({ text: 'Revenue grew 12%.' }),
			),
		);
		expect(result.current.messages.map((message) => message.id)).toEqual(['user-message', 'assistant-message']);
		expect(fetchMock).toHaveBeenCalledWith(
			'/api/agent/running-chat/stream',
			expect.objectContaining({ method: 'GET' }),
		);
	});

	it('catches up from the reconnection until the server answers', async () => {
		openChat('slow-chat', [question]);
		const serverAnswer = deferred<Response>();
		fetchMock.mockReturnValue(serverAnswer.promise);

		const { result } = renderAgent();

		await waitFor(() => expect(result.current.isCatchingUp).toBe(true));
		serverAnswer.resolve(
			toEventStreamResponse([{ type: 'start', messageId: 'assistant-message' }, { type: 'finish' }]),
		);
		await waitFor(() => expect(result.current.isCatchingUp).toBe(false));
		expect(result.current.messages.at(-1)?.id).toBe('assistant-message');
	});

	it('fetches the chat again when its answer completed before the reconnection', async () => {
		openChat('finished-chat', [question]);
		fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
		const queryClient = new QueryClient();
		const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');

		renderAgent(queryClient);

		await waitFor(() =>
			expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['trpc-query', { chatId: 'finished-chat' }] }),
		);
	});

	it('reconnects a second time when the run was not announced yet', async () => {
		openChat('starting-chat', [question]);
		fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
		fetchMock.mockResolvedValueOnce(
			toEventStreamResponse([{ type: 'start', messageId: 'assistant-message' }, { type: 'finish' }]),
		);
		const queryClient = new QueryClient();
		queryClient.setQueryData(['trpc-query', { chatId: 'starting-chat' }], { messages: [question] });

		const { result } = renderAgent(queryClient);

		await waitFor(() => expect(result.current.messages.at(-1)?.id).toBe('assistant-message'), { timeout: 3_000 });
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('does not resume a chat with the messages of the chat it navigated from', async () => {
		mocks.useChatQuery.mockImplementation(({ chatId }) => ({
			data: { messages: chatId === 'next-chat' ? [question, answer] : [question] },
			isLoading: false,
		}));
		fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
		mocks.contextChatId = 'previous-chat';
		const { rerender } = renderAgent();
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		agentService.disposeAgent('previous-chat');
		fetchMock.mockClear();

		mocks.contextChatId = 'next-chat';
		rerender();

		await waitFor(() => expect(mocks.useChatQuery).toHaveBeenLastCalledWith({ chatId: 'next-chat' }));
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('does not reconnect to a chat whose last saved message is an answer', async () => {
		openChat('answered-chat', [question, answer]);

		const { result } = renderAgent();

		await waitFor(() => expect(result.current.isLoadingMessages).toBe(false));
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe('useAgent chat activity', () => {
	const answered = [
		{ id: 'user-message', role: 'user', parts: [{ type: 'text', text: 'How did revenue do?' }] },
		{ id: 'assistant-message', role: 'assistant', parts: [{ type: 'text', text: 'It grew.' }] },
	];

	afterEach(() => {
		['running-chat', 'idle-chat'].forEach((chatId) => {
			agentService.getAgent(chatId)?.stop();
			agentService.disposeAgent(chatId);
			chatActivityStore.setRunning(chatId, false);
			chatActivityStore.setUnread(chatId, false);
		});
		vi.unstubAllGlobals();
	});

	it('keeps each chat running state its own when navigating between a running and an idle chat', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(() => new Promise<Response>(() => {})),
		);
		openChat('running-chat', answered);
		const { result, rerender } = renderAgent();
		void agentService.getAgent('running-chat')!.sendMessage({ text: 'And costs?' });
		await waitFor(() => expect(result.current.isRunning).toBe(true));

		mocks.contextChatId = 'idle-chat';
		rerender();
		await waitFor(() => expect(result.current.isRunning).toBe(false));
		expect(chatActivityStore.getActivity('running-chat').running).toBe(true);

		mocks.contextChatId = 'running-chat';
		rerender();
		await waitFor(() => expect(result.current.isRunning).toBe(true));
		expect(chatActivityStore.getActivity('idle-chat').running).toBe(false);
	});

	it('keeps the answer of a panel running when its chat opens in full', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(() => new Promise<Response>(() => {})),
		);
		openChat('running-chat', answered);
		const panel = renderAgent(new QueryClient(), { disableNavigation: true });
		void panel.result.current.queueOrSendMessage({ text: 'And costs?' });
		await waitFor(() => expect(panel.result.current.isRunning).toBe(true));
		panel.unmount();

		const { result } = renderAgent();

		expect(result.current.isRunning).toBe(true);
	});

	it('sends the mentions of a message queued in a panel once its chat opens in full', async () => {
		const firstAnswer = deferred<Response>();
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockReturnValueOnce(firstAnswer.promise)
			.mockReturnValue(new Promise<Response>(() => {}));
		vi.stubGlobal('fetch', fetchMock);
		openChat('running-chat', answered);
		const panel = renderAgent(new QueryClient(), { disableNavigation: true });
		void panel.result.current.queueOrSendMessage({ text: 'And costs?' });
		await waitFor(() => expect(panel.result.current.isRunning).toBe(true));
		const mention = { id: 'orders', label: 'orders' };
		panel.result.current.setMentions([mention]);
		await panel.result.current.queueOrSendMessage({ text: 'And margins?' });
		panel.unmount();
		renderAgent();

		firstAnswer.resolve(toEventStreamResponse([{ type: 'start', messageId: 'costs-answer' }, { type: 'finish' }]));

		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).mentions).toEqual([mention]);
	});

	it('releases the agent of a closed panel once its answer ends', async () => {
		const answer = deferred<Response>();
		vi.stubGlobal(
			'fetch',
			vi.fn(() => answer.promise),
		);
		openChat('running-chat', answered);
		const panel = renderAgent(new QueryClient(), { disableNavigation: true });
		void panel.result.current.queueOrSendMessage({ text: 'And costs?' });
		await waitFor(() => expect(panel.result.current.isRunning).toBe(true));
		panel.unmount();
		expect(agentService.getAgent('running-chat')).toBeDefined();

		answer.resolve(toEventStreamResponse([{ type: 'start', messageId: 'costs-answer' }, { type: 'finish' }]));

		await waitFor(() => expect(agentService.getAgent('running-chat')).toBeUndefined());
	});
});

describe('useAgent model pin', () => {
	const opus = { provider: 'anthropic' as const, modelId: 'claude-opus' };
	const lastReset = '2026-12-10T09:00:00.000Z';

	afterEach(() => {
		localStorage.removeItem('nao-selected-model');
	});

	it.each([
		{ case: 'no reset ever happened', pinsResetAt: null, pin: opus, kept: true },
		{
			case: 'the pin follows the last reset',
			pinsResetAt: lastReset,
			pin: { ...opus, pinsResetAt: lastReset },
			kept: true,
		},
		{ case: 'the pin predates any reset', pinsResetAt: lastReset, pin: opus, kept: false },
		{
			case: 'the pin follows an older reset',
			pinsResetAt: lastReset,
			pin: { ...opus, pinsResetAt: '2026-11-01T09:00:00.000Z' },
			kept: false,
		},
	])('keeps the picked model only when it was picked after the last reset: $case', ({ pinsResetAt, pin, kept }) => {
		localStorage.setItem('nao-selected-model', JSON.stringify(pin));
		const { result } = renderAgent(projectQueryClient(pinsResetAt));

		expect(result.current.usesDefaultModel).toBe(!kept);
		if (kept) {
			expect(result.current.selectedModel).toEqual(opus);
		}
	});

	it('lets the user pick a model again after a reset', async () => {
		localStorage.setItem('nao-selected-model', JSON.stringify(opus));
		const { result } = renderAgent(projectQueryClient(lastReset));
		expect(result.current.usesDefaultModel).toBe(true);

		result.current.setSelectedModel(opus);

		await waitFor(() => expect(result.current.selectedModel).toEqual(opus));
		expect(JSON.parse(localStorage.getItem('nao-selected-model')!)).toEqual({ ...opus, pinsResetAt: lastReset });
	});
});

function projectQueryClient(pinsResetAt: string | null) {
	const queryClient = new QueryClient();
	queryClient.setQueryData(['project', 'getCurrent'], { id: 'project-1', pinsResetAt });
	return queryClient;
}

function openChat(chatId: string, messages: unknown[]) {
	mocks.contextChatId = chatId;
	mocks.useChatQuery.mockReturnValue({ data: { messages }, isLoading: false });
}

function renderAgent(queryClient = new QueryClient(), options?: Parameters<typeof useAgent>[0]) {
	return renderHook(() => useAgent(options), {
		wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
	});
}

function toEventStreamResponse(chunks: unknown[]): Response {
	const events = [...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`), 'data: [DONE]\n\n'];
	return new Response(events.join(''), { headers: { 'content-type': 'text/event-stream' } });
}
