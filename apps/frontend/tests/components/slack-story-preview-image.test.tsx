// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SlackStoryPreviewImage } from '@/components/slack-story-preview-image';

vi.mock('@/components/story-thumbnail', () => ({
	StoryThumbnail: ({ queryData }: { queryData: unknown }) => (
		<div data-testid='story-thumbnail' data-query-data={JSON.stringify(queryData)} />
	),
}));

beforeEach(() => {
	window.__NAO_STORY_PREVIEW__ = {
		title: 'Customer Breakdown',
		summary: { segments: [{ type: 'text', content: 'Summary' }] },
		queryData: {
			query_revenue: {
				columns: ['revenue'],
				data: [{ revenue: 42 }],
			},
		},
		imageDataUrl: null,
	};
	Object.defineProperty(document, 'fonts', {
		configurable: true,
		value: { ready: Promise.resolve() },
	});
	Object.defineProperty(HTMLImageElement.prototype, 'decode', {
		configurable: true,
		value: vi.fn(async () => {}),
	});
});

afterEach(() => {
	cleanup();
	delete window.__NAO_STORY_PREVIEW__;
	delete document.documentElement.dataset.naoStoryPreviewReady;
	delete (HTMLImageElement.prototype as { decode?: unknown }).decode;
});

describe('SlackStoryPreviewImage', () => {
	it('renders the preview label and signals when fonts are ready', async () => {
		const { container } = render(<SlackStoryPreviewImage />);

		expect(screen.getByTestId('story-thumbnail').dataset.queryData).toBe(
			'{"query_revenue":{"columns":["revenue"],"data":[{"revenue":42}]}}',
		);
		expect(screen.getByText('Customer Breakdown')).toBeTruthy();
		expect(screen.getByText('Story preview — open in nao to view the full story')).toBeTruthy();
		expect(container.querySelector('[data-slack-story-preview]')).not.toBeNull();
		await waitFor(() => {
			expect(document.documentElement.dataset.naoStoryPreviewReady).toBe('true');
		});
	});

	it('frames a custom Story thumbnail with the preview label', async () => {
		window.__NAO_STORY_PREVIEW__ = {
			title: 'Custom Story',
			summary: null,
			queryData: null,
			imageDataUrl: 'data:image/webp;base64,cHJldmlldw==',
		};

		render(<SlackStoryPreviewImage />);

		expect(screen.queryByTestId('story-thumbnail')).toBeNull();
		expect(document.querySelector('img')?.getAttribute('src')).toBe('data:image/webp;base64,cHJldmlldw==');
		expect(screen.getByText('Custom Story')).toBeTruthy();
		await waitFor(() => {
			expect(document.documentElement.dataset.naoStoryPreviewReady).toBe('true');
		});
	});
});
