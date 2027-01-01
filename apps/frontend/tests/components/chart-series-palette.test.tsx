// @vitest-environment jsdom

import { DEFAULT_STORY_THEME_PAIR } from '@nao/shared/story-theme';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createTestQueryClient } from '../helpers/query-client';
import type { ReactNode } from 'react';
import type { StoryThemePair } from '@nao/shared/story-theme';
import { ChartSeriesPalette } from '@/components/chart-series-palette';

const mocks = vi.hoisted(() => ({ theme: null as StoryThemePair | null }));

vi.mock('@/main', () => ({
	trpc: {
		storyTheme: {
			getActive: {
				queryOptions: () => ({
					queryKey: ['storyTheme.getActive'],
					queryFn: async () => ({ theme: mocks.theme, thumbnailFingerprint: '' }),
					initialData: { theme: mocks.theme, thumbnailFingerprint: '' },
					staleTime: Infinity,
				}),
			},
		},
	},
}));

afterEach(() => {
	cleanup();
	mocks.theme = null;
	document.getElementById('nao-chart-series-palette')?.remove();
});

it('applies the active light and dark series palettes as chart colour tokens', () => {
	mocks.theme = {
		light: {
			...DEFAULT_STORY_THEME_PAIR.light,
			charts: { ...DEFAULT_STORY_THEME_PAIR.light.charts, series: ['#aa0000', '#00aa00', '#0000aa'] },
		},
		dark: {
			...DEFAULT_STORY_THEME_PAIR.dark,
			charts: { ...DEFAULT_STORY_THEME_PAIR.dark.charts, series: ['#ff8888', '#88ff88', '#8888ff'] },
		},
	};

	renderPalette();

	const style = document.getElementById('nao-chart-series-palette');
	expect(style?.textContent).toContain('--chart-1: #aa0000');
	expect(style?.textContent).toContain('.dark');
	expect(style?.textContent).toContain('--chart-1: #ff8888');
	expect(style?.textContent).toContain('--chart-12: #0000aa');
});

it('does not inject tokens when no story theme is applied', () => {
	mocks.theme = null;
	renderPalette();
	expect(document.getElementById('nao-chart-series-palette')).toBeNull();
});

it('clears the tokens when the palette unmounts', () => {
	mocks.theme = DEFAULT_STORY_THEME_PAIR;
	const { unmount } = renderPalette();
	expect(document.getElementById('nao-chart-series-palette')).not.toBeNull();

	unmount();
	expect(document.getElementById('nao-chart-series-palette')).toBeNull();
});

function renderPalette() {
	return render(paletteTree());
}

function paletteTree(): ReactNode {
	return (
		<QueryClientProvider client={createTestQueryClient()}>
			<ChartSeriesPalette />
		</QueryClientProvider>
	);
}
