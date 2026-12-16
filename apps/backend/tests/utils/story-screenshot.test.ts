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

	it('ignores block errors outside the captured first screen', async () => {
		const screenshot = await renderStoryScreenshot(
			readyPage(
				`<p>content</p><div class="nao-block__state--error" style="margin-top: ${VIEWPORT.height * 2}px">Hidden error</div>`,
			),
			VIEWPORT,
			[],
		);

		expect(screenshot.blockErrors).toEqual([]);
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
