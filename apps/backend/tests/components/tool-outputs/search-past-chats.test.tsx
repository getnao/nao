import React from 'react';
import { describe, expect, it } from 'vitest';

import { SearchPastChatsOutput } from '../../../src/components/tool-outputs';
import { renderToMarkdown } from '../../../src/lib/markdown';
import { printOutput } from './print-output';

describe('SearchPastChatsOutput', () => {
	it('lists each chat with its id, author, first question and link', () => {
		const result = renderToMarkdown(
			<SearchPastChatsOutput
				output={{
					_version: '1',
					chats: [
						{
							chat_id: 'chat-1',
							title: 'Revenue by region',
							author: 'Alice',
							is_own: false,
							updated_at: '2026-11-20T10:00:00.000Z',
							first_question: 'What was revenue\nby region?',
							share_id: 'share-1',
							url: 'http://localhost:3000/shared-chat/share-1',
						},
						{
							chat_id: 'chat-2',
							title: 'Churn',
							author: 'Me',
							is_own: true,
							updated_at: '2026-11-01T10:00:00.000Z',
							first_question: null,
							share_id: null,
							url: 'http://localhost:3000/chat-2',
						},
					],
				}}
			/>,
		);
		printOutput('search_past_chats', 'chats found', result);

		expect(result).toBe(
			`Chats (2), newest first:
- "Revenue by region" (chat_id: chat-1), by Alice, last active 2026-11-20. First question: "What was revenue by region?". Link: http://localhost:3000/shared-chat/share-1
- "Churn" (chat_id: chat-2), by the user, last active 2026-11-01. Link: http://localhost:3000/chat-2`,
		);
	});

	it('suggests other keywords when nothing matches', () => {
		const result = renderToMarkdown(<SearchPastChatsOutput output={{ _version: '1', chats: [] }} />);
		printOutput('search_past_chats', 'no matches', result);

		expect(result).toBe('No past chat matches. Try other keywords or a synonym.');
	});
});
