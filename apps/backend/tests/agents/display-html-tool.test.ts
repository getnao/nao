import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/queries/chat.queries', () => ({
	getQueryResultByQueryId: vi.fn(async () => null),
}));

import displayHtmlTool from '../../src/agents/tools/display-html';
import type { QueryResult } from '../../src/types/tools';
import { createToolContext, executeTool } from '../helpers/tool-context';

const KNOWN_QUERY = 'query_revenue';

function webChatContext() {
	return createToolContext({
		supportsCustomCharts: true,
		queryResults: new Map([[KNOWN_QUERY, { id: KNOWN_QUERY } as unknown as QueryResult]]),
	});
}

describe('display_html execute', () => {
	it('builds an HTML fragment into a page the chat renders', async () => {
		const output = await executeTool(
			displayHtmlTool,
			{
				title: 'Revenue',
				format: 'html',
				code: `<div id="kpi"></div><script type="module">const { data } = await nao.query("${KNOWN_QUERY}"); document.getElementById("kpi").textContent = data.length;</script>`,
			},
			webChatContext(),
		);

		expect(output).toEqual({
			_version: '1',
			success: true,
			app: { kind: 'html', bundle: expect.stringContaining(KNOWN_QUERY), pageShell: expect.any(String) },
		});
	});

	it('builds a React asset', async () => {
		const output = await executeTool(
			displayHtmlTool,
			{ title: 'Revenue', format: 'react', code: 'export default function App() { return null; }' },
			webChatContext(),
		);

		expect(output.app).toEqual({ kind: 'react', bundle: expect.any(String) });
	});

	it.each([
		{
			name: 'outside the web chat',
			context: createToolContext({ supportsCustomCharts: false }),
			code: '<p>Hello</p>',
			error: 'only available in interactive web chats',
		},
		{
			name: 'a viewport height',
			context: webChatContext(),
			code: '<div style="height:100vh"></div>',
			error: 'uses 100vh',
		},
		{
			name: 'a full-page kit layout',
			context: webChatContext(),
			code: 'import { Slides } from "@nao/story-kit"; export default () => <Slides />;',
			format: 'react' as const,
			error: 'Slides and Canvas fill a whole page',
		},
		{
			name: 'an aliased full-page kit layout',
			context: webChatContext(),
			code: 'import { Canvas as Page } from "@nao/story-kit"; export default () => <Page />;',
			format: 'react' as const,
			error: 'Slides and Canvas fill a whole page',
		},
		{
			name: 'a query the chat never ran',
			context: webChatContext(),
			code: '<script type="module">await nao.query("query_unknown");</script>',
			error: 'No query result in this chat for query_unknown',
		},
		{
			name: 'a build error',
			context: webChatContext(),
			code: 'export const App = () => null;',
			format: 'react' as const,
			error: 'did not build',
		},
	])('refuses $name', async ({ context, code, format, error }) => {
		const output = await executeTool(displayHtmlTool, { title: 'Asset', format: format ?? 'html', code }, context);

		expect(output).toEqual({ _version: '1', success: false, error: expect.stringContaining(error) });
	});
});
