import type { TextStreamPart, ToolSet } from 'ai';
import { describe, expect, it } from 'vitest';

import type { QueryResult } from '../../src/types/tools';
import { linkQueryTablesStream } from '../../src/utils/query-table-stream';

type Part = TextStreamPart<ToolSet>;

const RESULTS = new Map<string, QueryResult>([
	[
		'query_a',
		{
			columns: ['region', 'revenue'],
			data: [
				{ region: 'EMEA', revenue: 10 },
				{ region: 'APAC', revenue: 20 },
			],
		},
	],
]);
const LINKED_TAG = '<query-table query_id="query_a" />';

describe('linkQueryTablesStream', () => {
	it.each([
		[
			'followed by text',
			['Revenue:\n\n| region | rev', 'enue |\n|---|---|\n| EMEA | 10 |\n| APAC | 20 |\n\nEMEA', ' trails.'],
		],
		['ending the answer', ['Revenue:\n\n| region | revenue |\n|---|---|\n', '| EMEA | 10 |\n| APAC | 20 |']],
	])('swaps a streamed table that shows a query result for its tag when %s', async (_, deltas) => {
		const text = textOf(await streamText(deltas));

		expect(text).toContain(`Revenue:\n\n${LINKED_TAG}`);
		expect(text).not.toContain('| EMEA |');
	});

	it('streams a table no result holds unchanged, once it is complete', async () => {
		const parts = await streamText(['Plan:\n\n| step | owner |\n|---|---|\n', '| 1 | Ana |\n\nDone.']);
		const deltas = parts.filter((part) => part.type === 'text-delta').map((part) => part.text);

		expect(deltas).toEqual(['Plan:\n\n', '| step | owner |\n|---|---|\n| 1 | Ana |\n\nDone.']);
	});

	it('leaves a table inside a code fence as written, even split across deltas', async () => {
		const example = '```md\n| region | revenue |\n|---|---|\n| EMEA | 10 |\n| APAC | 20 |\n```';
		const text = textOf(await streamText(['Example:\n`', example.slice(1, 30), example.slice(30), '\nDone.']));

		expect(text).toBe(`Example:\n${example}\nDone.`);
	});

	it('passes text without tables through as it streams', async () => {
		const deltas = ['EMEA grew ', 'by 12%.\n', 'APAC was flat.'];
		const parts = await streamText(deltas);

		expect(parts.filter((part) => part.type === 'text-delta').map((part) => part.text)).toEqual(deltas);
	});
});

async function streamText(deltas: string[]): Promise<Part[]> {
	const input: Part[] = [
		{ type: 'text-start', id: 'text-1' },
		...deltas.map((text): Part => ({ type: 'text-delta', id: 'text-1', text })),
		{ type: 'text-end', id: 'text-1' },
	];
	const transform = linkQueryTablesStream<ToolSet>(RESULTS)({ tools: {}, stopStream: () => {} });
	const output: Part[] = [];
	for await (const part of ReadableStream.from(input).pipeThrough(transform)) {
		output.push(part);
	}
	return output;
}

function textOf(parts: Part[]): string {
	return parts.map((part) => (part.type === 'text-delta' ? part.text : '')).join('');
}
