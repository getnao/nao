import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page, ScreenshotOptions } from 'puppeteer-core';

import { getBrowser } from './headless-browser';
import { staticRoot } from './static-root';
import {
	delay,
	isolateStoryPage,
	STORY_DOCUMENT_URL,
	waitForChartsDrawn,
	waitForStoryReady,
} from './story-headless-page';

const RENDER_SETTLE_MS = 1_800;
const RESIZE_SETTLE_MS = 150;
const MAX_REPORTED_ERRORS = 5;
const MAX_REPORTED_ERROR_LENGTH = 200;
const BLOCK_ERROR_SELECTOR = '.nao-block__state--error';
const STORY_FRAME_SELECTOR = '#root, .nao-canvas, .nao-canvas__viewport, .nao-canvas__surface, .nao-slide';
const STORY_ERRORS_GLOBAL = '__naoStoryErrors';
const BORNA_WEIGHTS = { Regular: '400', Medium: '500', SemiBold: '600', Bold: '700' };
let bornaFonts: ReturnType<typeof loadBornaFonts> | undefined;

export interface StoryScreenshot {
	ready: boolean;
	blank: boolean;
	runtimeErrors: string[];
	blockErrors: string[];
	contentHeight: number;
	/** The page at each of the capture's `measuredWidths`. */
	measures: PageMeasure[];
	image: Buffer;
}

type StoryRenderHealth = Pick<StoryScreenshot, 'ready' | 'blank' | 'runtimeErrors' | 'blockErrors'>;

export interface PageMeasure {
	width: number;
	height: number;
	overflows: boolean;
}

/** `maxHeight` captures the whole page, past the viewport, up to that height. */
export interface StoryScreenshotCapture {
	type: 'png' | 'jpeg';
	quality?: number;
	/** Device pixels per CSS pixel, 2 for an image that stays sharp in print. */
	scale?: number;
	maxHeight?: number;
	measuredWidths?: number[];
}

interface PageContent {
	blank: boolean;
	blockErrors: string[];
	storyErrors: string[];
	contentHeight: number;
}

/** Renders a self-contained story document and captures its first screen, with what went wrong while it rendered. */
export async function renderStoryScreenshot(
	html: string,
	viewport: { width: number; height: number },
	fontStylesheets: string[],
	capture: StoryScreenshotCapture = { type: 'png' },
): Promise<StoryScreenshot> {
	const browser = await getBrowser();
	const page = await browser.newPage();
	const pageErrors = collectPageErrors(page);
	try {
		await isolateStoryPage(page, html, { print: false, fontStylesheets });
		if (/\bBorna\b/i.test(html)) {
			await installBornaFonts(page);
		}
		await page.evaluateOnNewDocument(listenToStoryErrors, STORY_ERRORS_GLOBAL);
		await page.setViewport({ ...viewport, deviceScaleFactor: capture.scale ?? 1 });
		await page.goto(STORY_DOCUMENT_URL, { waitUntil: 'load', timeout: 30_000 }).catch(() => {});
		const ready = await waitForStoryReady(page);
		await delay(RENDER_SETTLE_MS);
		await waitForChartsDrawn(page);
		const content = await page.evaluate(inspectContent, {
			errorsGlobal: STORY_ERRORS_GLOBAL,
			blockErrorSelector: BLOCK_ERROR_SELECTOR,
			frameSelector: STORY_FRAME_SELECTOR,
			scansWholePage: capture.maxHeight !== undefined,
		});
		const image = Buffer.from(
			await page.screenshot(screenshotOptions(capture, viewport.width, content.contentHeight)),
		);
		return {
			ready,
			blank: content.blank,
			runtimeErrors: compactErrors([...pageErrors, ...content.storyErrors]).slice(0, MAX_REPORTED_ERRORS),
			blockErrors: content.blockErrors,
			contentHeight: content.contentHeight,
			measures: await measureAtWidths(page, capture.measuredWidths ?? [], viewport.height),
			image,
		};
	} finally {
		await page.close();
	}
}

async function measureAtWidths(page: Page, widths: number[], height: number): Promise<PageMeasure[]> {
	const measures: PageMeasure[] = [];
	for (const width of widths) {
		await page.setViewport({ width, height, deviceScaleFactor: 1 });
		await delay(RESIZE_SETTLE_MS);
		measures.push(
			await page.evaluate(() => ({
				width: innerWidth,
				height: Math.ceil(document.documentElement.getBoundingClientRect().height),
				overflows:
					document.documentElement.scrollWidth > document.documentElement.clientWidth ||
					[...document.body.querySelectorAll('*')].some(
						(element) =>
							element.scrollWidth > element.clientWidth &&
							/auto|scroll/.test(getComputedStyle(element).overflowX) &&
							![...element.classList].some((name) => name.startsWith('nao-')),
					),
			})),
		);
	}
	return measures;
}

/** A story that never mounted, threw at runtime, rendered nothing or shows block errors is not worth a thumbnail. */
export function isBrokenRender(screenshot: StoryRenderHealth): boolean {
	return describeBrokenRender(screenshot).length > 0;
}

export function describeBrokenRender(screenshot: StoryRenderHealth): string[] {
	return [
		...(screenshot.ready ? [] : ['The story did not finish loading.']),
		...(screenshot.blank ? ['The first screen is blank.'] : []),
		...screenshot.runtimeErrors,
		...screenshot.blockErrors,
	]
		.slice(0, MAX_REPORTED_ERRORS)
		.map((problem) => problem.slice(0, MAX_REPORTED_ERROR_LENGTH));
}

function screenshotOptions(
	{ maxHeight, ...format }: StoryScreenshotCapture,
	width: number,
	contentHeight: number,
): ScreenshotOptions {
	if (!maxHeight) {
		return format;
	}
	const height = Math.max(1, Math.min(contentHeight, maxHeight));
	return { ...format, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height } };
}

function compactErrors(errors: string[]): string[] {
	const unique = [...new Set(errors)];
	return unique.filter((error) => !unique.some((other) => other !== error && other.startsWith(`${error}\n`)));
}

/** Headless Chrome on macOS can resolve the system copy of Borna to LastResort instead of using the CSS fallbacks. */
async function installBornaFonts(page: Page): Promise<void> {
	bornaFonts ??= loadBornaFonts();
	await page.evaluateOnNewDocument(
		(fonts) => {
			for (const { weight, source } of fonts) {
				document.fonts.add(new FontFace('Borna', source, { weight }));
			}
		},
		await bornaFonts,
	);
}

async function loadBornaFonts() {
	const root = staticRoot ?? fileURLToPath(new URL('../../../frontend/public/', import.meta.url));
	return Promise.all(
		Object.entries(BORNA_WEIGHTS).map(async ([name, weight]) => {
			const path = join(root, 'fonts', 'Borna', `Borna-${name}.otf`);
			const data = await readFile(path, 'base64').catch(() => null);
			const source = data ? `url(data:font/otf;base64,${data})` : 'local("Helvetica Neue"), local("Arial")';
			return { weight, source };
		}),
	);
}

function collectPageErrors(page: Page): string[] {
	const errors: string[] = [];
	page.on('pageerror', (error) => {
		errors.push(error instanceof Error ? error.message : String(error));
	});
	return errors;
}

/** The runtime posts errors caught by its React error boundary to its host; in a top-level page, that is itself. */
function listenToStoryErrors(errorsGlobal: string): void {
	const errors: string[] = [];
	Object.assign(globalThis, { [errorsGlobal]: errors });
	window.addEventListener('message', (event) => {
		const data = event.data as { type?: unknown; message?: unknown } | null;
		if (data?.type === 'nao-story:error' && typeof data.message === 'string') {
			errors.push(data.message);
		}
	});
}

/**
 * Runs inside the page, serialized by puppeteer: it must stay self-contained, without named inner functions.
 * Only what shows in the captured first screen counts; the story's frames and full-screen grounds are not content.
 * Block errors are looked for in the whole page when the capture goes past the first screen.
 */
function inspectContent({
	errorsGlobal,
	blockErrorSelector,
	frameSelector,
	scansWholePage,
}: {
	errorsGlobal: string;
	blockErrorSelector: string;
	frameSelector: string;
	scansWholePage: boolean;
}): PageContent {
	const errorBottom = scansWholePage ? Number.POSITIVE_INFINITY : innerHeight;
	const blockErrors = Array.from(document.querySelectorAll<HTMLElement>(blockErrorSelector))
		.filter((state) => {
			const rect = state.getBoundingClientRect();
			return (
				rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < errorBottom && rect.left < innerWidth
			);
		})
		.map((state) => (state.innerText ?? '').replace(/\s+/g, ' ').trim());
	const hasGraphics = Array.from(document.body.querySelectorAll('canvas, svg, img, video')).some((element) => {
		const rect = element.getBoundingClientRect();
		return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.left < innerWidth;
	});
	const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
	let hasText = false;
	while (!hasText && texts.nextNode()) {
		const range = document.createRange();
		range.selectNodeContents(texts.currentNode);
		hasText =
			Boolean(texts.currentNode.textContent?.trim()) &&
			Array.from(range.getClientRects()).some(
				(rect) => rect.width > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.left < innerWidth,
			);
	}
	const hasPaintedShapes = Array.from(document.body.querySelectorAll(`body *:not(${frameSelector})`)).some(
		(element) => {
			const rect = element.getBoundingClientRect();
			const isOnScreen =
				rect.width > 0 &&
				rect.height > 0 &&
				rect.bottom > 0 &&
				rect.top < innerHeight &&
				rect.left < innerWidth;
			const coversScreen = rect.width >= innerWidth && rect.height >= innerHeight;
			const style = getComputedStyle(element);
			const isPainted =
				style.backgroundImage !== 'none' ||
				(style.backgroundColor !== 'transparent' && style.backgroundColor !== 'rgba(0, 0, 0, 0)');
			return isOnScreen && !coversScreen && isPainted;
		},
	);
	return {
		blank: !hasText && !hasGraphics && !hasPaintedShapes,
		blockErrors: [...new Set(blockErrors)],
		storyErrors: ((globalThis as Record<string, unknown>)[errorsGlobal] as string[] | undefined) ?? [],
		contentHeight: Math.ceil(document.documentElement.getBoundingClientRect().height),
	};
}
