import { pageRender } from '@nao/shared/tools';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as chatQueries from '../../src/queries/chat.queries';
import * as storyQueries from '../../src/queries/story.queries';
import { createCustomStoryDraft, publishCustomStoryDraft } from '../../src/services/custom-story-authoring';
import {
	editInlinePageBlock,
	findPageCode,
	findPreviewedPage,
	forgetPreviewScreenshots,
	previewInlinePage,
	readPreviewScreenshot,
	saveInlinePageAsStory,
} from '../../src/services/inline-page';
import { StoryBlockEditError } from '../../src/services/story-block-edit';
import { renderStoryScreenshot } from '../../src/utils/story-screenshot';
import { createToolContext } from '../helpers/tool-context';

vi.mock('../../src/utils/story-standalone-runtime', () => ({
	loadStandaloneStoryRuntime: async () => 'export const runtime = true;',
}));
vi.mock('../../src/services/custom-story', () => ({ getActiveThemeForProject: async () => null }));
vi.mock('../../src/utils/story-screenshot', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/utils/story-screenshot')>()),
	renderStoryScreenshot: vi.fn(),
}));
vi.mock('../../src/queries/chat.queries', () => ({
	getQueryResultByQueryId: vi.fn(async () => null),
	getShownPage: vi.fn(),
	listShownPages: vi.fn(async () => []),
	updateShownPage: vi.fn(),
}));
vi.mock('../../src/queries/story.queries', () => ({ getStoryByChatAndSlug: vi.fn() }));
vi.mock('../../src/services/custom-story-authoring', () => ({
	createCustomStoryDraft: vi.fn(async () => ({ story: { id: 'story-1' } })),
	publishCustomStoryDraft: vi.fn(async () => ({ ok: true })),
}));

const PAGE_READING_A_QUERY = `import { Chart } from '@nao/story-kit';

export default function App() {
	return <Chart queryId="query_sales" type="bar" x="month" y="amount" />;
}`;

const PAGE = `export default function App() {
	return <p>hi</p>;
}`;

const CLEAN_RENDER = {
	ready: true,
	blank: false,
	runtimeErrors: [],
	blockErrors: [],
	contentHeight: 320,
	measures: [
		{ width: 344, height: 410, overflows: false },
		{ width: 720, height: 320, overflows: false },
	],
	image: Buffer.from('jpeg'),
};

describe('previewInlinePage', () => {
	beforeEach(() => {
		vi.mocked(renderStoryScreenshot).mockReset().mockResolvedValue(CLEAN_RENDER);
	});

	it('renders the page with the rows of the chat queries it reads', async () => {
		const rows = { columns: ['amount'], data: [{ amount: 12 }] };
		const context = createToolContext({ queryResults: new Map([['query_sales', rows]]) });

		const output = await previewInlinePage(PAGE_READING_A_QUERY, context, { withScreenshot: true });

		const [document] = vi.mocked(renderStoryScreenshot).mock.calls[0];
		expect(document).toContain('"query_sales":{"columns":["amount"],"data":[{"amount":12}]}');
		expect(output).toEqual({ _version: '1', preview_id: expect.any(String), errors: [], content_height: 320 });
	});

	it('caps the rows a page receives', async () => {
		const data = Array.from({ length: pageRender.MAX_INLINE_PAGE_ROWS + 1 }, (_, index) => ({ index }));
		const context = createToolContext({ queryResults: new Map([['query_sales', { columns: ['index'], data }]]) });

		await previewInlinePage(PAGE_READING_A_QUERY, context, { withScreenshot: false });

		const [document] = vi.mocked(renderStoryScreenshot).mock.calls[0];
		expect(document).toContain(`{"index":${pageRender.MAX_INLINE_PAGE_ROWS - 1}}`);
		expect(document).not.toContain(`{"index":${pageRender.MAX_INLINE_PAGE_ROWS}}`);
	});

	it('keeps the built page and its code for page_render in its own chat only', async () => {
		const { preview_id } = await previewInlinePage(PAGE, createToolContext({ chatId: 'chat-1' }), {
			withScreenshot: false,
		});

		expect(findPreviewedPage('chat-1', preview_id!)).toEqual({
			app: { kind: 'react', bundle: expect.any(String) },
			code: PAGE,
			charts: [],
			heights: [
				[344, 410],
				[720, 320],
			],
		});
		expect(findPreviewedPage('chat-2', preview_id!)).toBeNull();
	});

	it.each([
		{ withScreenshot: true, screenshot: Buffer.from('jpeg').toString('base64') },
		{ withScreenshot: false, screenshot: undefined },
	])(
		'keeps the screenshot until the run that took it ends when withScreenshot is $withScreenshot',
		async ({ withScreenshot, screenshot }) => {
			const { preview_id } = await previewInlinePage(PAGE, createToolContext({ usageRunId: 'run-2' }), {
				withScreenshot,
			});

			expect(readPreviewScreenshot(preview_id!)).toBe(screenshot);
			expect(readPreviewScreenshot(preview_id!)).toBe(screenshot);
			forgetPreviewScreenshots('run-1');
			expect(readPreviewScreenshot(preview_id!)).toBe(screenshot);
			forgetPreviewScreenshots('run-2');
			expect(readPreviewScreenshot(preview_id!)).toBeUndefined();
		},
	);

	it('reports runtime errors', async () => {
		vi.mocked(renderStoryScreenshot).mockResolvedValue({ ...CLEAN_RENDER, runtimeErrors: ['boom'] });

		const output = await previewInlinePage(PAGE, createToolContext(), { withScreenshot: false });

		expect(output.errors).toEqual(['boom']);
	});

	it('reports the widths at which the page is wider than the conversation', async () => {
		vi.mocked(renderStoryScreenshot).mockResolvedValue({
			...CLEAN_RENDER,
			measures: [
				{ width: 344, height: 410, overflows: true },
				{ width: 720, height: 320, overflows: false },
			],
		});

		const output = await previewInlinePage(PAGE, createToolContext(), { withScreenshot: false });

		expect(output.errors).toEqual([expect.stringMatching(/scrolls sideways, at 320px:/)]);
	});

	it('lets a page that builds be shown when it cannot be rendered headless', async () => {
		vi.mocked(renderStoryScreenshot).mockRejectedValue(new Error('no Chrome'));

		const output = await previewInlinePage(PAGE, createToolContext(), { withScreenshot: true });

		expect(output).toMatchObject({ preview_id: expect.any(String), errors: [] });
		expect(output.preview_unavailable).toContain('no Chrome');
	});

	it('returns the build errors without rendering or keeping a page that does not build', async () => {
		const output = await previewInlinePage(`import x from './missing.js';\n${PAGE}`, createToolContext(), {
			withScreenshot: true,
		});

		expect(output.errors).not.toEqual([]);
		expect(output.preview_id).toBeUndefined();
		expect(renderStoryScreenshot).not.toHaveBeenCalled();
	});
});

describe('editInlinePageBlock', () => {
	const block = {
		component: 'Chart' as const,
		props: { queryId: 'query_sales', type: 'bar', x: 'month', y: 'amount' },
	};
	const edit = {
		chatId: 'chat-1',
		projectId: 'project-1',
		messageId: 'message-1',
		toolCallId: 'call-1',
		block,
		change: { set: { type: 'line' }, unset: [] },
	};
	const shownPage = {
		_version: '1' as const,
		errors: [],
		app: { kind: 'react' as const, bundle: 'old' },
		code: PAGE_READING_A_QUERY,
		heights: [[344, 100]] as [number, number][],
	};

	beforeEach(() => {
		vi.mocked(renderStoryScreenshot).mockReset().mockResolvedValue(CLEAN_RENDER);
		vi.mocked(chatQueries.getShownPage).mockReset().mockResolvedValue({ partId: 'part-1', toolOutput: shownPage });
		vi.mocked(chatQueries.updateShownPage).mockReset().mockResolvedValue(true);
	});

	it('stores the page rebuilt from its changed code, with its new heights and charts', async () => {
		const output = await editInlinePageBlock(edit);

		expect(output.code).toContain('<Chart queryId="query_sales" type="line" x="month" y="amount" />');
		expect(output.app?.bundle).toContain('"line"');
		expect(output.charts).toEqual([{ kind: 'line' }]);
		expect(output.heights).toEqual([
			[344, 410],
			[720, 320],
		]);
		expect(output.revision).toBe(1);
		expect(chatQueries.updateShownPage).toHaveBeenCalledWith({ partId: 'part-1', toolOutput: shownPage }, output);
	});

	it('refuses an edit when another one was saved meanwhile', async () => {
		vi.mocked(chatQueries.updateShownPage).mockResolvedValue(false);

		await expect(editInlinePageBlock(edit)).rejects.toThrow(StoryBlockEditError);
	});

	it('keeps the previous heights when the page cannot be measured', async () => {
		vi.mocked(renderStoryScreenshot).mockRejectedValue(new Error('no Chrome'));

		expect((await editInlinePageBlock(edit)).heights).toEqual([[344, 100]]);
	});

	it.each([
		{ reason: 'the page is not in the chat', page: null, props: block.props },
		{
			reason: 'the page has no such block',
			page: { partId: 'part-1', toolOutput: shownPage },
			props: { ...block.props, type: 'area' },
		},
	])('changes nothing when $reason', async ({ page, props }) => {
		vi.mocked(chatQueries.getShownPage).mockResolvedValue(page);

		await expect(editInlinePageBlock({ ...edit, block: { ...block, props } })).rejects.toThrow(StoryBlockEditError);
		expect(chatQueries.updateShownPage).not.toHaveBeenCalled();
	});
});

describe('findPageCode', () => {
	it('prefers the code of the shown page, which has the edits of the user, to the preview in memory', async () => {
		const { preview_id } = await previewInlinePage(PAGE, createToolContext({ chatId: 'chat-1' }), {
			withScreenshot: false,
		});
		expect(await findPageCode('chat-1', preview_id!)).toBe(PAGE);

		vi.mocked(chatQueries.listShownPages).mockResolvedValueOnce([
			{
				toolInput: { title: 'Sales', preview_id },
				toolOutput: { _version: '1', errors: [], code: PAGE_READING_A_QUERY },
			},
		]);
		expect(await findPageCode('chat-1', preview_id!)).toBe(PAGE_READING_A_QUERY);
	});
});

describe('saveInlinePageAsStory', () => {
	const page = { chatId: 'chat-1', userId: 'user-1', projectId: 'project-1', title: 'Monthly sales', code: PAGE };

	beforeEach(() => {
		vi.mocked(storyQueries.getStoryByChatAndSlug).mockReset().mockResolvedValue(null);
		vi.mocked(createCustomStoryDraft).mockClear();
		vi.mocked(publishCustomStoryDraft).mockClear();
	});

	it("publishes the page's app.jsx as a custom story of its chat", async () => {
		const result = await saveInlinePageAsStory(page);

		expect(result).toEqual({ storySlug: 'monthly-sales' });
		expect(createCustomStoryDraft).toHaveBeenCalledWith({
			chatId: 'chat-1',
			slug: 'monthly-sales',
			title: 'Monthly sales',
			files: [{ path: 'app.jsx', content: PAGE }],
		});
		expect(publishCustomStoryDraft).toHaveBeenCalledWith(
			{ id: 'story-1' },
			{ userId: 'user-1', projectId: 'project-1' },
			{ source: 'assistant', origin: 'agent', authorId: 'user-1', sourceChatId: 'chat-1' },
		);
	});

	it('numbers the slug when the title is already taken in the chat', async () => {
		vi.mocked(storyQueries.getStoryByChatAndSlug).mockImplementation(async (_chatId, slug) =>
			slug === 'monthly-sales' ? ({ id: 'taken' } as never) : null,
		);

		expect(await saveInlinePageAsStory(page)).toEqual({ storySlug: 'monthly-sales-2' });
	});

	it('shortens the slug of a long title to a valid one', async () => {
		const result = await saveInlinePageAsStory({ ...page, title: 'a'.repeat(150) });

		expect(result).toEqual({ storySlug: 'a'.repeat(96) });
	});

	it('returns the build errors when publishing fails', async () => {
		vi.mocked(publishCustomStoryDraft).mockResolvedValueOnce({ ok: false, buildErrors: ['bad'] } as never);

		expect(await saveInlinePageAsStory(page)).toEqual({ error: 'bad' });
	});
});
