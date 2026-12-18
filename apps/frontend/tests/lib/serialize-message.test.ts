import { describe, expect, it } from 'vitest';

import type { UIMessage } from '@nao/backend/chat';
import { getChatMarkdown, getMessageMarkdown } from '@/lib/serialize-message';

const queryMessage = {
	id: 'query-message',
	role: 'assistant',
	parts: [
		{
			type: 'tool-execute_sql',
			toolCallId: 'call-1',
			state: 'output-available',
			input: { sql_query: 'SELECT region, total_revenue, orders FROM sales', name: 'Sales' },
			output: {
				_version: '1',
				id: 'query_1',
				columns: ['region', 'total_revenue', 'orders'],
				data: [
					{ region: 'EU', total_revenue: 3, orders: 1 },
					{ region: 'US', total_revenue: 2, orders: 4 },
				],
				row_count: 2,
			},
		},
	],
} as unknown as UIMessage;

const answerMessage = {
	id: 'answer-message',
	role: 'assistant',
	parts: [
		{
			type: 'text',
			text: 'Top region:\n\n<table query_id="query_1" title="Revenue" columns="region, total_revenue" limit="1" />',
		},
	],
} as unknown as UIMessage;

const TABLE_MARKDOWN = '**Revenue**\n\n| Region | Total Revenue |\n| --- | --- |\n| EU | 3 |';

describe('table tags', () => {
	it('copies a table tag as the Markdown table it draws from the chat query', () => {
		const markdown = getMessageMarkdown(answerMessage, { messages: [queryMessage, answerMessage] });

		expect(markdown).toBe(`Top region:\n\n${TABLE_MARKDOWN}`);
	});

	it('fills table tags when the whole chat is copied', () => {
		expect(getChatMarkdown([queryMessage, answerMessage])).toContain(TABLE_MARKDOWN);
	});

	it('says when a copied table holds only the rows the chat loaded', () => {
		const previewMessage = structuredClone(queryMessage);
		Object.assign((previewMessage.parts[0] as { output: object }).output, { is_preview: true, row_count: 500 });
		const allRowsAnswer = structuredClone(answerMessage);
		Object.assign(allRowsAnswer.parts[0], { text: '<table query_id="query_1" />' });

		expect(getMessageMarkdown(allRowsAnswer, { messages: [previewMessage, allRowsAnswer] })).toContain(
			'_First 2 of 500 rows._',
		);
		expect(getMessageMarkdown(answerMessage, { messages: [previewMessage, answerMessage] })).not.toContain(
			'_First',
		);
	});

	it('names the query of a table whose result the chat no longer holds', () => {
		expect(getMessageMarkdown(answerMessage, { messages: [answerMessage] })).toBe(
			'Top region:\n\n**Revenue**\n\n_Table from query_1_',
		);
	});
});
