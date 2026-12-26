import { describe, expect, it } from 'vitest';

import {
	balanceSlackStreamingCodeFence,
	buildSlackCardNotificationText,
	buildSlackTableBlocks,
	chunkSlackText,
	countHiddenTableNotices,
	createCompletionCard,
	createMapLinkCard,
	createSlackDataTable,
	createSlackTableRenderState,
	createStopButtonActions,
	createStopButtonCard,
	createTelegramCompletionCard,
	createTelegramMapLinkCard,
	createTextBlocks,
	createWhatsappMapLink,
	isRecoverableSlackPayloadError,
	SLACK_SECTION_TEXT_MAX_CHARS,
	toSlackBlocks,
} from '../../src/utils/messaging-provider';

type AnyBlock = { type: string; [key: string]: unknown };

function tableChild(blocks: ReturnType<typeof createTextBlocks>) {
	return blocks.find((block) => block.type === 'table') as
		| { type: 'table'; headers: string[]; rows: string[][] }
		| undefined;
}

function textContents(blocks: ReturnType<typeof createTextBlocks>): string[] {
	return blocks
		.filter((block): block is Extract<(typeof blocks)[number], { type: 'text' }> => block.type === 'text')
		.map((block) => block.content);
}

function reconstructChunkedText(chunks: string[]): string {
	return chunks
		.map((chunk, index) => {
			let sourceChunk = chunk;
			if (index > 0 && chunks[index - 1].endsWith('\n```') && sourceChunk.startsWith('```\n')) {
				sourceChunk = sourceChunk.slice(4);
			}
			if (index < chunks.length - 1 && sourceChunk.endsWith('\n```') && chunks[index + 1].startsWith('```\n')) {
				sourceChunk = sourceChunk.slice(0, -4);
			}
			return sourceChunk;
		})
		.join('');
}

function omittedTableNotice(tableNumber: number): string {
	return `\u00a0\u00a0\u00a0\u00a0*[ Table ${tableNumber} ]*`;
}

function singleValueTable(header: string): string {
	return `| ${header} |\n|---|\n| value |`;
}

function tripleBacktickCount(text: string): number {
	return text.split('\n').filter((line) => line.trimStart().startsWith('```')).length;
}

describe('createTextBlocks', () => {
	it('returns a single text block when there is no table', () => {
		const blocks = createTextBlocks('Just a plain answer with **bold**.');
		expect(blocks).toHaveLength(1);
		expect(blocks[0]).toMatchObject({ type: 'text', content: 'Just a plain answer with *bold*.' });
	});

	it('splits oversized text into Slack-safe sections', () => {
		const blocks = createTextBlocks('x'.repeat(5000));

		expect(blocks.length).toBeGreaterThan(1);
		expect(blocks.every((block) => block.type === 'text')).toBe(true);
		expect(
			blocks.every((block) => block.type !== 'text' || block.content.length <= SLACK_SECTION_TEXT_MAX_CHARS),
		).toBe(true);
	});

	it('keeps a long fenced SQL block balanced across Slack sections', () => {
		const sqlLines = Array.from(
			{ length: 240 },
			(_, index) => `    SELECT ${index} AS row_${index}, '${'value '.repeat(8)}' AS description;`,
		);
		const source = ['Before the query.', '', '```sql', ...sqlLines, '```', '', 'After the query.'].join('\n');
		const chunks = textContents(createTextBlocks(source));
		const codeChunks = chunks.filter((chunk) => chunk.includes('```'));

		expect(chunks.length).toBeGreaterThanOrEqual(3);
		expect(chunks.every((chunk) => chunk.length <= SLACK_SECTION_TEXT_MAX_CHARS)).toBe(true);
		expect(codeChunks.every((chunk) => tripleBacktickCount(chunk) % 2 === 0)).toBe(true);
		expect(codeChunks[0]).toContain('```sql');
		expect(codeChunks.slice(1).every((chunk) => chunk.startsWith('```\n'))).toBe(true);
		expect(codeChunks.slice(1).every((chunk) => !chunk.startsWith('```sql'))).toBe(true);
		expect(codeChunks.slice(1, -1).every((chunk) => chunk.endsWith('\n```'))).toBe(true);
		expect(codeChunks.at(-1)).toContain(`${sqlLines.at(-1)}\n\`\`\``);
		expect(reconstructChunkedText(chunks)).toBe(source);
	});

	it('balances multiple fenced blocks without changing their content', () => {
		const firstCode = Array.from({ length: 100 }, (_, index) => `    first_${index} = ${index}`).join('\n');
		const secondCode = Array.from({ length: 100 }, (_, index) => `  second_${index} = ${index}`).join('\n');
		const source = [
			'First block:',
			'```python',
			firstCode,
			'```',
			'Between blocks.',
			'```sql',
			secondCode,
			'```',
			'Done.',
		].join('\n');
		const chunks = chunkSlackText(source, 500);

		expect(chunks.every((chunk) => chunk.length <= 500)).toBe(true);
		expect(
			chunks.filter((chunk) => chunk.includes('```')).every((chunk) => tripleBacktickCount(chunk) % 2 === 0),
		).toBe(true);
		expect(reconstructChunkedText(chunks)).toBe(source);
		expect(reconstructChunkedText(chunks)).toContain('Between blocks.');
	});

	it('temporarily closes an incomplete streaming fence without changing completed text', () => {
		const incomplete = 'Before\n```sql\nSELECT **value**';
		const updated = `${incomplete}\nFROM source`;
		const completed = `${incomplete}\n\`\`\``;
		const incompleteBlocks = textContents(createTextBlocks(incomplete, { balanceIncompleteCodeFence: true }));
		const updatedBlocks = textContents(createTextBlocks(updated, { balanceIncompleteCodeFence: true }));
		const completedBlocks = textContents(createTextBlocks(completed, { balanceIncompleteCodeFence: true }));

		expect(incomplete).toBe('Before\n```sql\nSELECT **value**');
		expect(incompleteBlocks).toEqual([`${incomplete}\n\`\`\``]);
		expect(updatedBlocks).toEqual([`${updated}\n\`\`\``]);
		expect(tripleBacktickCount(incompleteBlocks[0])).toBe(2);
		expect(completedBlocks).toEqual([completed]);
		expect(tripleBacktickCount(completedBlocks[0])).toBe(2);
		expect(balanceSlackStreamingCodeFence(completed)).toBe(completed);
	});

	it('balances an incomplete final fence only for a stopped stream', () => {
		const incomplete = 'Before\n```sql\nSELECT **value**';
		const renderFinal = (stopRequested: boolean) =>
			textContents(createTextBlocks(incomplete, { balanceIncompleteCodeFence: stopRequested }));

		expect(renderFinal(false)).toEqual(['Before\n```sql\nSELECT *value*']);
		expect(renderFinal(true)).toEqual([`${incomplete}\n\`\`\``]);
		expect(incomplete).toBe('Before\n```sql\nSELECT **value**');
	});

	it('keeps long incomplete streaming code balanced within Slack limits', () => {
		const incomplete = `\`\`\`sql\n${Array.from(
			{ length: 200 },
			(_, index) => `    SELECT ${index} AS value;`,
		).join('\n')}`;
		const chunks = textContents(createTextBlocks(incomplete, { balanceIncompleteCodeFence: true }));

		expect(chunks.length).toBeGreaterThan(1);
		expect(chunks.every((chunk) => chunk.length <= SLACK_SECTION_TEXT_MAX_CHARS)).toBe(true);
		expect(chunks.every((chunk) => tripleBacktickCount(chunk) % 2 === 0)).toBe(true);
		expect(chunks.at(-1)?.endsWith('\n```')).toBe(true);
	});

	it('splits a markdown table into a Table element with text around it', () => {
		const text = [
			'Here is your table:',
			'',
			'| Column A | Column B |',
			'|----------|----------|',
			'| Hello | World |',
			'| Foo | Bar |',
			'',
			'Let me know!',
		].join('\n');

		const blocks = createTextBlocks(text);

		expect(blocks.map((block) => block.type)).toEqual(['text', 'table', 'text']);
		expect(tableChild(blocks)).toMatchObject({
			type: 'table',
			headers: ['Column A', 'Column B'],
			rows: [
				['Hello', 'World'],
				['Foo', 'Bar'],
			],
		});
		expect(blocks[0]).toMatchObject({ content: 'Here is your table:' });
		expect(blocks[2]).toMatchObject({ content: 'Let me know!' });
	});

	it('handles tables without outer pipes and alignment markers', () => {
		const text = ['Revenue | Region', ':---|---:', 'Hello | World'].join('\n');
		const table = tableChild(createTextBlocks(text));
		expect(table).toMatchObject({
			type: 'table',
			headers: ['Revenue', 'Region'],
			rows: [['Hello', 'World']],
		});
	});

	it('strips inline markdown and links inside table cells', () => {
		const text = ['| Name | Link |', '|------|------|', '| **Bob** | [docs](https://x.dev) |'].join('\n');
		const table = tableChild(createTextBlocks(text));
		expect(table?.rows).toEqual([['Bob', 'docs']]);
	});

	it('pads and truncates rows to match the header column count', () => {
		const text = ['| A | B | C |', '|---|---|---|', '| 1 | 2 |', '| 1 | 2 | 3 | 4 |'].join('\n');
		const table = tableChild(createTextBlocks(text));
		expect(table?.rows).toEqual([
			['1', '2', '-'],
			['1', '2', '3'],
		]);
	});

	it('never sends an empty cell to Slack', () => {
		const text = ['| region | count | note |', '|---|---|---|', '| EU | 3 |', '| US |  | x |', '| | | |'].join(
			'\n',
		);
		const table = tableChild(createTextBlocks(text));
		expect(table?.rows).toEqual([
			['EU', '3', '-'],
			['US', '-', 'x'],
			['-', '-', '-'],
		]);
	});

	it('fills empty header cells', () => {
		const table = tableChild(createTextBlocks(['| name |  |', '|---|---|', '| a | b |'].join('\n')));
		expect(table?.headers).toEqual(['name', '-']);
	});

	it('fills the missing cell of a row that is still streaming', () => {
		const table = tableChild(createTextBlocks(['| id | name |', '|---|---|', '| 1'].join('\n')));
		expect(table?.rows).toEqual([['1', '-']]);
	});

	it('does not treat pipe tables inside fenced code blocks as tables', () => {
		const text = ['```', '| A | B |', '|---|---|', '| 1 | 2 |', '```'].join('\n');
		const blocks = createTextBlocks(text);
		expect(blocks.map((block) => block.type)).toEqual(['text']);
		expect(tableChild(blocks)).toBeUndefined();
	});

	it('keeps a mismatched fence marker as literal content inside a code block', () => {
		const text = ['```', '~~~', '| A | B |', '|---|---|', '| 1 | 2 |', '```'].join('\n');
		const blocks = createTextBlocks(text);
		expect(blocks.map((block) => block.type)).toEqual(['text']);
		expect(tableChild(blocks)).toBeUndefined();
	});

	it('parses a real table that follows a closed code block', () => {
		const text = ['```', 'code', '```', '', '| A | B |', '|---|---|', '| 1 | 2 |'].join('\n');
		const table = tableChild(createTextBlocks(text));
		expect(table).toMatchObject({
			type: 'table',
			headers: ['A', 'B'],
			rows: [['1', '2']],
		});
	});

	it('clamps an oversized cell so it cannot blow Slack table limits', () => {
		const long = 'x'.repeat(500);
		const text = ['| Name | Value |', '|------|-------|', `| row | ${long} |`].join('\n');
		const cell = tableChild(createTextBlocks(text))?.rows[0][1] ?? '';
		expect(cell.length).toBe(300);
		expect(cell.endsWith('…')).toBe(true);
	});

	it("caps table data at 99 rows so Slack's header-inclusive total stays at 100", () => {
		const rows = Array.from({ length: 150 }, (_, i) => `| ${i} |`);
		const blocks = createTextBlocks(['| N |', '|---|', ...rows].join('\n'));
		expect(tableChild(blocks)?.rows).toHaveLength(99);
		expect(blocks[1]).toMatchObject({
			type: 'text',
			content: '_…51 more rows, open in nao_',
			style: 'muted',
		});
	});

	it('shows a muted note by default when rows exceed the total-character budget', () => {
		const cell = 'y'.repeat(200);
		const rows = Array.from({ length: 60 }, () => `| ${cell} | ${cell} |`);
		const blocks = createTextBlocks(['| A | B |', '|---|---|', ...rows].join('\n'));
		const table = tableChild(blocks);
		expect(table).toBeDefined();
		expect(table!.rows.length).toBeLessThan(60);

		const budget = table!.rows.reduce(
			(sum, row) => sum + row.reduce((rowSum, value) => rowSum + Math.max(value.length, 1), 0),
			table!.headers.reduce((sum, value) => sum + Math.max(value.length, 1), 0),
		);
		expect(budget).toBeLessThanOrEqual(9000);

		expect(blocks.some((block) => block.type === 'text' && String(block.content).includes('more rows'))).toBe(true);
		expect(blocks.some((block) => block.type === 'actions')).toBe(false);
	});

	it('shows a muted note by default when columns exceed Slack limits', () => {
		const headers = Array.from({ length: 25 }, (_, index) => `Column ${index + 1}`);
		const values = Array.from({ length: 25 }, (_, index) => String(index + 1));
		const blocks = createTextBlocks(
			[
				`| ${headers.join(' | ')} |`,
				`| ${headers.map(() => '---').join(' | ')} |`,
				`| ${values.join(' | ')} |`,
			].join('\n'),
		);

		expect(tableChild(blocks)?.headers).toHaveLength(20);
		expect(blocks[1]).toMatchObject({
			type: 'text',
			content: '_…5 more columns, open in nao_',
			style: 'muted',
		});
	});

	it('hides notices for a truncated first table and an additional table when requested', () => {
		const rows = Array.from({ length: 150 }, (_, index) => `| ${index} |`);
		const blocks = createTextBlocks(['| N |', '|---|', ...rows, '', singleValueTable('Another')].join('\n'), {
			truncation: { kind: 'hidden' },
		});

		expect(blocks.map((block) => block.type)).toEqual(['table']);
	});

	it('renders only the first table and notes that another table is omitted', () => {
		const cell = 'z'.repeat(200);
		const firstRows = Array.from({ length: 15 }, () => `| ${cell} | ${cell} |`);
		const secondRows = Array.from({ length: 30 }, () => `| ${cell} | ${cell} |`);
		const text = [
			'| First | Value |',
			'|---|---|',
			...firstRows,
			'',
			'Between tables',
			'',
			'| Second | Value |',
			'|---|---|',
			...secondRows,
		].join('\n');

		const blocks = createTextBlocks(text);
		const tables = blocks.filter((block) => block.type === 'table');

		expect(tables).toHaveLength(1);
		expect(tables[0].rows).toHaveLength(15);
		expect(blocks.map((block) => block.type)).toEqual(['table', 'text', 'text']);
		expect(blocks[2]).toMatchObject({
			content: omittedTableNotice(2),
			style: 'muted',
		});
	});

	it('does not inspect a later table before replacing it with a note', () => {
		const oversizedHeaders = Array.from({ length: 20 }, (_, index) => `${index}-${'x'.repeat(300)}`);
		const blocks = createTextBlocks(
			[
				singleValueTable('First'),
				'',
				`| ${oversizedHeaders.join(' | ')} |`,
				`| ${oversizedHeaders.map(() => '---').join(' | ')} |`,
			].join('\n'),
		);

		expect(blocks.map((block) => block.type)).toEqual(['table', 'text']);
		expect(blocks[1]).toMatchObject({
			content: omittedTableNotice(2),
			style: 'muted',
		});
	});

	it('adds a linked action immediately after a truncated table and before trailing prose', () => {
		const url = 'https://nao.example/chats/chat-123';
		const headers = Array.from({ length: 25 }, (_, index) => `Column ${index + 1}`);
		const row = Array.from({ length: 25 }, (_, index) => String(index + 1));
		const rows = Array.from({ length: 150 }, () => `| ${row.join(' | ')} |`);
		const blocks = createTextBlocks(
			[
				'Here are the results.',
				'',
				`| ${headers.join(' | ')} |`,
				`| ${headers.map(() => '---').join(' | ')} |`,
				...rows,
				'',
				'Additional commentary after the table.',
			].join('\n'),
			{ truncation: { kind: 'link', url } },
		);
		const table = tableChild(blocks);
		const actions = blocks.filter((block) => block.type === 'actions');

		expect(blocks.map((block) => block.type)).toEqual(['text', 'table', 'actions', 'text']);
		expect(blocks[3]).toMatchObject({ content: 'Additional commentary after the table.' });
		expect(table?.headers).toHaveLength(20);
		expect(table?.rows[0]).toHaveLength(20);
		expect(table?.rows).toHaveLength(99);
		expect(actions).toHaveLength(1);
		expect(actions[0]).toMatchObject({
			type: 'actions',
			children: [
				{
					type: 'link-button',
					url,
					label: 'Open in nao to see full table',
				},
			],
		});
	});

	it('uses one truncation button and a placeholder for an omitted second table', () => {
		const url = 'https://nao.example/chats/chat-123';
		const firstHeaders = Array.from({ length: 21 }, (_, index) => `Column ${index + 1}`);
		const firstRow = Array.from({ length: 21 }, (_, index) => String(index + 1));
		const secondRows = Array.from({ length: 101 }, (_, index) => `| ${index + 1} |`);
		const blocks = createTextBlocks(
			[
				`| ${firstHeaders.join(' | ')} |`,
				`| ${firstHeaders.map(() => '---').join(' | ')} |`,
				`| ${firstRow.join(' | ')} |`,
				'',
				'| Value |',
				'|---|',
				...secondRows,
			].join('\n'),
			{ truncation: { kind: 'link', url } },
		);
		const actions = blocks.filter((block) => block.type === 'actions');

		expect(blocks.map((block) => block.type)).toEqual(['table', 'actions', 'text']);
		expect(blocks.filter((block) => block.type === 'table')).toHaveLength(1);
		expect(actions).toHaveLength(1);
		expect(actions[0]).toMatchObject({
			type: 'actions',
			children: [{ type: 'link-button', url, label: 'Open in nao to see full table', style: undefined }],
		});
		expect(blocks[2]).toMatchObject({
			type: 'text',
			content: omittedTableNotice(2),
			style: 'muted',
		});
	});

	it('keeps consecutive omitted tables as separately numbered placeholders', () => {
		const url = 'https://nao.example/chats/chat-123';
		const blocks = createTextBlocks(
			[singleValueTable('First'), '', singleValueTable('Second'), '', singleValueTable('Third')].join('\n'),
			{ truncation: { kind: 'link', url } },
		);

		expect(blocks.map((block) => block.type)).toEqual(['table', 'text', 'text']);
		expect(blocks[1]).toMatchObject({
			content: omittedTableNotice(2),
			style: 'muted',
		});
		expect(blocks[2]).toMatchObject({
			content: omittedTableNotice(3),
			style: 'muted',
		});
	});

	it('keeps numbered placeholders in position around prose', () => {
		const url = 'https://nao.example/chats/chat-123';
		const blocks = createTextBlocks(
			[
				singleValueTable('First'),
				'',
				singleValueTable('Second'),
				'',
				'Between the additional tables.',
				'',
				singleValueTable('Third'),
			].join('\n'),
			{ truncation: { kind: 'link', url } },
		);

		expect(blocks.map((block) => block.type)).toEqual(['table', 'text', 'text', 'text']);
		expect(blocks[1]).toMatchObject({
			content: omittedTableNotice(2),
			style: 'muted',
		});
		expect(blocks[2]).toMatchObject({ content: 'Between the additional tables.' });
		expect(blocks[3]).toMatchObject({
			content: omittedTableNotice(3),
			style: 'muted',
		});
	});

	it('shares native table selection and hidden table counting across calls', () => {
		const tableState = createSlackTableRenderState();
		const firstBlocks = createTextBlocks(singleValueTable('First'), { tableState });
		const secondBlocks = createTextBlocks(singleValueTable('Second'), { tableState });

		expect(firstBlocks.map((block) => block.type)).toEqual(['table']);
		expect(secondBlocks.map((block) => block.type)).toEqual(['text']);
		expect(secondBlocks[0]).toMatchObject({
			content: omittedTableNotice(2),
			style: 'muted',
		});
		expect(countHiddenTableNotices([...firstBlocks, ...secondBlocks])).toBe(1);
	});

	it('restores a table-only hidden run when rendering the final message', () => {
		const firstTable = singleValueTable('First');
		const secondTable = singleValueTable('Second');
		const streamingTableState = createSlackTableRenderState();

		createTextBlocks(firstTable, {
			truncation: { kind: 'hidden' },
			tableState: streamingTableState,
		});
		const streamingBlocks = createTextBlocks(secondTable, {
			truncation: { kind: 'hidden' },
			tableState: streamingTableState,
		});

		expect(streamingBlocks).toEqual([]);
		expect(streamingTableState.tableNumber).toBe(2);

		const finalTableState = createSlackTableRenderState();
		const finalBlocks = [
			...createTextBlocks(firstTable, {
				truncation: { kind: 'link', url: 'https://nao.example' },
				tableState: finalTableState,
			}),
			...createTextBlocks(secondTable, {
				truncation: { kind: 'link', url: 'https://nao.example' },
				tableState: finalTableState,
			}),
		];

		expect(finalBlocks.map((block) => block.type)).toEqual(['table', 'text']);
		expect(finalBlocks[1]).toMatchObject({
			content: omittedTableNotice(2),
			style: 'muted',
		});
		expect(countHiddenTableNotices(finalBlocks)).toBe(1);
	});

	it('continues hidden table numbering across calls', () => {
		const tableState = createSlackTableRenderState();
		createTextBlocks(singleValueTable('First'), { tableState });
		const secondBlocks = createTextBlocks(singleValueTable('Second'), { tableState });
		const thirdBlocks = createTextBlocks(singleValueTable('Third'), { tableState });

		expect(secondBlocks[0]).toMatchObject({
			content: omittedTableNotice(2),
		});
		expect(thirdBlocks[0]).toMatchObject({
			content: omittedTableNotice(3),
		});
	});

	it('shares the table character budget across calls', () => {
		const tableState = createSlackTableRenderState();
		const cell = 'x'.repeat(80);
		const rows = Array.from({ length: 50 }, () => `| ${cell} | ${cell} |`);
		const firstBlocks = createTextBlocks(['| A | B |', '|---|---|', ...rows].join('\n'), { tableState });
		const secondBlocks = createTextBlocks(singleValueTable('Second'), { tableState });

		expect(tableState.remainingTableChars).toBeLessThan(1000);
		expect(firstBlocks.filter((block) => block.type === 'table')).toHaveLength(1);
		expect(secondBlocks.filter((block) => block.type === 'table')).toHaveLength(0);
		expect(secondBlocks[0]).toMatchObject({
			content: omittedTableNotice(2),
		});
	});

	it('uses independent table state when none is provided', () => {
		const firstBlocks = createTextBlocks(singleValueTable('First'));
		const secondBlocks = createTextBlocks(singleValueTable('Second'));

		expect(firstBlocks.filter((block) => block.type === 'table')).toHaveLength(1);
		expect(secondBlocks.filter((block) => block.type === 'table')).toHaveLength(1);
	});
});

describe('createSlackDataTable', () => {
	it('preserves Markdown punctuation in query column names and values', () => {
		const blocks = createSlackDataTable(
			'Literal values',
			[
				{
					'*metric*': 'a*b*c',
					link: '[label](https://example.com)',
					underscore: '_literal_',
					pipe: 'a|b',
					code: '`value`',
				},
			],
			'https://nao.example.com/chat-1',
		);

		expect(tableChild(blocks)).toMatchObject({
			headers: ['*metric*', 'link', 'underscore', 'pipe', 'code'],
			rows: [['a*b*c', '[label](https://example.com)', '_literal_', 'a|b', '`value`']],
		});
	});

	it.each([
		['no rows', []],
		['a row with no columns', [{}]],
	])('returns the empty fallback for %s', (_name, rows) => {
		const blocks = createSlackDataTable('Empty results', rows, 'https://nao.example.com/chat-1');

		expect(tableChild(blocks)).toBeUndefined();
		expect(textContents(blocks)).toEqual(['*Empty results*\n\n_No tabular data returned._']);
	});

	it('links to the full table when Slack limits omit rows', () => {
		const chatUrl = 'https://nao.example.com/chat-1';
		const blocks = createSlackDataTable(
			'Long results',
			Array.from({ length: 100 }, (_, index) => ({ value: index })),
			chatUrl,
		);

		expect(tableChild(blocks)?.rows).toHaveLength(99);
		expect(blocks.at(-1)).toMatchObject({
			type: 'actions',
			children: [{ type: 'link-button', url: chatUrl, label: 'Open in nao to see full table' }],
		});
	});

	it('does not read cells outside Slack row and column limits', () => {
		const firstRow = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`column_${index}`, index]));
		Object.defineProperty(firstRow, 'unused_column', {
			enumerable: true,
			get: () => {
				throw new Error('Unused column was read');
			},
		});
		const unusedRow = {};
		Object.defineProperty(unusedRow, 'column_0', {
			enumerable: true,
			get: () => {
				throw new Error('Unused row was read');
			},
		});
		const rows = [firstRow, ...Array.from({ length: 98 }, () => ({ column_0: 1 })), unusedRow];

		const blocks = createSlackDataTable('Results', rows, 'https://nao.example.com/chat-1');

		expect(tableChild(blocks)?.headers).toHaveLength(20);
		expect(tableChild(blocks)?.rows).toHaveLength(99);
	});
});

describe('countHiddenTableNotices', () => {
	it('counts omitted table placeholders in rendered children', () => {
		const children = createTextBlocks(
			[singleValueTable('First'), '', singleValueTable('Second'), '', singleValueTable('Third')].join('\n'),
		);

		expect(countHiddenTableNotices(children)).toBe(2);
	});

	it('returns zero when no tables are omitted', () => {
		expect(countHiddenTableNotices(createTextBlocks('No omitted tables.'))).toBe(0);
		expect(countHiddenTableNotices(createTextBlocks('| Only | table |\n|---|---|\n| one | value |'))).toBe(0);
	});
});

describe('createCompletionCard', () => {
	it.each([
		[0, 'Open in nao'],
		[1, 'Open the other table in nao'],
		[3, 'Open the other 3 tables in nao'],
	])('labels the link for %i hidden tables', (hiddenTables, label) => {
		const card = createCompletionCard('https://nao.example/chats/chat-123', { hiddenTables });

		expect(card.children[0]).toMatchObject({
			type: 'actions',
			children: [
				{ type: 'link-button', label },
				{ type: 'button', id: 'feedback_positive' },
				{ type: 'button', id: 'feedback_negative' },
			],
		});
		const actions = card.children[0];
		if (actions.type !== 'actions') {
			throw new Error('Expected completion card actions');
		}
		if (hiddenTables === 0) {
			expect('style' in actions.children[0] ? actions.children[0].style : undefined).toBeUndefined();
		} else {
			expect(actions.children[0]).toHaveProperty('style', 'primary');
		}
	});

	it.each([
		[0, 'Open in Fibi'],
		[1, 'Open the other table in Fibi'],
		[3, 'Open the other 3 tables in Fibi'],
	])('uses the white-label app name for %i hidden tables', (hiddenTables, label) => {
		const card = createCompletionCard('https://nao.example/chats/chat-123', { hiddenTables, appName: 'Fibi' });

		expect(card.children[0]).toMatchObject({
			type: 'actions',
			children: [
				{ type: 'link-button', label },
				{ type: 'button', id: 'feedback_positive' },
				{ type: 'button', id: 'feedback_negative' },
			],
		});
	});
});

describe('white-label app name', () => {
	it('labels the full-table link with the app name', () => {
		const url = 'https://nao.example/chats/chat-123';
		const rows = Array.from({ length: 150 }, (_, index) => `| row-${index} | value |`);
		const children = createTextBlocks(['| Name | Value |', '|---|---|', ...rows].join('\n'), {
			truncation: { kind: 'link', url },
			appName: 'Fibi',
		});

		expect(children.at(-1)).toMatchObject({
			type: 'actions',
			children: [{ type: 'link-button', url, label: 'Open in Fibi to see full table' }],
		});
	});

	it('mentions the app name in the omitted-rows note', () => {
		const rows = Array.from({ length: 150 }, (_, index) => `| row-${index} | value |`);
		const children = createTextBlocks(['| Name | Value |', '|---|---|', ...rows].join('\n'), { appName: 'Fibi' });

		expect(children.at(-1)).toMatchObject({ type: 'text', content: '_…51 more rows, open in Fibi_' });
	});

	it('uses the app name in Slack notification text', () => {
		const tableChildren = createTextBlocks(['| Name | Value |', '|---|---|', '| Alpha | 123 |'].join('\n'));
		expect(buildSlackCardNotificationText(tableChildren, 'Fibi')).toBe(
			'Results table (open in Fibi for full data)',
		);

		const actionsChildren = createCompletionCard('https://nao.example/chats/chat-123', {
			appName: 'Fibi',
		}).children;
		expect(buildSlackCardNotificationText(actionsChildren, 'Fibi')).toBe('Fibi answer');
	});

	it('uses the app name in map link cards', () => {
		const url = 'https://nao.example/chats/chat-123';

		expect(createMapLinkCard('Stores', url, 'Fibi')[1]).toMatchObject({
			type: 'actions',
			children: [{ type: 'link-button', url, label: 'View interactive map in Fibi' }],
		});
		expect(createTelegramMapLinkCard('Stores', url, 'Fibi')[1]).toMatchObject({
			type: 'actions',
			children: [{ type: 'link-button', url, label: 'View interactive map in Fibi' }],
		});
		expect(createWhatsappMapLink('Stores', url, 'Fibi')).toBe(`🗺️ Stores\nView interactive map in Fibi: ${url}`);
	});

	it('uses the app name in the Telegram completion card', () => {
		const card = createTelegramCompletionCard('https://nao.example/chats/chat-123', { appName: 'Fibi' });

		expect(card.children[1]).toMatchObject({
			type: 'actions',
			children: [
				{ type: 'link-button', label: 'Open in Fibi' },
				{ type: 'button', id: 'feedback_positive' },
				{ type: 'button', id: 'feedback_negative' },
			],
		});
	});
});

describe('Slack payload safety', () => {
	it('builds non-empty notification text for table-only cards', () => {
		const children = createTextBlocks(['| Name | Value |', '|---|---|', '| Alpha | 123 |'].join('\n'));

		const text = buildSlackCardNotificationText(children);

		expect(text).toBe('Results table (open in nao for full data)');
	});

	it('keeps table notification text short without dumping table rows', () => {
		const rows = Array.from({ length: 100 }, (_, index) => `| secret-row-${index} | ${'x'.repeat(200)} |`);
		const children = createTextBlocks(
			['Here are the results.', '| Name | Value |', '|---|---|', ...rows].join('\n'),
		);

		const text = buildSlackCardNotificationText(children);

		expect(text).toContain('Here are the results.');
		expect(text).toContain('Results table (open in nao for full data)');
		expect(text).not.toContain('secret-row-99');
		expect(text.length).toBeLessThanOrEqual(1000);
	});

	it('builds non-empty notification text for actions-only cards', () => {
		const text = buildSlackCardNotificationText(
			createCompletionCard('https://nao.example/chats/chat-123').children,
		);

		expect(text).toBe('nao answer');
	});

	it('renders the stop button without placeholder text', () => {
		const card = createStopButtonCard();

		expect(card.children).toHaveLength(1);
		expect(card.children[0]).toMatchObject({
			type: 'actions',
			children: [{ id: 'stop_generation' }],
		});
	});

	it('splits oversized replies into safe Slack chunks', () => {
		const chunks = chunkSlackText('A long answer '.repeat(400), SLACK_SECTION_TEXT_MAX_CHARS);

		expect(chunks.length).toBeGreaterThan(1);
		expect(chunks.every((chunk) => chunk.length <= SLACK_SECTION_TEXT_MAX_CHARS)).toBe(true);
		expect(chunks.every((chunk) => chunk.length > 0)).toBe(true);
	});

	it('keeps the established prose splitting behavior', () => {
		expect(chunkSlackText('alpha beta gamma delta', 12)).toEqual(['alpha beta', 'gamma delta']);
	});

	it('reserves room for continuation fences near the chunk limit', () => {
		const source = `\`\`\`sql\n${'x'.repeat(100)}\n\`\`\``;
		const chunks = chunkSlackText(source, 30);

		expect(chunks.length).toBeGreaterThanOrEqual(4);
		expect(chunks.every((chunk) => chunk.length <= 30)).toBe(true);
		expect(chunks.every((chunk) => tripleBacktickCount(chunk) % 2 === 0)).toBe(true);
		expect(chunks.slice(1, -1).every((chunk) => chunk.startsWith('```\n') && chunk.endsWith('\n```'))).toBe(true);
		expect(reconstructChunkedText(chunks)).toBe(source);
	});

	it('preserves indentation after fenced code splits', () => {
		const codeLines = Array.from({ length: 30 }, (_, index) => `    indented_${index} = ${index}`);
		const source = ['```python', ...codeLines, '```'].join('\n');
		const chunks = chunkSlackText(source, 100);

		expect(chunks.length).toBeGreaterThan(2);
		expect(chunks.slice(1).some((chunk) => chunk.startsWith('```\n    indented_'))).toBe(true);
		expect(reconstructChunkedText(chunks)).toBe(source);
	});

	it.each([
		{ maxChars: 40, prefixLength: 18, indentationLength: 20 },
		{ maxChars: SLACK_SECTION_TEXT_MAX_CHARS, prefixLength: 1448, indentationLength: 1449 },
	])('keeps an opening fence marker intact at a $maxChars-character boundary', (example) => {
		const openingMarker = `${'\t'.repeat(example.indentationLength)}\`\`\`sql`;
		const source = ['p'.repeat(example.prefixLength), openingMarker, 'SELECT 1;', '```', 'Done.'].join('\n');
		const chunks = chunkSlackText(source, example.maxChars);

		expect(chunks.every((chunk) => chunk.length <= example.maxChars)).toBe(true);
		expect(chunks.some((chunk) => chunk.includes(openingMarker))).toBe(true);
		expect(
			chunks.filter((chunk) => chunk.includes('```')).every((chunk) => tripleBacktickCount(chunk) % 2 === 0),
		).toBe(true);
		expect(reconstructChunkedText(chunks)).toBe(source);
	});

	it('keeps an indented closing fence marker line intact when it fits the next chunk', () => {
		const closingMarker = `${'\t'.repeat(19)}\`\`\``;
		const source = ['```sql', 'x', closingMarker, 'Done.'].join('\n');
		const chunks = chunkSlackText(source, 30);

		expect(chunks.every((chunk) => chunk.length <= 30)).toBe(true);
		expect(chunks.some((chunk) => chunk.includes(closingMarker))).toBe(true);
		expect(
			chunks.filter((chunk) => chunk.includes('```')).every((chunk) => tripleBacktickCount(chunk) % 2 === 0),
		).toBe(true);
		expect(reconstructChunkedText(chunks)).toBe(source);
	});

	it('rejects a chunk size too small for a complete fence marker line', () => {
		expect(() => chunkSlackText('```sql\nx\n```', 6)).toThrow(
			'Slack text chunk size is too small for a code fence marker line.',
		);
	});

	it('keeps replies below the Slack message limit in one chunk', () => {
		const text = 'x'.repeat(SLACK_SECTION_TEXT_MAX_CHARS - 1);
		const chunks = chunkSlackText(text, SLACK_SECTION_TEXT_MAX_CHARS);

		expect(chunks).toEqual([text]);
	});

	it('recognizes recoverable Slack payload errors', () => {
		expect(isRecoverableSlackPayloadError({ data: { error: 'msg_too_long' } })).toBe(true);
		expect(isRecoverableSlackPayloadError(new Error('invalid_blocks'))).toBe(true);
		expect(isRecoverableSlackPayloadError({ data: { error: 'ratelimited' } })).toBe(false);
	});
});

describe('buildSlackTableBlocks', () => {
	it('returns null when the message contains no table', () => {
		expect(buildSlackTableBlocks('No tables here, just text.')).toBeNull();
	});

	it('builds an official Slack table block from a markdown table', () => {
		const text = ['| Column A | Column B |', '|----------|----------|', '| Hello | World |', '| Foo | Bar |'].join(
			'\n',
		);

		const blocks = buildSlackTableBlocks(text) as AnyBlock[] | null;
		expect(blocks).not.toBeNull();

		const tableBlock = blocks!.find((block) => block.type === 'data_table') as
			| { type: 'data_table'; rows: { type: string; text: string }[][] }
			| undefined;
		expect(tableBlock).toBeDefined();
		expect(tableBlock!.rows).toEqual([
			[
				{ type: 'raw_text', text: 'Column A' },
				{ type: 'raw_text', text: 'Column B' },
			],
			[
				{ type: 'raw_text', text: 'Hello' },
				{ type: 'raw_text', text: 'World' },
			],
			[
				{ type: 'raw_text', text: 'Foo' },
				{ type: 'raw_text', text: 'Bar' },
			],
		]);
	});

	it('renders every table cell with non-empty text, as Slack requires', () => {
		const text = ['| region | count | note |', '|---|---|---|', '| EU | 3 |', '| US |  | x |'].join('\n');
		const blocks = buildSlackTableBlocks(text) as AnyBlock[] | null;
		const tableBlock = blocks?.find((block) => block.type === 'data_table') as
			| { rows: { type: string; text: string }[][] }
			| undefined;
		const cells = tableBlock?.rows.flat() ?? [];
		expect(cells.length).toBe(9);
		expect(cells.every((cell) => cell.text.trim().length > 0)).toBe(true);
	});

	it("keeps the rendered table block within Slack's 10,000-character budget", () => {
		const bigRows = Array.from({ length: 200 }, (_, i) => `| item ${i} | ${'x'.repeat(120)} |`);
		const text = ['| Name | Description |', '|------|-------------|', ...bigRows].join('\n');

		const blocks = buildSlackTableBlocks(text) as AnyBlock[] | null;
		const tableBlock = blocks?.find((block) => block.type === 'data_table') as
			| { rows: { type: string; text: string }[][] }
			| undefined;
		expect(tableBlock).toBeDefined();

		const totalChars = tableBlock!.rows.reduce(
			(sum, row) => sum + row.reduce((rowSum, cell) => rowSum + cell.text.length, 0),
			0,
		);
		expect(totalChars).toBeLessThanOrEqual(10_000);
	});

	it('keeps every rendered section within Slack limits when a message has two tables', () => {
		const firstTable = ['| Name | Value |', '|---|---|', '| First | 1 |'];
		const secondRows = Array.from({ length: 40 }, (_, index) => `| row-${index} | ${'long value '.repeat(12)} |`);
		const text = [...firstTable, '', '| Second | Description |', '|---|---|', ...secondRows].join('\n');

		const blocks = buildSlackTableBlocks(text) as AnyBlock[] | null;
		const tableBlocks = blocks?.filter((block) => block.type === 'data_table') ?? [];
		const sectionBlocks = (blocks?.filter((block) => block.type === 'section') ?? []) as {
			type: 'section';
			text?: { text: string };
		}[];

		expect(tableBlocks).toHaveLength(1);
		expect(sectionBlocks.every((block) => (block.text?.text.length ?? 0) <= 3000)).toBe(true);
	});
});

describe('toSlackBlocks', () => {
	it('always expands text sections so long answers skip the "See more" fold', () => {
		const blocks = toSlackBlocks([...createTextBlocks('x'.repeat(5000)), createStopButtonActions()]);

		const sections = blocks.filter((block) => block.type === 'section');
		expect(sections.length).toBeGreaterThan(1);
		expect(sections.every((block) => block.expand === true)).toBe(true);
		expect(blocks.filter((block) => block.type !== 'section').every((block) => !('expand' in block))).toBe(true);
	});

	it('expands the text around tables in posted messages', () => {
		const blocks = buildSlackTableBlocks('Intro\n\n| a | b |\n|---|---|\n| 1 | 2 |') ?? [];

		expect(blocks.find((block) => block.type === 'section')).toMatchObject({ expand: true });
		expect(blocks.find((block) => block.type === 'data_table')).not.toHaveProperty('expand');
	});

	it('shows every table row on a single page', () => {
		const rows = Array.from({ length: 30 }, (_, index) => `| ${index} | x |`).join('\n');
		const blocks = buildSlackTableBlocks(`| a | b |\n|---|---|\n${rows}`) ?? [];

		expect(blocks.find((block) => block.type === 'data_table')).toMatchObject({ page_size: 30 });
	});
});
