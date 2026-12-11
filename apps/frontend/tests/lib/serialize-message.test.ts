import { describe, expect, it } from 'vitest';
import type { UIMessage } from '@nao/backend/chat';
import { getMessageMarkdown } from '@/lib/serialize-message';

const QUERY_TURN = {
	id: 'query-turn',
	role: 'assistant',
	parts: [
		{
			type: 'tool-execute_sql',
			toolCallId: 'call_1',
			state: 'output-available',
			input: { sql_query: 'select status, orders from stats' },
			output: { id: 'query_a', columns: ['status', 'orders'], data: [{ status: 'shipped', orders: 120 }] },
		},
	],
} as unknown as UIMessage;

const PAGE_TURN = {
	id: 'page-turn',
	role: 'assistant',
	parts: [
		{
			type: 'tool-page_query_result',
			toolCallId: 'call_2',
			state: 'output-available',
			input: { query_id: 'query_a', offset: 1 },
			output: { id: 'query_a', columns: ['status', 'orders'], data: [] },
		},
	],
} as unknown as UIMessage;

const answer = (text: string) => ({ id: 'answer', role: 'assistant', parts: [{ type: 'text', text }] }) as UIMessage;

describe('getMessageMarkdown', () => {
	it.each([
		[
			'writes a query table out from a result of an earlier turn',
			'<query-table query_id="query_a" columns="status:Status, orders" />',
			'| Status | orders |\n| --- | --- |\n| shipped | 120 |',
		],
		[
			'names a query table whose result the chat no longer holds',
			'<query-table query_id="query_gone" title="Orders" />',
			'*Table: Orders*',
		],
	])('%s', (_, tag, expected) => {
		const message = answer(`Orders by status:\n${tag}`);

		expect(getMessageMarkdown(message, {}, [QUERY_TURN, PAGE_TURN, message])).toBe(
			`Orders by status:\n${expected}`,
		);
	});
});
