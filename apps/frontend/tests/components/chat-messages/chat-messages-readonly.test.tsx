// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubResizeObserver } from '../../helpers/browser-stubs';
import type { ForkMetadata, UIMessage } from '@nao/backend/chat';

import { ChatMessagesReadonly } from '@/components/chat-messages/chat-messages-readonly';

vi.mock('@/hooks/use-tool-call-density', () => ({ useToolCallDensity: () => ['compact'] }));
vi.mock('@/components/chat-messages/user-message', () => ({ UserMessageBubble: () => <p>Question</p> }));
vi.mock('@/components/citation-pill', () => ({
	CitationPill: ({ citation }: { citation: { text: string } }) => <blockquote>{citation.text}</blockquote>,
}));
vi.mock('@/components/chat-messages/assistant-message', () => ({
	MessageParts: ({ parts }: { parts: unknown[] }) => (
		<p>{JSON.stringify(parts).includes('tool-execute_sql') ? 'Query result' : 'Answer'}</p>
	),
}));

const SELECTION_FORK: ForkMetadata = {
	type: 'chat_selection',
	id: 'share-1',
	title: 'Revenue',
	authorName: 'Ada',
	selectionStart: 0,
	selectionEnd: 14,
	selectionText: 'Revenue dipped',
};

const MESSAGES = [
	{ id: 'selection', role: 'assistant', isForked: true, parts: [{ type: 'text', text: '> Revenue dipped' }] },
	{ id: 'question', role: 'user', parts: [{ type: 'text', text: 'Why?' }] },
	{ id: 'answer', role: 'assistant', parts: [{ type: 'text', text: 'Fewer orders' }] },
	{
		id: 'query-copy',
		role: 'assistant',
		isForked: true,
		parts: [
			{
				type: 'tool-execute_sql',
				toolCallId: 'copy-1',
				state: 'output-available',
				input: { sql_query: 'select 1' },
				output: { id: 'query_orders', data: [], columns: [] },
			},
		],
	},
] as UIMessage[];

beforeEach(() => {
	stubResizeObserver();
});

afterEach(() => {
	cleanup();
});

describe('ChatMessagesReadonly', () => {
	it.each([
		['hides the query data copied in for a story', false, 0],
		['shows the query data copied in for a story when asked', true, 1],
	])('%s and keeps the fork quote on the selection', (_label, showQueryDataCopies, queryResults) => {
		render(
			<ChatMessagesReadonly
				messages={MESSAGES}
				forkMetadata={SELECTION_FORK}
				showQueryDataCopies={showQueryDataCopies}
				renderAllMessages
			/>,
		);

		expect(screen.getByText('Revenue dipped')).toBeTruthy();
		expect(screen.getAllByText('Answer')).toHaveLength(1);
		expect(screen.queryAllByText('Query result')).toHaveLength(queryResults);
	});
});
