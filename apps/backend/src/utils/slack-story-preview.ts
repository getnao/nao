import type { StorySummary } from '@nao/shared/types';

import { getBrowser } from './headless-browser';
import type { StoryQueryDataMap } from './story-query-data';

const PREVIEW_WIDTH = 400;
const PREVIEW_HEIGHT = 200;
const PREVIEW_READY_TIMEOUT_MS = 20_000;

export async function renderSlackStoryPreview({
	title,
	summary,
	queryData,
	thumbnail,
	frontendUrl,
}: {
	title: string;
	summary?: StorySummary;
	queryData?: StoryQueryDataMap | null;
	thumbnail?: Buffer;
	frontendUrl: string;
}): Promise<Buffer> {
	const browser = await getBrowser();
	const page = await browser.newPage();

	try {
		await page.setViewport({
			width: PREVIEW_WIDTH,
			height: PREVIEW_HEIGHT,
			deviceScaleFactor: 2,
		});
		await page.evaluateOnNewDocument(
			(preview) => {
				Object.assign(globalThis, {
					__NAO_STORY_PREVIEW__: preview,
				});
			},
			{
				title,
				summary: thumbnail ? null : (summary ?? { segments: [] }),
				queryData: thumbnail ? null : (queryData ?? null),
				imageDataUrl: thumbnail ? `data:image/webp;base64,${thumbnail.toString('base64')}` : null,
			},
		);
		const previewUrl = new URL('/slack-story-preview-image', frontendUrl).toString();
		await page.goto(previewUrl, {
			waitUntil: 'load',
			timeout: 30_000,
		});
		await page.waitForFunction(() => document.documentElement.dataset.naoStoryPreviewReady === 'true', {
			timeout: PREVIEW_READY_TIMEOUT_MS,
		});
		const preview = await page.$('[data-slack-story-preview]');
		if (!preview) {
			throw new Error('Slack Story preview did not render');
		}
		return Buffer.from(await preview.screenshot({ type: 'png' }));
	} finally {
		await page.close();
	}
}
