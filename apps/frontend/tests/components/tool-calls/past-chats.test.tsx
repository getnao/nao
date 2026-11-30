// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { readPastChat, searchPastChats } from '@nao/shared/tools';
import type { ToolCallComponentProps } from '@/components/tool-calls';
import type { ReactNode } from 'react';
import { ReadPastChatToolCall, SearchPastChatsToolCall } from '@/components/tool-calls/past-chats';

vi.mock('@tanstack/react-router', () => ({
	Link: ({ to, params, children }: { to: string; params: Record<string, string>; children: ReactNode }) => (
		<a href={Object.entries(params).reduce((path, [key, value]) => path.replace(`$${key}`, value), to)}>
			{children}
		</a>
	),
}));

vi.mock('@/contexts/tool-call', () => ({
	useToolCallContext: () => ({ isSettled: true }),
}));

vi.mock('@/components/tool-calls/tool-call-wrapper', () => ({
	ToolCallWrapper: ({ title, children }: { title: ReactNode; children: ReactNode }) => (
		<div>
			<div>{title}</div>
			{children}
		</div>
	),
}));

afterEach(cleanup);

describe('SearchPastChatsToolCall', () => {
	it('opens the chats of the user directly and the chats of others through their share', () => {
		renderSearch([
			{ chat_id: 'own-chat', title: 'My revenue', author: 'Me', is_own: true, share_id: null },
			{ chat_id: 'alice-chat', title: 'Alice revenue', author: 'Alice', is_own: false, share_id: 'alice-share' },
		]);

		expect(screen.getByText('My revenue').closest('a')?.getAttribute('href')).toBe('/own-chat');
		expect(screen.getByText('Alice revenue').closest('a')?.getAttribute('href')).toBe('/shared-chat/alice-share');
	});

	it('names the author of every chat, so the card still reads right on a shared page', () => {
		renderSearch([{ chat_id: 'own-chat', title: 'My revenue', author: 'Me', is_own: true, share_id: null }]);

		expect(screen.getByText('Me')).toBeTruthy();
		expect(screen.queryByText('You')).toBeNull();
	});
});

describe('ReadPastChatToolCall', () => {
	it.each([
		{ answersHidden: true, noticeShown: true },
		{ answersHidden: false, noticeShown: false },
	])('tells the user its answers were left out: $noticeShown', ({ answersHidden, noticeShown }) => {
		renderRead({ answers_hidden: answersHidden });

		expect(screen.getByText('Open the chat').getAttribute('href')).toBe('/shared-chat/alice-share');
		expect(screen.queryByText(/were left out because your data access is restricted/) !== null).toBe(noticeShown);
	});
});

function renderSearch(chats: Pick<searchPastChats.Chat, 'chat_id' | 'title' | 'author' | 'is_own' | 'share_id'>[]) {
	const toolPart = {
		type: 'tool-search_past_chats',
		toolCallId: 'search-1',
		state: 'output-available',
		input: { query: 'revenue' },
		output: {
			_version: '1',
			chats: chats.map((chat) => ({
				...chat,
				updated_at: '2026-11-20T00:00:00.000Z',
				first_question: null,
				url: 'http://localhost:3000',
			})),
		},
	} as ToolCallComponentProps<'search_past_chats'>['toolPart'];

	render(<SearchPastChatsToolCall toolPart={toolPart} />);
}

function renderRead(overrides: Partial<readPastChat.Output>) {
	const toolPart = {
		type: 'tool-read_past_chat',
		toolCallId: 'read-1',
		state: 'output-available',
		input: { chat_id: 'alice-chat' },
		output: {
			_version: '1',
			chat_id: 'alice-chat',
			title: 'Alice revenue',
			author: 'Alice',
			is_own: false,
			share_id: 'alice-share',
			url: 'http://localhost:3000/shared-chat/alice-share',
			answers_hidden: false,
			omitted_message_count: 0,
			messages: [],
			...overrides,
		},
	} as ToolCallComponentProps<'read_past_chat'>['toolPart'];

	render(<ReadPastChatToolCall toolPart={toolPart} />);
}
