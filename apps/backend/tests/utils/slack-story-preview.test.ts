import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
	const screenshot = vi.fn(async () => Uint8Array.from(Buffer.from('preview')));
	const previewElement = { screenshot };
	const getPreviewElement = vi.fn(async (): Promise<typeof previewElement | null> => previewElement);
	const page = {
		setViewport: vi.fn(async () => {}),
		evaluateOnNewDocument: vi.fn(async () => {}),
		goto: vi.fn(async () => {}),
		waitForFunction: vi.fn(async () => {}),
		$: getPreviewElement,
		close: vi.fn(async () => {}),
	};
	return {
		page,
		previewElement,
		screenshot,
		newPage: vi.fn(async () => page),
	};
});

vi.mock('../../src/utils/headless-browser', () => ({
	getBrowser: vi.fn(async () => ({ newPage: mocks.newPage })),
}));

import { renderSlackStoryPreview } from '../../src/utils/slack-story-preview';

beforeEach(() => {
	vi.clearAllMocks();
	mocks.page.$.mockResolvedValue(mocks.previewElement);
});

describe('renderSlackStoryPreview', () => {
	it('injects the Story summary before loading and screenshots the preview element', async () => {
		const image = await renderSlackStoryPreview({
			title: 'Customer Breakdown',
			summary: { segments: [{ type: 'text', content: 'Summary' }] },
			queryData: {
				query_revenue: {
					columns: ['revenue'],
					data: [{ revenue: 42 }],
				},
			},
			frontendUrl: 'https://nao.example.com/chat/',
		});

		expect(mocks.page.setViewport).toHaveBeenCalledWith({
			width: 400,
			height: 200,
			deviceScaleFactor: 2,
		});
		expect(mocks.page.evaluateOnNewDocument).toHaveBeenCalledWith(expect.any(Function), {
			title: 'Customer Breakdown',
			summary: { segments: [{ type: 'text', content: 'Summary' }] },
			queryData: {
				query_revenue: {
					columns: ['revenue'],
					data: [{ revenue: 42 }],
				},
			},
			imageDataUrl: null,
		});
		expect(mocks.page.goto).toHaveBeenCalledWith('https://nao.example.com/slack-story-preview-image', {
			waitUntil: 'load',
			timeout: 30_000,
		});
		expect(mocks.page.waitForFunction).toHaveBeenCalledOnce();
		expect(mocks.screenshot).toHaveBeenCalledWith({ type: 'png' });
		expect(image).toEqual(Buffer.from('preview'));
		expect(mocks.page.close).toHaveBeenCalledOnce();
	});

	it('injects a custom Story thumbnail into the shared preview frame', async () => {
		await renderSlackStoryPreview({
			title: 'Custom Story',
			thumbnail: Buffer.from('custom-preview'),
			frontendUrl: 'https://nao.example.com/',
		});

		expect(mocks.page.evaluateOnNewDocument).toHaveBeenCalledWith(expect.any(Function), {
			title: 'Custom Story',
			summary: null,
			queryData: null,
			imageDataUrl: `data:image/webp;base64,${Buffer.from('custom-preview').toString('base64')}`,
		});
	});

	it('closes the page when the preview element is missing', async () => {
		mocks.page.$.mockResolvedValueOnce(null);

		await expect(
			renderSlackStoryPreview({
				title: 'Customer Breakdown',
				summary: { segments: [] },
				frontendUrl: 'https://nao.example.com/',
			}),
		).rejects.toThrow('Slack Story preview did not render');
		expect(mocks.page.close).toHaveBeenCalledOnce();
	});
});
