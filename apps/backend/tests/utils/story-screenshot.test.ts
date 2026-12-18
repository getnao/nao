import { STORY_PENDING_CHARTS_ATTRIBUTE } from '@nao/shared/story-app';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';

import { closeBrowser } from '../../src/utils/headless-browser';
import { isBrokenRender, renderStoryScreenshot } from '../../src/utils/story-screenshot';

const VIEWPORT = { width: 1280, height: 800 };

const isChromeAvailable = await import('../../src/utils/headless-browser')
	.then(({ getBrowser }) => getBrowser())
	.then(
		() => true,
		() => false,
	);

describe.skipIf(!isChromeAvailable)('rendering a story screenshot', () => {
	afterAll(async () => {
		await closeBrowser();
	});

	it('captures the first screen with the bundled heading font', async () => {
		const screenshot = await renderStoryScreenshot(
			readyPage(
				'<h1 style="font: 600 90px Borna, sans-serif"></h1>',
				`document.fonts.load('600 90px Borna').then(([face]) => {
					if (face?.status === 'loaded' && face.weight === '600') {
						document.querySelector('h1').textContent = 'Orders Performance Review';
					}
				});`,
			),
			VIEWPORT,
			[],
		);

		const metadata = await sharp(screenshot.image).metadata();
		expect(metadata).toMatchObject({ format: 'png', width: 1280, height: 800 });
		expect(screenshot.blank).toBe(false);
		expect(isBrokenRender(screenshot)).toBe(false);
	});

	it('is broken on runtime errors, including the ones the error boundary catches', async () => {
		const screenshot = await renderStoryScreenshot(
			readyPage(
				'<p>content</p>',
				`window.postMessage({ type: 'nao-story:error', message: 'boundary error' }, '*');
				window.postMessage({ type: 'nao-story:error', message: 'boundary error\\n    at Component' }, '*');
				setTimeout(() => { throw new Error('thrown error'); });`,
			),
			VIEWPORT,
			[],
		);

		expect(screenshot.runtimeErrors).toEqual(['thrown error', 'boundary error\n    at Component']);
		expect(isBrokenRender(screenshot)).toBe(true);
	});

	it('is broken when story-kit blocks show an error', async () => {
		const screenshot = await renderStoryScreenshot(
			readyPage(`
				<div class="nao-block__state nao-block__state--error">Query q1 is not part of this export.</div>
				<div class="nao-block__state">No rows.</div>
			`),
			VIEWPORT,
			[],
		);

		expect(screenshot.blockErrors).toEqual(['Query q1 is not part of this export.']);
		expect(isBrokenRender(screenshot)).toBe(true);
	});

	it('is broken on a blank page', async () => {
		const screenshot = await renderStoryScreenshot(readyPage(''), VIEWPORT, []);

		expect(screenshot.blank).toBe(true);
		expect(isBrokenRender(screenshot)).toBe(true);
	});

	it('is blank when its only content sits below the captured first screen', async () => {
		const screenshot = await renderStoryScreenshot(
			readyPage(`<div style="margin-top: ${VIEWPORT.height * 2}px">Below the fold</div>`),
			VIEWPORT,
			[],
		);

		expect(screenshot.blank).toBe(true);
	});

	it('keeps a story drawn only with CSS shapes', async () => {
		const screenshot = await renderStoryScreenshot(
			readyPage('<div style="width: 200px; height: 120px; background: #c2410c"></div>'),
			VIEWPORT,
			[],
		);

		expect(screenshot.blank).toBe(false);
	});

	it.each([
		{ capture: undefined, blockErrors: [] },
		{ capture: { type: 'jpeg' as const, maxHeight: VIEWPORT.height }, blockErrors: ['Lower error'] },
	])(
		'reports block errors below the first screen only when the capture goes past it: $capture',
		async ({ capture, blockErrors }) => {
			const screenshot = await renderStoryScreenshot(
				readyPage(
					`<p>content</p><div class="nao-block__state--error" style="margin-top: ${VIEWPORT.height * 2}px">Lower error</div>`,
				),
				VIEWPORT,
				[],
				capture,
			);

			expect(screenshot.blockErrors).toEqual(blockErrors);
		},
	);

	it.each([
		{ contentHeight: 1200, maxHeight: 4000, imageHeight: 1200 },
		{ contentHeight: 1200, maxHeight: 900, imageHeight: 900 },
	])(
		'captures a $contentHeight px page past the viewport up to $maxHeight px',
		async ({ contentHeight, maxHeight, imageHeight }) => {
			const screenshot = await renderStoryScreenshot(
				readyPage(`<div style="height: ${contentHeight}px">content</div>`),
				{ width: 400, height: 200 },
				[],
				{ type: 'jpeg', maxHeight },
			);

			expect(screenshot.contentHeight).toBe(contentHeight);
			expect(await sharp(screenshot.image).metadata()).toMatchObject({
				format: 'jpeg',
				width: 400,
				height: imageHeight,
			});
		},
	);

	it('measures the page at each requested width', async () => {
		const screenshot = await renderStoryScreenshot(
			readyPage(`<style>div { height: 250px; min-width: 400px } @media (max-width: 500px) { div { height: 300px } }</style>
				<div>content</div>`),
			{ width: 696, height: 200 },
			[],
			{ type: 'jpeg', maxHeight: 900, measuredWidths: [320, 696] },
		);

		expect(screenshot.measures).toEqual([
			{ width: 320, height: 300, overflows: true },
			{ width: 696, height: 250, overflows: false },
		]);
	});

	it.each([
		{ scroller: 'a scroll area of the page', className: 'calendar', overflows: true },
		{ scroller: 'a story-kit table', className: 'nao-table-display__scroll', overflows: false },
	])('tells whether $scroller scrolls sideways', async ({ className, overflows }) => {
		const screenshot = await renderStoryScreenshot(
			readyPage(
				`<div class="${className}" style="overflow-x: auto"><div style="min-width: 560px">content</div></div>`,
			),
			{ width: 696, height: 200 },
			[],
			{ type: 'jpeg', maxHeight: 900, measuredWidths: [320, 696] },
		);

		expect(screenshot.measures.map((measure) => measure.overflows)).toEqual([overflows, false]);
	});

	it('waits for chart plugins that are still drawing', async () => {
		const screenshot = await renderStoryScreenshot(
			readyPage(
				'',
				`document.documentElement.setAttribute('${STORY_PENDING_CHARTS_ATTRIBUTE}', '1');
				setTimeout(() => {
					document.body.insertAdjacentHTML('beforeend', '<p>drawn late</p>');
					document.documentElement.removeAttribute('${STORY_PENDING_CHARTS_ATTRIBUTE}');
				}, 3000);`,
			),
			VIEWPORT,
			[],
		);

		expect(screenshot.blank).toBe(false);
	});

	it('pages through a deck and reports how each slide is built and what does not fit', async () => {
		const frame = 'class="nao-slide" style="position: relative; width: 1280px; height: 720px; overflow: hidden"';
		const screenshot = await renderStoryScreenshot(
			readyPage(
				`<div data-nao-slide-index="0" style="display: contents">
					<div ${frame}><h2 class="nao-slide__title">Overview</h2>
						<div style="height: 40px; overflow: hidden"><p style="margin: 0; line-height: 20px">Row 1</p>
						<p style="margin: 0; line-height: 20px">Row 2</p><p style="margin: 0; line-height: 20px">Row 3</p></div>
					</div>
				</div>
				<div data-nao-slide-index="1" style="display: none">
					<div ${frame}>
						<div style="width: 80px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis">A label shortened on purpose</div>
						<canvas width="100" height="100" style="position: absolute; top: 700px; left: 0"></canvas>
					</div>
				</div>
				<div data-nao-slide-index="2" style="display: none"><div ${frame}>A</div><div ${frame}>B</div></div>
				<div data-nao-slide-index="3" style="display: none">Plain text</div>
				<div data-nao-slide-index="4" style="display: none">
					<div ${frame}><section class="nao-block" style="height: 50px"><canvas width="100" height="100" style="display: block"></canvas></section></div>
				</div>`,
				`const slots = document.querySelectorAll('[data-nao-slide-index]');
				let current = 0;
				window.addEventListener('keydown', (event) => {
					if (event.key === 'ArrowRight' && current < slots.length - 1) {
						slots[current].style.display = 'none';
						slots[++current].style.display = 'contents';
					}
				});`,
			),
			VIEWPORT,
			[],
			{ inspectDeck: true },
		);

		expect(screenshot.deck).toEqual([
			{ frames: [{ title: 'Overview', cutOffPx: expect.any(Number), cutOffText: 'Row 3' }] },
			{ frames: [{ title: '', cutOffPx: 80, cutOffText: '' }] },
			{
				frames: [
					{ title: '', cutOffPx: 0, cutOffText: '' },
					{ title: '', cutOffPx: 0, cutOffText: '' },
				],
			},
			{ frames: [] },
			{ frames: [{ title: '', cutOffPx: 50, cutOffText: '' }] },
		]);
	});

	it('is broken when the app never finishes mounting', { timeout: 60_000 }, async () => {
		const screenshot = await renderStoryScreenshot('<html><body><p>loading</p></body></html>', VIEWPORT, []);

		expect(screenshot.ready).toBe(false);
		expect(isBrokenRender(screenshot)).toBe(true);
	});
});

function readyPage(body: string, script = ''): string {
	return `<html><body style="margin: 0">${body}<script>
		document.documentElement.dataset.naoStoryReady = 'true';
		${script}
	</script></body></html>`;
}
