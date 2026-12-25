import { describe, expect, it } from 'vitest';
import type { UIMessage, UIMessagePart } from '@nao/backend/chat';
import {
	areChatArtifactsEqual,
	collectChatArtifacts,
	countChatArtifacts,
	findChatStoryIds,
	findLatestFileEditId,
	findQueryToolCallId,
} from '@/lib/chat-artifacts';

function queryPart(id: string, name: string | undefined, columns: string[], rowCount: number): UIMessagePart {
	return {
		type: 'tool-execute_sql',
		toolCallId: `call_${id}_${rowCount}`,
		state: 'output-available',
		input: { sql_query: 'SELECT 1', name },
		output: { _version: '1', id, columns, row_count: rowCount, data: [] },
	} as unknown as UIMessagePart;
}

function storyPart(id: string, title: string, storyId?: string): UIMessagePart {
	return {
		type: 'tool-story',
		toolCallId: `call_story_${id}`,
		state: 'output-available',
		input: { action: 'create', id, title, code: '# story' },
		output: { _version: '1', success: true, id, story_id: storyId, version: 1, code: '# story', title },
	} as unknown as UIMessagePart;
}

function customStoryPart(id: string, storyId: string, input: Record<string, unknown> = {}): UIMessagePart {
	return {
		type: 'tool-story',
		toolCallId: `call_story_${id}`,
		state: 'output-available',
		input: { action: 'create', title: id, format: 'custom', ...input },
		output: { _version: '1', success: true, id, story_id: storyId, version: 0, code: '', title: id },
	} as unknown as UIMessagePart;
}

function replacePart(path: string, oldString: string, newString: string): UIMessagePart {
	return {
		...writePart(path, 'tool-str_replace', `call_replace_${path}_${newString}`),
		input: { file_path: path, old_string: oldString, new_string: newString },
	} as UIMessagePart;
}

function filePart(path: string, filename: string | undefined, mediaType = 'text/csv'): UIMessagePart {
	return { type: 'file', url: path, filename, mediaType } as UIMessagePart;
}

function writePart(path: string, type = 'tool-write', toolCallId = `call_write_${path}`): UIMessagePart {
	return {
		type,
		toolCallId,
		state: 'output-available',
		input: { file_path: path, content: 'hello' },
		output: { _version: '1', path, size: 5 },
	} as unknown as UIMessagePart;
}

function sandboxPart(toolCallId: string, savedFiles: string[]): UIMessagePart {
	return {
		type: 'tool-execute_sandboxed_code',
		toolCallId,
		state: 'output-available',
		input: { code: 'print(1)' },
		output: { saved_files: savedFiles },
	} as unknown as UIMessagePart;
}

function chartPart(
	toolCallId: string,
	input: { chart_type?: string; title?: string },
	type = 'tool-display_chart',
	output: { success: boolean; error?: string } = { success: true },
): UIMessagePart {
	return { type, toolCallId, state: 'output-available', input, output } as unknown as UIMessagePart;
}

function pagePart(toolCallId: string, charts: { title?: string; kind: string }[]): UIMessagePart {
	return {
		type: 'tool-page_render',
		toolCallId,
		state: 'output-available',
		input: { title: 'Page', preview_id: 'preview_1' },
		output: { _version: '1', errors: [], app: { kind: 'react', bundle: '' }, charts },
	} as unknown as UIMessagePart;
}

function message(id: string, role: 'user' | 'assistant', ...parts: UIMessagePart[]): UIMessage {
	return { id, role, parts };
}

describe('collectChatArtifacts', () => {
	it('gathers the existing stories the agent handed over or the user mentioned, once, in order', () => {
		const artifacts = collectChatArtifacts([
			message('u1', 'user', { type: 'text', text: 'Compare @[story:s2] with @[warehouse.public.orders]' }),
			message('a1', 'assistant', {
				type: 'text',
				text: 'Already built:\n<story-reference id="s1">Revenue</story-reference>\n<story-reference id="s2">Churn</story-reference>',
			}),
		]);

		expect(artifacts.mentionedStories).toEqual([
			{ storyId: 's2', title: 'Churn' },
			{ storyId: 's1', title: 'Revenue' },
		]);
	});

	it('gathers stories, user files and the latest run of every query', () => {
		const messages = [
			message(
				'u1',
				'user',
				{ type: 'text', text: 'Analyse this' },
				filePart('/home/uploads/sales.csv', 'sales.csv'),
				filePart('/i/logo', undefined, 'image/png'),
			),
			message(
				'a1',
				'assistant',
				queryPart('query_a', 'Monthly revenue', ['month', 'revenue'], 12),
				queryPart('query_b', undefined, ['total'], 1),
				storyPart('revenue', 'Revenue'),
			),
			message(
				'u2',
				'user',
				filePart('/home/uploads/sales.csv', 'sales.csv'),
				filePart('/i/photo', undefined, 'image/jpeg'),
			),
			message('a2', 'assistant', queryPart('query_a', 'Monthly revenue', ['month', 'revenue', 'orders'], 13)),
		];

		const artifacts = collectChatArtifacts(messages);

		expect(artifacts.stories).toEqual([{ id: 'revenue', title: 'Revenue' }]);
		expect(artifacts.files).toEqual([
			{
				path: '/i/logo',
				filename: 'image-1.png',
				origin: 'uploaded',
				kind: 'image',
				revealTargetId: 'u1:image-0',
			},
			{
				path: '/home/uploads/sales.csv',
				filename: 'sales.csv',
				origin: 'uploaded',
				kind: 'document',
				revealTargetId: 'u2:document-0',
			},
			{
				path: '/i/photo',
				filename: 'image-2.jpeg',
				origin: 'uploaded',
				kind: 'image',
				revealTargetId: 'u2:image-0',
			},
		]);
		expect(artifacts.queries.map((query) => [query.id, query.rowCount, query.toolCallId])).toEqual([
			['query_a', 13, 'call_query_a_13'],
			['query_b', 1, 'call_query_b_1'],
		]);
		expect(collectChatArtifacts(messages)).toBe(artifacts);
	});

	it('gathers the files the agent saved to storage, once per path, pointing at the latest save', () => {
		const messages = [
			message('a1', 'assistant', writePart('/home/notes.txt'), writePart('/stories/revenue/app.jsx')),
			message('a2', 'assistant', sandboxPart('run_1', ['/home/chart.png', '/home/notes.txt'])),
		];

		expect(collectChatArtifacts(messages).files).toEqual([
			{
				path: '/home/notes.txt',
				filename: 'notes.txt',
				origin: 'created',
				kind: 'document',
				revealTargetId: 'run_1',
			},
			{
				path: '/home/chart.png',
				filename: 'chart.png',
				origin: 'created',
				kind: 'document',
				revealTargetId: 'run_1',
			},
		]);
	});

	it('gathers the charts, tables and maps the agent displayed, alone or in a page, leaving out the failed ones', () => {
		const messages = [
			message(
				'a1',
				'assistant',
				chartPart('chart_1', { chart_type: 'line', title: 'Monthly churn' }),
				chartPart('table_1', { chart_type: 'table' }),
				chartPart('chart_2', { chart_type: 'bar', title: 'Broken' }, 'tool-display_chart', {
					success: false,
					error: 'Unknown column',
				}),
			),
			message(
				'a2',
				'assistant',
				pagePart('page_1', [{ title: 'Revenue', kind: 'kpi_card' }, { kind: 'bar' }]),
				chartPart('map_1', { title: 'Customers by country' }, 'tool-display_map'),
			),
		];

		expect(collectChatArtifacts(messages).charts).toEqual([
			{ id: 'chart_1', toolCallId: 'chart_1', title: 'Monthly churn', kind: 'line', isInPage: false },
			{ id: 'table_1', toolCallId: 'table_1', title: undefined, kind: 'table', isInPage: false },
			{ id: 'page_1:0', toolCallId: 'page_1', title: 'Revenue', kind: 'kpi_card', isInPage: true },
			{ id: 'page_1:1', toolCallId: 'page_1', title: undefined, kind: 'bar', isInPage: true },
			{ id: 'map_1', toolCallId: 'map_1', title: 'Customers by country', kind: 'map', isInPage: false },
		]);
	});

	it('ignores assistant file parts, writes and queries still running', () => {
		const pendingQuery = { ...queryPart('query_c', undefined, [], 0), state: 'input-available', output: undefined };
		const pendingWrite = { ...writePart('/home/draft.txt'), state: 'input-available', output: undefined };
		const messages = [
			message(
				'a1',
				'assistant',
				filePart('/home/exports/out.csv', 'out.csv'),
				pendingQuery as UIMessagePart,
				pendingWrite as UIMessagePart,
			),
		];

		expect(collectChatArtifacts(messages)).toEqual({
			stories: [],
			slideStoryIds: [],
			mentionedStories: [],
			charts: [],
			files: [],
			queries: [],
		});
	});

	const createdDeck = customStoryPart('deck', 'deck-id', {
		files: [
			{ path: 'app.jsx', content: '<Slides></Slides>' },
			{ path: 'app.css', content: '' },
		],
	});

	it.each<[string, UIMessagePart[], string[]]>([
		['created with a deck', [createdDeck], ['deck']],
		[
			'whose file was edited into a deck',
			[customStoryPart('deck', 'deck-id'), replacePart('/stories/deck-id/app.jsx', '<main>', '<Slides>')],
			['deck'],
		],
		['whose deck was overwritten by a page', [createdDeck, writePart('/stories/deck-id/app.jsx')], []],
		[
			'whose deck was edited into a page',
			[createdDeck, replacePart('/stories/deck-id/app.jsx', '<Slides>', '<main>')],
			[],
		],
		[
			'whose deck file was deleted',
			[createdDeck, customStoryPart('deck', 'deck-id', { action: 'delete_files', paths: ['app.jsx'] })],
			[],
		],
		['whose unrelated file was edited', [createdDeck, replacePart('/stories/deck-id/app.css', 'a', 'b')], ['deck']],
	])('tells a story %s apart as slides', (_label, parts, expected) => {
		const artifacts = collectChatArtifacts([
			message(
				'a1',
				'assistant',
				storyPart('revenue', 'Revenue'),
				writePart('/stories/revenue/app.jsx'),
				...parts,
			),
		]);

		expect(artifacts.slideStoryIds).toEqual(expected);
	});

	it('counts only the sections the panel shows', () => {
		const artifacts = collectChatArtifacts([
			message('a1', 'assistant', queryPart('query_a', undefined, ['x'], 1), storyPart('s', 'S')),
		]);

		expect(countChatArtifacts(artifacts, ['stories', 'queries', 'files'])).toBe(2);
		expect(countChatArtifacts(artifacts, ['stories', 'files', 'contextWindow'])).toBe(1);
	});

	it('leaves out the messages carried over from a forked chat', () => {
		const forked = { ...message('a0', 'assistant', queryPart('query_a', undefined, ['x'], 1)), isForked: true };
		const artifacts = collectChatArtifacts([forked, message('a1', 'assistant', storyPart('s', 'S'))]);

		expect(artifacts.queries).toEqual([]);
		expect(artifacts.stories).toEqual([{ id: 's', title: 'S' }]);
	});

	it('compares artifacts by content', () => {
		const build = (rowCount = 1, storyTitle = 'S', filename = 'sales.csv') =>
			collectChatArtifacts([
				message('u1', 'user', filePart('/home/uploads/sales.csv', filename)),
				message('a1', 'assistant', queryPart('query_a', 'A', ['x'], rowCount), storyPart('s', storyTitle)),
			]);

		expect(areChatArtifactsEqual(build(), build())).toBe(true);
		expect(areChatArtifactsEqual(build(), build(2))).toBe(false);
		expect(areChatArtifactsEqual(build(), build(1, 'Renamed'))).toBe(false);
		expect(areChatArtifactsEqual(build(), build(1, 'S', 'renamed.csv'))).toBe(false);
	});
});

describe('findChatStoryIds', () => {
	it('resolves a slug reused after a fork to the story of this chat', () => {
		const forked = { ...message('a0', 'assistant', storyPart('s', 'S', 'forked-story')), isForked: true };

		expect(findChatStoryIds([forked, message('a1', 'assistant', storyPart('s', 'S', 'own-story'))])).toEqual([
			'own-story',
		]);
	});
});

describe('collectChatArtifacts while streaming', () => {
	it('reads each message once and reads again only the message replaced by a new chunk', () => {
		const settled = message('a1', 'assistant', {
			type: 'text',
			text: '<story-reference id="s1">Revenue</story-reference>',
		});
		const streaming = message('a2', 'assistant', { type: 'text', text: 'Also' });
		collectChatArtifacts([settled, streaming]);

		settled.parts.push({ type: 'text', text: '<story-reference id="s9">Unseen</story-reference>' });
		const nextChunk = message('a2', 'assistant', {
			type: 'text',
			text: 'Also <story-reference id="s2">Churn</story-reference>',
		});

		expect(collectChatArtifacts([settled, nextChunk]).mentionedStories).toEqual([
			{ storyId: 's1', title: 'Revenue' },
			{ storyId: 's2', title: 'Churn' },
		]);
	});
});

describe('findQueryToolCallId', () => {
	it('points a query id at the tool call of its latest run', () => {
		const messages = [
			message('a1', 'assistant', queryPart('query_revenue', 'Revenue', ['month'], 3)),
			message('a2', 'assistant', queryPart('query_revenue', 'Revenue', ['month'], 5)),
		];

		expect(findQueryToolCallId(messages, 'query_revenue')).toBe('call_query_revenue_5');
		expect(findQueryToolCallId(messages, 'query_unknown')).toBeUndefined();
	});
});

describe('findLatestFileEditId', () => {
	it('points a path at its latest finished write, replacement or sandbox save', () => {
		const pendingEdit = { ...writePart('/home/notes.txt', 'tool-str_replace', 'edit_3'), state: 'input-available' };
		const messages = [
			message('a1', 'assistant', writePart('/home/notes.txt', 'tool-write', 'write_1')),
			message(
				'a2',
				'assistant',
				writePart('/home/notes.txt', 'tool-str_replace', 'edit_2'),
				writePart('/home/other.txt', 'tool-write', 'write_other'),
				pendingEdit as UIMessagePart,
			),
			message('a3', 'assistant', sandboxPart('run_1', ['/home/chart.png'])),
		];

		expect(findLatestFileEditId(messages, '/home/notes.txt')).toBe('edit_2');
		expect(findLatestFileEditId(messages, '/home/chart.png')).toBe('run_1');
		expect(findLatestFileEditId(messages, '/home/uploads/sales.csv')).toBeUndefined();
	});
});
