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
const DECK_SLOT_ATTRIBUTE = 'data-nao-slide-index';
const SLIDE_FRAME_SELECTOR = '.nao-slide';
const SLIDE_TITLE_SELECTOR = '.nao-slide__title';
const BLOCK_CARD_SELECTOR = '.nao-block';
const MAX_INSPECTED_SLIDES = 30;
const DECK_INSPECTION_BUDGET_MS = 20_000;
const SLIDE_SHOWN_TIMEOUT_MS = 5_000;
const SLIDE_SETTLE_MS = 300;
const CUT_OFF_TOLERANCE_PX = 2;
let bornaFonts: ReturnType<typeof loadBornaFonts> | undefined;

export interface StoryScreenshot {
	ready: boolean;
	blank: boolean;
	runtimeErrors: string[];
	blockErrors: string[];
	contentHeight: number;
	/** The page at each of the capture's `measuredWidths`. */
	measures: PageMeasure[];
	deck: DeckSlide[];
	image: Buffer;
}

type StoryRenderHealth = Pick<StoryScreenshot, 'ready' | 'blank' | 'runtimeErrors' | 'blockErrors'>;

export interface PageMeasure {
	width: number;
	height: number;
	overflows: boolean;
}

/**
 * `maxHeight` captures the whole page, past the viewport, up to that height. `inspectDeck` then pages through a slide
 * deck to report how each slide is built and what it cuts off.
 */
export interface StoryScreenshotCapture {
	type?: 'png' | 'jpeg';
	quality?: number;
	/** Device pixels per CSS pixel, 2 for an image that stays sharp in print. */
	scale?: number;
	maxHeight?: number;
	measuredWidths?: number[];
	inspectDeck?: boolean;
}

/** What one slide of the deck shows: the Slide frames it holds, a single one when the deck is well formed. */
export interface DeckSlide {
	frames: SlideFrame[];
}

export interface SlideFrame {
	title: string;
	cutOffPx: number;
	cutOffText: string;
}

interface PageContent {
	blank: boolean;
	blockErrors: string[];
	storyErrors: string[];
	contentHeight: number;
}

/**
 * Renders a self-contained story document and captures its first screen, with what went wrong while it rendered.
 * With `inspectDeck`, it then pages through a slide deck to report how each slide is built and what it cuts off.
 */
export async function renderStoryScreenshot(
	html: string,
	viewport: { width: number; height: number },
	fontStylesheets: string[],
	capture: StoryScreenshotCapture = {},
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
		const deck = ready && capture.inspectDeck ? await inspectDeck(page) : [];
		return {
			ready,
			blank: content.blank,
			runtimeErrors: compactErrors([...pageErrors, ...content.storyErrors]).slice(0, MAX_REPORTED_ERRORS),
			blockErrors: content.blockErrors,
			contentHeight: content.contentHeight,
			measures: await measureAtWidths(page, capture.measuredWidths ?? [], viewport.height),
			deck,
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
	{ type = 'png', quality, maxHeight }: StoryScreenshotCapture,
	width: number,
	contentHeight: number,
): ScreenshotOptions {
	const format = { type, quality };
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

/** Only the slide on screen is laid out, so the deck is paged through with the arrow key, as a viewer would. */
async function inspectDeck(page: Page): Promise<DeckSlide[]> {
	const slideCount = await page.evaluate(
		(selector) => document.querySelectorAll(selector).length,
		`[${DECK_SLOT_ATTRIBUTE}]`,
	);
	const slides: DeckSlide[] = [];
	const deadline = Date.now() + DECK_INSPECTION_BUDGET_MS;
	for (let index = 0; index < Math.min(slideCount, MAX_INSPECTED_SLIDES) && Date.now() < deadline; index++) {
		if (index > 0) {
			await page.keyboard.press('ArrowRight');
			if (!(await waitForSlideShown(page, index))) {
				break;
			}
			await delay(SLIDE_SETTLE_MS);
			await waitForChartsDrawn(page, Math.max(deadline - Date.now(), 1));
		}
		slides.push(
			await page.evaluate(inspectSlide, {
				slotSelector: deckSlotSelector(index),
				frameSelector: SLIDE_FRAME_SELECTOR,
				titleSelector: SLIDE_TITLE_SELECTOR,
				blockSelector: BLOCK_CARD_SELECTOR,
				tolerancePx: CUT_OFF_TOLERANCE_PX,
			}),
		);
	}
	return slides;
}

async function waitForSlideShown(page: Page, index: number): Promise<boolean> {
	return page
		.waitForFunction(
			(selector: string) => {
				const slot = document.querySelector(selector);
				return slot !== null && getComputedStyle(slot).display !== 'none';
			},
			{ timeout: SLIDE_SHOWN_TIMEOUT_MS },
			deckSlotSelector(index),
		)
		.then(
			() => true,
			() => false,
		);
}

function deckSlotSelector(index: number): string {
	return `[${DECK_SLOT_ATTRIBUTE}="${index}"]`;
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

/**
 * Runs inside the page, serialized by puppeteer: it must stay self-contained, without named inner functions.
 * Content is cut off past its Slide frame, a clipping ancestor or its block's card, which it spills over when squeezed.
 * Text ending in an ellipsis is shortened on purpose, so only its height counts.
 */
function inspectSlide({
	slotSelector,
	frameSelector,
	titleSelector,
	blockSelector,
	tolerancePx,
}: {
	slotSelector: string;
	frameSelector: string;
	titleSelector: string;
	blockSelector: string;
	tolerancePx: number;
}): DeckSlide {
	const frames = Array.from(
		document.querySelector(slotSelector)?.querySelectorAll<HTMLElement>(frameSelector) ?? [],
	).filter((frame) => !frame.parentElement?.closest(frameSelector));
	return {
		frames: frames.map((frame) => {
			const frameRect = frame.getBoundingClientRect();
			const scale = frameRect.width / frame.offsetWidth || 1;
			const contents: { clipFrom: Element | null; rect: DOMRect; text: string }[] = [];
			for (const graphic of Array.from(frame.querySelectorAll('canvas, svg, img, video'))) {
				if (!graphic.parentElement?.closest('svg') && getComputedStyle(graphic).visibility === 'visible') {
					contents.push({ clipFrom: graphic.parentElement, rect: graphic.getBoundingClientRect(), text: '' });
				}
			}
			const texts = document.createTreeWalker(frame, NodeFilter.SHOW_TEXT);
			while (texts.nextNode()) {
				const parent = texts.currentNode.parentElement;
				const text = texts.currentNode.textContent?.trim() ?? '';
				if (!parent || !text || parent.closest('svg') || getComputedStyle(parent).visibility !== 'visible') {
					continue;
				}
				const range = document.createRange();
				range.selectNodeContents(texts.currentNode);
				for (const rect of Array.from(range.getClientRects())) {
					contents.push({ clipFrom: parent, rect, text });
				}
			}
			let cutOffPx = 0;
			let cutOffText = '';
			for (const { clipFrom, rect, text } of contents) {
				if (rect.width === 0 || rect.height === 0) {
					continue;
				}
				let { top, right, bottom, left } = frameRect;
				let isEllipsis = false;
				for (let ancestor = clipFrom; ancestor && ancestor !== frame; ancestor = ancestor.parentElement) {
					const style = getComputedStyle(ancestor);
					const isBoundary =
						style.overflowX !== 'visible' ||
						style.overflowY !== 'visible' ||
						ancestor.matches(blockSelector);
					if (!isBoundary) {
						continue;
					}
					const clip = ancestor.getBoundingClientRect();
					top = Math.max(top, clip.top);
					right = Math.min(right, clip.right);
					bottom = Math.min(bottom, clip.bottom);
					left = Math.max(left, clip.left);
					isEllipsis ||= style.textOverflow === 'ellipsis';
				}
				const vertical = Math.max(top - rect.top, rect.bottom - bottom);
				const horizontal = isEllipsis ? 0 : Math.max(left - rect.left, rect.right - right);
				const hiddenPx = Math.max(vertical, horizontal) / scale;
				if (hiddenPx > tolerancePx && hiddenPx > cutOffPx) {
					cutOffPx = hiddenPx;
					cutOffText = text;
				}
			}
			return {
				title: frame.querySelector(titleSelector)?.textContent?.trim() ?? '',
				cutOffPx: Math.round(cutOffPx),
				cutOffText,
			};
		}),
	};
}
