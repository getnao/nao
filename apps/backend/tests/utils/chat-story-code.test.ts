import { describe, expect, it } from 'vitest';

import type { UIMessage } from '../../src/types/chat';
import { buildChatStoryCode } from '../../src/utils/chat-story-code';

const PAGE_IMAGE = 'data:image/png;base64,iVBORw0KGgo=';

describe('buildChatStoryCode inline pages', () => {
	it.each([
		{ images: new Map([['page-call', PAGE_IMAGE]]), expected: `Before\n\n![Issues 2026](${PAGE_IMAGE})\n\nAfter` },
		{ images: new Map<string, string>(), expected: 'Before\n\nAfter' },
	])('places the image of a page where it was shown, or leaves the page out', ({ images, expected }) => {
		const code = buildChatStoryCode([pageMessage()], { title: 'Issues' }, { pageImages: images });

		expect(code.split('**nao**\n\n')[1]).toBe(expected);
	});
});

describe('buildChatStoryCode tables', () => {
	it('keeps edited column order and labels in chat exports', () => {
		const code = buildChatStoryCode([tableMessage()], { title: 'Customers' });

		expect(code).toContain(
			`<table query_id="query-1" title="Customers" columns="revenue, customer_id" column_labels='{"revenue":"Revenue","customer_id":"Customer ID"}' />`,
		);
	});
});

function tableMessage(): UIMessage {
	return {
		id: 'message-1',
		role: 'assistant',
		parts: [
			{
				type: 'tool-display_chart',
				toolCallId: 'table-call',
				state: 'output-available',
				input: {
					query_id: 'query-1',
					chart_type: 'table',
					title: 'Customers',
					columns: [
						{ key: 'revenue', label: 'Revenue' },
						{ key: 'customer_id', label: 'Customer ID' },
					],
				},
				output: { success: true },
			},
		],
	} as UIMessage;
}

function pageMessage(): UIMessage {
	return {
		id: 'message-1',
		role: 'assistant',
		parts: [
			{ type: 'text', text: 'Before' },
			{
				type: 'tool-page_render',
				toolCallId: 'page-call',
				state: 'output-available',
				input: { title: 'Issues [2026]', preview_id: 'preview-1' },
				output: { _version: '1', errors: [] },
			},
			{ type: 'text', text: 'After' },
		],
	} as UIMessage;
}
