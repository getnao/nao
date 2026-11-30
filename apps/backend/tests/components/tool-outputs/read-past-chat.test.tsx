import type { readPastChat } from '@nao/shared/tools';
import React from 'react';
import { describe, expect, it } from 'vitest';

import { ReadPastChatOutput } from '../../../src/components/tool-outputs';
import { renderToMarkdown } from '../../../src/lib/markdown';
import { printOutput } from './print-output';

const output: readPastChat.Output = {
	_version: '1',
	chat_id: 'chat-1',
	title: 'Revenue by region',
	author: 'Alice',
	is_own: false,
	share_id: 'share-1',
	url: 'http://localhost:3000/shared-chat/share-1',
	answers_hidden: false,
	omitted_message_count: 0,
	messages: [
		{ number: 4, role: 'user', text: 'What was revenue by region?', queries: [], charts: [] },
		{
			number: 5,
			role: 'assistant',
			text: 'EMEA led.',
			queries: [
				{
					query_id: 'query_a1',
					name: 'Revenue by region',
					database_id: 'warehouse',
					sql: 'SELECT region, SUM(revenue) FROM sales GROUP BY region',
					semantic_query: null,
				},
				{
					query_id: 'query_b2',
					name: null,
					database_id: 'warehouse',
					sql: null,
					semantic_query: { metrics: ['revenue'], group_by: ['customer__region'] },
				},
			],
			charts: [{ query_id: 'query_a1', settings: { chart_type: 'bar', x_axis_key: 'region' } }],
		},
	],
};

describe('ReadPastChatOutput', () => {
	it('renders the questions, answers, queries and charts with how to reuse them', () => {
		const result = renderToMarkdown(<ReadPastChatOutput output={output} />);
		printOutput('read_past_chat', 'shared chat', result);

		expect(result).toBe(
			`Chat "Revenue by region" (chat_id: chat-1), by Alice, shared with the user.

Its past query results are not included: re-run a query before stating a number from it.

If your answer reuses it, say so and link it: [Revenue by region](http://localhost:3000/shared-chat/share-1)

<question number="4">
	What was revenue by region?
</question>

<answer number="5">
	EMEA led.
	Query query_a1 "Revenue by region" on warehouse (re-run with execute_sql):
	\`\`\`sql
	SELECT region, SUM(revenue) FROM sales GROUP BY region
	\`\`\`
	Query query_b2 on warehouse (re-run with execute_semantic_query):
	\`\`\`json
	{"metrics":["revenue"],"group_by":["customer__region"]}
	\`\`\`
	Chart of query query_a1: to redraw it, re-run that query and call display_chart with the new query_id and these settings:
	\`\`\`json
	{"chart_type":"bar","x_axis_key":"region"}
	\`\`\`
</answer>`,
		);
	});

	it('says when answers are hidden and how to read the earlier messages', () => {
		const result = renderToMarkdown(
			<ReadPastChatOutput
				output={{
					...output,
					answers_hidden: true,
					omitted_message_count: 4,
					messages: [{ ...output.messages[1], text: null, charts: [] }],
				}}
			/>,
		);
		printOutput('read_past_chat', 'answers hidden', result);

		expect(result).toBe(
			`Chat "Revenue by region" (chat_id: chat-1), by Alice, shared with the user.

Its past query results are not included: re-run a query before stating a number from it.

If your answer reuses it, say so and link it: [Revenue by region](http://localhost:3000/shared-chat/share-1)

Answers written for someone else are hidden: the user's data access is restricted and they could quote rows the user cannot read. Rely on the questions and queries of those turns.

4 earlier messages are not shown: read them with before: 5.

<answer number="5">
	Query query_a1 "Revenue by region" on warehouse (re-run with execute_sql):
	\`\`\`sql
	SELECT region, SUM(revenue) FROM sales GROUP BY region
	\`\`\`
	Query query_b2 on warehouse (re-run with execute_semantic_query):
	\`\`\`json
	{"metrics":["revenue"],"group_by":["customer__region"]}
	\`\`\`
</answer>`,
		);
	});
});
