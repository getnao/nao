import { executeSql } from '@nao/shared/tools';
import type { InferUIMessageChunk } from 'ai';
import { describe, expect, it } from 'vitest';

import type { UIMessage } from '../../src/types/chat';
import {
	QUERY_RESULT_PREVIEW_ROWS,
	toChatPreview,
	toQueryPartColumns,
	toQueryResultPreview,
	withQueryResultPreviewsInStream,
} from '../../src/utils/query-result-preview';

type UIMessageChunk = InferUIMessageChunk<UIMessage>;

describe('withQueryResultPreviewsInStream', () => {
	it('keeps only the first rows of a large query result', async () => {
		const output = queryOutput(QUERY_RESULT_PREVIEW_ROWS * 3);

		const chunks = await readAll(
			withQueryResultPreviewsInStream(
				streamOf([
					{ type: 'tool-input-start', toolCallId: 'call-1', toolName: 'execute_sql' },
					{ type: 'tool-output-available', toolCallId: 'call-1', output },
				]),
			),
		);

		expect(chunks[1]).toEqual({
			type: 'tool-output-available',
			toolCallId: 'call-1',
			output: { ...output, data: output.data.slice(0, QUERY_RESULT_PREVIEW_ROWS), is_preview: true },
		});
	});

	it('leaves small query results and other tools untouched', async () => {
		const smallOutput = queryOutput(QUERY_RESULT_PREVIEW_ROWS);
		const otherToolOutput = queryOutput(QUERY_RESULT_PREVIEW_ROWS * 3);
		const input: UIMessageChunk[] = [
			{ type: 'tool-input-start', toolCallId: 'call-1', toolName: 'execute_semantic_query' },
			{ type: 'tool-output-available', toolCallId: 'call-1', output: smallOutput },
			{ type: 'tool-input-start', toolCallId: 'call-2', toolName: 'page_query_result' },
			{ type: 'tool-output-available', toolCallId: 'call-2', output: otherToolOutput },
		];

		expect(await readAll(withQueryResultPreviewsInStream(streamOf(input)))).toEqual(input);
	});
});

describe('toChatPreview', () => {
	it('keeps only the first rows of large query results in the messages', () => {
		const output = queryOutput(QUERY_RESULT_PREVIEW_ROWS + 1);
		const chat = {
			messages: [
				{
					id: 'message-1',
					role: 'assistant',
					parts: [
						{ type: 'text', text: 'Here are the orders' },
						{
							type: 'tool-execute_sql',
							toolCallId: 'call-1',
							state: 'output-available',
							input: { sql_query: 'select 1' },
							output,
						},
					],
				},
			],
		} as unknown as { messages: UIMessage[] };

		const [textPart, queryPart] = toChatPreview(chat).messages[0].parts;

		expect(textPart).toEqual({ type: 'text', text: 'Here are the orders' });
		expect(queryPart).toMatchObject({ output: { row_count: QUERY_RESULT_PREVIEW_ROWS + 1, is_preview: true } });
		expect((queryPart as { output: { data: unknown[] } }).output.data).toHaveLength(QUERY_RESULT_PREVIEW_ROWS);
		expect(chat.messages[0].parts[1]).toMatchObject({
			output: { data: queryOutput(QUERY_RESULT_PREVIEW_ROWS + 1).data },
		});
	});

	it('drops provider metadata except the progress-update flag', () => {
		const signature = { anthropic: { signature: 'encrypted-reasoning' } };
		const chat = {
			messages: [
				{
					id: 'message-1',
					role: 'assistant',
					parts: [
						{ type: 'reasoning', text: 'Thinking', providerMetadata: signature },
						{
							type: 'reasoning',
							text: 'Looking at orders',
							providerMetadata: { anthropic: { ...signature.anthropic, progressUpdate: true } },
						},
						{
							type: 'tool-read',
							toolCallId: 'call-1',
							state: 'output-available',
							input: { file_path: 'a.md' },
							output: {},
							callProviderMetadata: signature,
						},
					],
				},
			],
		} as unknown as { messages: UIMessage[] };

		const [reasoning, progressUpdate, toolCall] = toChatPreview(chat).messages[0].parts;

		expect(reasoning).toEqual({ type: 'reasoning', text: 'Thinking' });
		expect(progressUpdate).toEqual({
			type: 'reasoning',
			text: 'Looking at orders',
			providerMetadata: { anthropic: { progressUpdate: true } },
		});
		expect(toolCall).not.toHaveProperty('callProviderMetadata');
	});
});

describe('toQueryPartColumns', () => {
	const largeOutput = queryOutput(QUERY_RESULT_PREVIEW_ROWS + 1);

	it.each([
		{
			toolName: 'execute_sql',
			output: largeOutput,
			expected: { queryId: 'query_abc', toolOutputPreview: toQueryResultPreview(largeOutput) },
		},
		{
			toolName: 'execute_semantic_query',
			output: queryOutput(QUERY_RESULT_PREVIEW_ROWS),
			expected: { queryId: 'query_abc', toolOutputPreview: null },
		},
		{ toolName: 'page_query_result', output: largeOutput, expected: { queryId: null, toolOutputPreview: null } },
		{ toolName: 'execute_sql', output: undefined, expected: { queryId: null, toolOutputPreview: null } },
	])('stores the query id and preview of a $toolName output', ({ toolName, output, expected }) => {
		expect(toQueryPartColumns(toolName, output)).toEqual(expected);
	});

	it('keeps full-result sums and invalid counts but not their positions in the preview', () => {
		const output = executeSql.OutputSchema.parse({
			...largeOutput,
			data: [...largeOutput.data.slice(0, QUERY_RESULT_PREVIEW_ROWS), { id: null }],
			non_finite_value_counts: [['id', 1]],
			non_finite_row_indexes: [['id', [QUERY_RESULT_PREVIEW_ROWS]]],
			exact_column_sums: [['id', '9007199254740993']],
		});
		const { toolOutputPreview } = toQueryPartColumns('execute_sql', output);

		expect(output.non_finite_row_indexes).toEqual([['id', [QUERY_RESULT_PREVIEW_ROWS]]]);
		expect(toolOutputPreview).toMatchObject({
			is_preview: true,
			row_count: QUERY_RESULT_PREVIEW_ROWS + 1,
			non_finite_value_counts: [['id', 1]],
			exact_column_sums: [['id', '9007199254740993']],
			data: largeOutput.data.slice(0, QUERY_RESULT_PREVIEW_ROWS),
		});
		expect(toolOutputPreview).not.toHaveProperty('non_finite_row_indexes');
	});
});

function queryOutput(rowCount: number) {
	const data = Array.from({ length: rowCount }, (_, index) => ({ id: index }));
	return { _version: '1' as const, data, row_count: rowCount, columns: ['id'], id: 'query_abc' };
}

function streamOf(chunks: UIMessageChunk[]): ReadableStream<UIMessageChunk> {
	return new ReadableStream({
		start(controller) {
			chunks.forEach((chunk) => controller.enqueue(chunk));
			controller.close();
		},
	});
}

async function readAll(stream: ReadableStream<UIMessageChunk>): Promise<UIMessageChunk[]> {
	const chunks: UIMessageChunk[] = [];
	for await (const chunk of stream) {
		chunks.push(chunk);
	}
	return chunks;
}
