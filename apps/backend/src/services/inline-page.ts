import type { StoryApp, StoryQueryResult } from '@nao/shared/story-app';
import { buildStoryExportDocument, INLINE_PAGE_STYLES } from '@nao/shared/story-document';
import { DEFAULT_STORY_THEME_PAIR } from '@nao/shared/story-theme';
import { type pagePreview, pageRender } from '@nao/shared/tools';
import { randomUUID } from 'crypto';

import * as storyQueries from '../queries/story.queries';
import type { ToolContext } from '../types/tools';
import { themeFontStylesheets } from '../utils/story-headless-page';
import { generateStorySlug, isValidStorySlug } from '../utils/story-mount';
import { extractCustomStoryQueryIds } from '../utils/story-query-data';
import { describeBrokenRender, renderStoryScreenshot } from '../utils/story-screenshot';
import { loadStandaloneStoryRuntime } from '../utils/story-standalone-runtime';
import { getActiveThemeForProject } from './custom-story';
import { createCustomStoryDraft, publishCustomStoryDraft } from './custom-story-authoring';
import { getQueryResult } from './query-result.service';
import { buildStoryApp } from './story-app-build';

const PREVIEW_WIDTH = 728;
const PREVIEW_VIEWPORT_HEIGHT = 200;
const MAX_PREVIEW_HEIGHT = 2_000;
const PREVIEW_JPEG_QUALITY = 70;
const MAX_KEPT_PAGES = 200;
const MAX_SLUG_ATTEMPTS = 20;
/** A story slug holds 100 characters; the rest is kept for the `-20` of a taken title. */
const MAX_BASE_SLUG_LENGTH = 96;

type InlinePageApp = Extract<StoryApp, { kind: 'react' }>;

export interface PreviewedPage {
	app: InlinePageApp;
	code: string;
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
	};
	keepPreviewedPage(previewId, page);
	try {
		const { image, ...render } = await renderPage(build.app, code, context);
		page.screenshot = withScreenshot ? image.toString('base64') : undefined;
		return {
			_version: '1',
			preview_id: previewId,
			errors: describeBrokenRender(render),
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
	return page?.chatId === chatId ? { app: page.app, code: page.code } : null;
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

function keepPreviewedPage(previewId: string, page: KeptPage): void {
	if (previewedPages.size >= MAX_KEPT_PAGES) {
		previewedPages.delete(previewedPages.keys().next().value!);
	}
	previewedPages.set(previewId, page);
}

async function renderPage(app: InlinePageApp, code: string, context: ToolContext) {
	const themePair = (await getActiveThemeForProject(context.projectId)) ?? DEFAULT_STORY_THEME_PAIR;
	const document = buildStoryExportDocument({
		title: 'Preview',
		app,
		styles: [INLINE_PAGE_STYLES],
		theme: themePair.light,
		runtime: await loadStandaloneStoryRuntime(),
		data: { queries: await readQueryData(code, context), narratives: {} },
	});
	return renderStoryScreenshot(
		document,
		{ width: PREVIEW_WIDTH, height: PREVIEW_VIEWPORT_HEIGHT },
		themeFontStylesheets(themePair),
		{ type: 'jpeg', quality: PREVIEW_JPEG_QUALITY, maxHeight: MAX_PREVIEW_HEIGHT },
	);
}

async function readQueryData(code: string, context: ToolContext): Promise<Record<string, StoryQueryResult>> {
	const queryIds = [...extractCustomStoryQueryIds([{ content: code }])];
	const results = await Promise.all(queryIds.map((queryId) => getQueryResult(context, queryId)));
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
