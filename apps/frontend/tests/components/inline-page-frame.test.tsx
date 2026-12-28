// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { useRef } from 'react';
import { TRPCClientError } from '@trpc/client';
import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { createTestQueryClient } from '../helpers/query-client';
import type { UIMessage } from '@nao/backend/chat';
import type { StoryQueryResult } from '@nao/shared/story-app';
import type { ReactNode } from 'react';
import type { InlinePageEdit } from '@/components/inline-page-edit-dialog';
import { InlinePageFrame, useChatQueryData } from '@/components/inline-page-frame';
import { chatPendingCitationStore } from '@/stores/chat-pending-citation';

const mocks = vi.hoisted(() => ({
	isRunning: false,
	fetchRows: vi.fn(),
	channel: '',
	initialQueries: undefined as Record<string, StoryQueryResult> | undefined,
	messages: [] as UIMessage[],
}));

vi.mock('@/contexts/agent.provider', () => ({
	useAgentRunning: () => mocks.isRunning,
	useAgentMessagesGetter: () => () => mocks.messages,
	useAgentMessagesSelector: (
		select: (messages: UIMessage[]) => UIMessage[],
		isEqual: (left: UIMessage[], right: UIMessage[]) => boolean,
	) => {
		const selected = useRef(mocks.messages);
		if (!isEqual(selected.current, mocks.messages)) {
			selected.current = mocks.messages;
		}
		return select(selected.current);
	},
}));
vi.mock('@/contexts/theme.provider', () => ({ useIsDarkMode: () => false }));
vi.mock('@/hooks/use-active-story-theme', () => ({ useActiveStoryTheme: () => null }));
vi.mock('@/hooks/use-date-format', () => ({ useDateFormat: () => 'iso' }));
vi.mock('@/components/custom-story/story-frame-document', () => ({
	storyRuntimeLocation: () => ({ baseUrl: 'http://localhost/', extension: '.js' }),
	buildStoryFrameDocument: ({
		channel,
		initialQueries,
	}: {
		channel: string;
		initialQueries?: Record<string, StoryQueryResult>;
	}) => {
		mocks.channel = channel;
		mocks.initialQueries = initialQueries;
		return '';
	},
}));
vi.mock('@/main', () => ({
	trpc: {
		chat: {
			getQueryData: {
				queryOptions: (input: { queryId: string }) => ({
					queryKey: ['getQueryData', input],
					queryFn: () => mocks.fetchRows(input.queryId),
				}),
			},
		},
	},
}));

const ROWS = { columns: ['total'], data: [{ total: 3 }] };
const NOT_FOUND = new TRPCClientError('Query q1 was not run in this chat.', {
	result: { error: { data: { code: 'NOT_FOUND' } } } as never,
});

function renderUseChatQueryData() {
	const queryClient = createTestQueryClient();
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
	return renderHook(() => useChatQueryData('chat-1'), { wrapper });
}

afterEach(cleanup);

describe('useChatQueryData', () => {
	beforeEach(() => {
		mocks.isRunning = false;
		mocks.fetchRows.mockReset();
		mocks.messages = [];
		mocks.initialQueries = undefined;
	});

	it('serves full non-preview chat query rows directly from messages without fetching', async () => {
		mocks.messages = [sqlMessage('q1', ROWS, false)];
		const hook = renderUseChatQueryData();

		await expect(hook.result.current('q1', false)).resolves.toEqual(ROWS);
		expect(mocks.fetchRows).not.toHaveBeenCalled();

		mocks.fetchRows.mockResolvedValueOnce({ columns: ['total'], data: [{ total: 9 }] });
		await expect(hook.result.current('q1', true)).resolves.toEqual({ columns: ['total'], data: [{ total: 9 }] });
		expect(mocks.fetchRows).toHaveBeenCalledOnce();
	});

	it('reads a query of the running answer again once the answer is saved', async () => {
		mocks.isRunning = true;
		mocks.fetchRows.mockRejectedValueOnce(NOT_FOUND).mockResolvedValueOnce(ROWS);
		const hook = renderUseChatQueryData();

		const rows = hook.result.current('q1', false);
		await vi.waitFor(() => expect(mocks.fetchRows).toHaveBeenCalledOnce());
		mocks.isRunning = false;
		act(() => hook.rerender());

		await expect(rows).resolves.toEqual(ROWS);
		expect(mocks.fetchRows).toHaveBeenCalledTimes(2);
	});

	it('fails at once on a query missing when no answer runs', async () => {
		mocks.fetchRows.mockRejectedValueOnce(NOT_FOUND);
		const hook = renderUseChatQueryData();

		await expect(hook.result.current('q1', false)).rejects.toBe(NOT_FOUND);
		expect(mocks.fetchRows).toHaveBeenCalledOnce();
	});
});

describe('InlinePageFrame', () => {
	beforeEach(() => {
		mocks.isRunning = false;
		mocks.fetchRows.mockReset();
		mocks.messages = [];
		mocks.initialQueries = undefined;
	});

	it('reveals immediately when the frame reports nao-story:drawn without flashing a loader', () => {
		const frame = renderFrame([[0, 400]]);
		expect(frame.className).toContain('opacity-0');
		expect(frame.parentElement?.querySelector('[role="status"]')).toBeNull();

		send(frame, { type: 'nao-story:size', height: 404 });
		send(frame, { type: 'nao-story:drawn' });

		expect(frame.className).not.toContain('opacity-0');
		expect(frame.style.height).toBe('404px');
	});

	it('embeds full referenced queries into boot and prefetches truncated previews in parallel', async () => {
		mocks.messages = [sqlMessage('query_full', ROWS, false), sqlMessage('query_big', ROWS, true)];
		mocks.fetchRows.mockResolvedValue(ROWS);

		renderFrame([[0, 400]], 'const a = "query_full"; const b = "query_big";');

		expect(mocks.initialQueries).toEqual({ query_full: ROWS });
		await vi.waitFor(() => expect(mocks.fetchRows).toHaveBeenCalledWith('query_big'));
		expect(mocks.fetchRows).toHaveBeenCalledTimes(1);
	});

	it.each([
		{ change: 'the SQL of a query it reads changes', sql: 'select 9', revision: undefined },
		{ change: 'a query it reads is run again', sql: undefined, revision: 1 },
	])('starts again with the new rows only when $change', ({ sql, revision }) => {
		const NEW_ROWS = { columns: ['total'], data: [{ total: 9 }] };
		mocks.messages = [sqlMessage('q1', ROWS, false)];
		const app = { kind: 'react' as const, bundle: '"q1"' };
		const queryClient = createTestQueryClient();
		const drawPage = () => (
			<QueryClientProvider client={queryClient}>
				<InlinePageFrame app={app} chatId='chat-1' title='Page' />
			</QueryClientProvider>
		);
		const { rerender } = render(drawPage());
		const showMessages = (messages: UIMessage[]) => {
			mocks.messages = messages;
			rerender(drawPage());
		};
		const { channel } = mocks;

		showMessages([sqlMessage('q1', ROWS, false), sqlMessage('q2', NEW_ROWS, false)]);
		expect(mocks.channel).toBe(channel);

		showMessages([sqlMessage('q1', NEW_ROWS, false, sql, revision)]);
		expect(mocks.channel).not.toBe(channel);
		expect(mocks.initialQueries).toEqual({ q1: NEW_ROWS });
	});

	it('keeps the height measured in the preview until the page has drawn its rows', async () => {
		let answer = (_rows: typeof ROWS) => {};
		mocks.fetchRows.mockReturnValue(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const frame = renderFrame([[0, 400]]);
		expect(frame.style.height).toBe('400px');

		send(frame, { type: 'nao-story:ready' });
		send(frame, { type: 'nao-story:query', requestId: 'r1', queryId: 'q1' });
		send(frame, { type: 'nao-story:size', height: 96 });
		await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
		expect(frame.style.height).toBe('400px');
		expect(frame.className).toContain('opacity-0');

		answer(ROWS);
		await act(async () => {});
		send(frame, { type: 'nao-story:size', height: 404 });
		send(frame, { type: 'nao-story:drawn' });
		expect(frame.style.height).toBe('404px');
		expect(frame.className).not.toContain('opacity-0');
	});

	it('stays hidden while a slow page has yet to ask for its rows, but not for ever', () => {
		vi.useFakeTimers();
		onTestFinished(() => void vi.useRealTimers());
		const frame = renderFrame([[0, 400]]);

		send(frame, { type: 'nao-story:ready' });
		send(frame, { type: 'nao-story:size', height: 152 });
		act(() => void vi.advanceTimersByTime(1000));
		expect(frame.className).toContain('opacity-0');
		expect(frame.style.height).toBe('400px');

		act(() => void vi.advanceTimersByTime(1000));
		expect(frame.className).not.toContain('opacity-0');
	});

	it('hands over the block to edit, and offers the edit only on a page that can be edited', async () => {
		const posted = vi.spyOn(MessagePort.prototype, 'postMessage');
		onTestFinished(() => {
			posted.mockRestore();
			chatPendingCitationStore.clear();
		});
		const onEdit = vi.fn();
		const block = { component: 'Chart', props: { queryId: 'q1' } };

		send(renderFrame([[0, 400]]), { type: 'nao-story:ready' });
		expect(posted).toHaveBeenLastCalledWith({ type: 'nao-story:editing', enabled: false });

		const frame = renderFrame([[0, 400]], '', onEdit);
		send(frame, { type: 'nao-story:ready' });
		expect(posted).toHaveBeenLastCalledWith({ type: 'nao-story:editing', enabled: true });

		send(frame, { type: 'nao-story:edit-block', block });
		expect(onEdit).toHaveBeenCalledWith({ kind: 'chart', request: expect.objectContaining({ block }) });

		send(frame, { type: 'nao-story:ask-block', block: { kind: 'chart', title: 'Heatmap' } });
		expect(chatPendingCitationStore.getSnapshot()).toMatchObject({
			chatId: 'chat-1',
			citations: [{ text: 'Heatmap', block: { kind: 'chart', title: 'Heatmap' }, intent: 'edit' }],
		});
	});

	it('shows a page that crashed at the height of its message', () => {
		const frame = renderFrame([[0, 400]]);

		send(frame, { type: 'nao-story:size', height: 60 });
		send(frame, { type: 'nao-story:error', message: 'boom' });

		expect(frame.style.height).toBe('60px');
	});
});

function renderFrame(
	heights: [number, number][],
	bundle = '',
	onEdit?: (edit: InlinePageEdit) => void,
): HTMLIFrameElement {
	const view = render(
		<QueryClientProvider client={createTestQueryClient()}>
			<InlinePageFrame
				app={{ kind: 'react', bundle }}
				chatId='chat-1'
				title='Page'
				heights={heights}
				fitContent
				onEdit={onEdit}
			/>
		</QueryClientProvider>,
	);
	return view.container.querySelector('iframe')!;
}

function sqlMessage(
	queryId: string,
	result: StoryQueryResult,
	isPreview: boolean,
	sql = 'select 1',
	revision?: number,
): UIMessage {
	return {
		id: `msg-${queryId}`,
		role: 'assistant',
		parts: [
			{
				type: 'tool-execute_sql',
				toolCallId: `tc-${queryId}`,
				state: 'output-available',
				input: { sql_query: sql },
				output: {
					_version: '1',
					id: queryId,
					columns: result.columns,
					data: result.data,
					row_count: result.data.length,
					revision,
					...(isPreview && { is_preview: true }),
				},
			},
		],
	} as unknown as UIMessage;
}

function send(frame: HTMLIFrameElement, message: Record<string, unknown>) {
	act(() => {
		window.dispatchEvent(
			new MessageEvent('message', {
				data: { ...message, channel: mocks.channel },
				source: frame.contentWindow,
			}),
		);
	});
}
