import {
	INLINE_PAGE_GUTTER,
	INLINE_PAGE_STYLES,
	INLINE_PAGE_WIDTH,
	type InlinePageHeights,
	inlinePageTheme,
} from '@nao/shared/inline-page';
import type { StoryApp, StoryKitBlockChange, StoryKitBlockRef, StoryQueryResult } from '@nao/shared/story-app';
import { buildStoryExportDocument } from '@nao/shared/story-document';
import { type pagePreview, pageRender } from '@nao/shared/tools';
import { randomUUID } from 'crypto';

import { getQueryResultByQueryId, getShownPage, listShownPages, updateShownPage } from '../queries/chat.queries';
import * as storyQueries from '../queries/story.queries';
import type { ToolContext } from '../types/tools';
import { themeFontStylesheets } from '../utils/story-headless-page';
import { listKitVisuals } from '../utils/story-kit-jsx';
import { generateStorySlug, isValidStorySlug } from '../utils/story-mount';
import { extractCustomStoryQueryIds } from '../utils/story-query-data';
import {
	describeBrokenRender,
	type PageMeasure,
	renderStoryScreenshot,
	type StoryScreenshotCapture,
} from '../utils/story-screenshot';
import { loadStandaloneStoryRuntime } from '../utils/story-standalone-runtime';
import { getActiveThemeForProject } from './custom-story';
import { createCustomStoryDraft, publishCustomStoryDraft } from './custom-story-authoring';
import { getQueryResult } from './query-result.service';
import { buildStoryApp } from './story-app-build';
import { changeBlock, StoryBlockEditError } from './story-block-edit';

/** From a phone to the full width of a reply, each with the gutter of the frame. */
const MEASURED_WIDTHS = [320, 440, 560, INLINE_PAGE_WIDTH].map(toFrameWidth);
const PREVIEW_VIEWPORT_HEIGHT = 200;
const MAX_PREVIEW_HEIGHT = 2_000;
const PREVIEW_CAPTURE: StoryScreenshotCapture = {
	type: 'jpeg',
	quality: 70,
	maxHeight: MAX_PREVIEW_HEIGHT,
	measuredWidths: MEASURED_WIDTHS,
};
const EXPORT_CAPTURE: StoryScreenshotCapture = { type: 'png', scale: 2, maxHeight: MAX_PREVIEW_HEIGHT };
const MAX_KEPT_PAGES = 200;
const MAX_SLUG_ATTEMPTS = 20;
/** A story slug holds 100 characters; the rest is kept for the `-20` of a taken title. */
const MAX_BASE_SLUG_LENGTH = 96;

type InlinePageApp = Extract<StoryApp, { kind: 'react' }>;

export interface PreviewedPage {
	app: InlinePageApp;
	code: string;
	charts: pageRender.PageChart[];
	heights?: InlinePageHeights;
}

interface KeptPage extends PreviewedPage {
	chatId: string;
	/** The agent run that took the screenshot, or the chat outside of a run. */
	runId: string;
	screenshot?: string;
}

/**
 * Pages built by `page_preview`, held for the run that shows them with `page_render`. The screenshot only reaches the
 * model during the run that took it: it is never stored with the message, so later turns replay the preview as text.
 */
const previewedPages = new Map<string, KeptPage>();

/**
 * Builds an inline page, the same app.jsx a custom story runs, then renders it headless with the rows of the chat
 * queries it reads, as the chat will show it.
 */
export async function previewInlinePage(
	code: string,
	context: ToolContext,
	{ withScreenshot }: { withScreenshot: boolean },
): Promise<pagePreview.Output> {
	const build = await buildStoryApp([{ path: pageRender.PAGE_ENTRY_PATH, content: code }]);
	if (!build.ok || build.app.kind !== 'react') {
		return { _version: '1', errors: build.ok ? ['The page did not build as a React app.'] : build.errors };
	}
	const previewId = randomUUID();
	const page: KeptPage = {
		chatId: context.chatId,
		runId: context.usageRunId ?? context.chatId,
		app: build.app,
		code,
		charts: listPageCharts(code),
	};
	keepPreviewedPage(previewId, page);
	try {
		const { image, ...render } = await renderPage(
			{ app: build.app, code },
			context.projectId,
			(queryId) => getQueryResult(context, queryId),
			PREVIEW_CAPTURE,
		);
		page.screenshot = withScreenshot ? image.toString('base64') : undefined;
		page.heights = toHeights(render.measures);
		return {
			_version: '1',
			preview_id: previewId,
			errors: [...describeBrokenRender(render), ...describeOverflow(render.measures)],
			content_height: render.contentHeight,
		};
	} catch (error) {
		return {
			_version: '1',
			preview_id: previewId,
			errors: [],
			preview_unavailable: `The page builds, but it could not be rendered headless here: ${(error as Error).message}. You may still show it with page_render.`,
		};
	}
}

/** A page previewed in this chat; another chat cannot show it, even with its id. */
export function findPreviewedPage(chatId: string, previewId: string): PreviewedPage | null {
	const page = previewedPages.get(previewId);
	return page?.chatId === chatId
		? { app: page.app, code: page.code, charts: page.charts, heights: page.heights }
		: null;
}

/** The code of a page previewed in this chat: from its message, which has the user's edits, or from memory until saved. */
export async function findPageCode(chatId: string, previewId: string): Promise<string | null> {
	const shown = (await listShownPages(chatId)).map(readShownPage).reverse();
	const saved = shown.find((page) => page?.previewId === previewId);
	return saved?.code ?? findPreviewedPage(chatId, previewId)?.code ?? null;
}

/** Changes a block in the app.jsx of a page shown in the chat, and stores the page back in its message. */
export async function editInlinePageBlock(edit: {
	chatId: string;
	projectId: string;
	messageId: string;
	toolCallId: string;
	block: StoryKitBlockRef;
	change: StoryKitBlockChange;
}): Promise<pageRender.Output> {
	const shown = await getShownPage(edit);
	const page = pageRender.OutputSchema.safeParse(shown?.toolOutput);
	if (!shown || !page.success || !page.data.code) {
		throw new StoryBlockEditError('This page is no longer in the chat.');
	}
	const file = await changeBlock(
		[{ path: pageRender.PAGE_ENTRY_PATH, content: page.data.code }],
		edit.block,
		edit.change,
	);
	const build = await buildStoryApp([file]);
	if (!build.ok || build.app.kind !== 'react') {
		throw new StoryBlockEditError(
			`This edit would break the page: ${build.ok ? 'not a React app' : build.errors[0]}`,
		);
	}
	const edited = { app: build.app, code: file.content };
	const output: pageRender.Output = {
		...page.data,
		...edited,
		charts: listPageCharts(file.content),
		heights: (await measureShownPage(edit, edited)) ?? page.data.heights,
		revision: (page.data.revision ?? 0) + 1,
	};
	if (!(await updateShownPage(shown, output))) {
		throw new StoryBlockEditError('This page was changed by another edit in the meantime. Save again.');
	}
	return output;
}

async function measureShownPage(
	{ chatId, projectId }: { chatId: string; projectId: string },
	page: Pick<PreviewedPage, 'app' | 'code'>,
): Promise<InlinePageHeights | null> {
	try {
		const { measures } = await renderPage(
			page,
			projectId,
			(queryId) => getQueryResultByQueryId(chatId, queryId),
			PREVIEW_CAPTURE,
		);
		return toHeights(measures);
	} catch {
		return null;
	}
}

/** A page shown in a chat as a sharp PNG for an export, drawn with the rows saved in the chat; null when it breaks. */
export async function renderPageImage(
	chat: { id: string; projectId: string },
	page: Pick<PreviewedPage, 'app' | 'code'>,
): Promise<Buffer | null> {
	const render = await renderPage(
		page,
		chat.projectId,
		(queryId) => getQueryResultByQueryId(chat.id, queryId),
		EXPORT_CAPTURE,
	);
	return describeBrokenRender(render).length > 0 ? null : render.image;
}

/** The screenshot of a preview, while the run that took it goes on. The SDK reads a tool's output more than once a step. */
export function readPreviewScreenshot(previewId: string): string | undefined {
	return previewedPages.get(previewId)?.screenshot;
}

/** Called when an agent run ends, so the next turns of its chat replay its previews as text. */
export function forgetPreviewScreenshots(runId: string): void {
	for (const page of previewedPages.values()) {
		if (page.runId === runId) {
			page.screenshot = undefined;
		}
	}
}

/**
 * Keeps an inline page as a custom story of its chat: its app.jsx becomes the story's, so it reads the same queries
 * and keeps block editing. A title already taken in the chat gets a number.
 */
export async function saveInlinePageAsStory(page: {
	chatId: string;
	userId: string;
	projectId: string;
	title: string;
	code: string;
}): Promise<{ storySlug: string } | { error: string }> {
	const slug = await freeStorySlug(page.chatId, page.title);
	if (!slug) {
		return { error: `"${page.title}" does not make a valid story name. Rename the page and try again.` };
	}
	const { story } = await createCustomStoryDraft({
		chatId: page.chatId,
		slug,
		title: page.title,
		files: [{ path: pageRender.PAGE_ENTRY_PATH, content: page.code }],
	});
	const published = await publishCustomStoryDraft(
		story,
		{ userId: page.userId, projectId: page.projectId },
		{ source: 'assistant', origin: 'agent', authorId: page.userId, sourceChatId: page.chatId },
	);
	return published.ok ? { storySlug: slug } : { error: published.buildErrors.join('\n') };
}

async function freeStorySlug(chatId: string, title: string): Promise<string | null> {
	const base = generateStorySlug(title).slice(0, MAX_BASE_SLUG_LENGTH).replace(/-+$/, '');
	for (let attempt = 1; attempt <= MAX_SLUG_ATTEMPTS; attempt++) {
		const slug = attempt === 1 ? base : `${base}-${attempt}`;
		if (!isValidStorySlug(slug)) {
			return null;
		}
		if (!(await storyQueries.getStoryByChatAndSlug(chatId, slug))) {
			return slug;
		}
	}
	return null;
}

function readShownPage(part: { toolInput: unknown; toolOutput: unknown }): { previewId: string; code: string } | null {
	const input = pageRender.InputSchema.safeParse(part.toolInput);
	const output = pageRender.OutputSchema.safeParse(part.toolOutput);
	if (!input.success || !output.success || !output.data.code) {
		return null;
	}
	return { previewId: input.data.preview_id, code: output.data.code };
}

function listPageCharts(code: string): pageRender.PageChart[] {
	return listKitVisuals(pageRender.PAGE_ENTRY_PATH, code);
}

function keepPreviewedPage(previewId: string, page: KeptPage): void {
	if (previewedPages.size >= MAX_KEPT_PAGES) {
		previewedPages.delete(previewedPages.keys().next().value!);
	}
	previewedPages.set(previewId, page);
}

function describeOverflow(measures: PageMeasure[]): string[] {
	const widths = measures.filter(({ overflows }) => overflows).map(({ width }) => `${toPageWidth(width)}px`);
	return widths.length > 0
		? [
				`The page is wider than the conversation, or scrolls sideways, at ${widths.join(', ')}: use fluid widths and let rows wrap, never a scroll area or a min-width.`,
			]
		: [];
}

async function renderPage(
	{ app, code }: Pick<PreviewedPage, 'app' | 'code'>,
	projectId: string,
	readQuery: (queryId: string) => Promise<StoryQueryResult | null>,
	capture: StoryScreenshotCapture,
) {
	const projectTheme = await getActiveThemeForProject(projectId);
	const theme = inlinePageTheme(projectTheme?.light ?? null, 'light');
	const document = buildStoryExportDocument({
		title: 'Preview',
		app,
		styles: [INLINE_PAGE_STYLES],
		theme,
		runtime: await loadStandaloneStoryRuntime(),
		data: { queries: await readQueryData(code, readQuery), narratives: {} },
	});
	return renderStoryScreenshot(
		document,
		{ width: toFrameWidth(INLINE_PAGE_WIDTH), height: PREVIEW_VIEWPORT_HEIGHT },
		themeFontStylesheets({ light: theme, dark: theme }),
		capture,
	);
}

async function readQueryData(
	code: string,
	readQuery: (queryId: string) => Promise<StoryQueryResult | null>,
): Promise<Record<string, StoryQueryResult>> {
	const queryIds = [...extractCustomStoryQueryIds([{ content: code }])];
	const results = await Promise.all(queryIds.map(readQuery));
	return Object.fromEntries(
		queryIds.flatMap((queryId, index) => {
			const result = results[index];
			return result ? [[queryId, capInlinePageRows(result)]] : [];
		}),
	);
}

function capInlinePageRows(result: StoryQueryResult): StoryQueryResult {
	return { columns: result.columns, data: result.data.slice(0, pageRender.MAX_INLINE_PAGE_ROWS) };
}

function toHeights(measures: PageMeasure[]): InlinePageHeights {
	return measures.map(({ width, height }) => [width, height]);
}

function toFrameWidth(pageWidth: number): number {
	return pageWidth + 2 * INLINE_PAGE_GUTTER;
}

function toPageWidth(frameWidth: number): number {
	return frameWidth - 2 * INLINE_PAGE_GUTTER;
}
