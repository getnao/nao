import { describe, expect, it } from 'vitest';

import {
	CHART_SERIES_CSS_SLOTS,
	chartSeriesCssVars,
	DEFAULT_STORY_THEME,
	storyThemeToCssVars,
} from '../src/story-theme';

describe('chartSeriesCssVars', () => {
	it('maps the palette onto --chart-1 through --chart-12, wrapping when it is shorter', () => {
		const vars = chartSeriesCssVars(['#111111', '#222222', '#333333']);

		expect(vars['--chart-1']).toBe('#111111');
		expect(vars['--chart-3']).toBe('#333333');
		expect(vars['--chart-4']).toBe('#111111');
		expect(vars['--chart-12']).toBe('#333333');
		expect(Object.keys(vars)).toHaveLength(CHART_SERIES_CSS_SLOTS);
	});

	it('leaves the tokens unset when the palette is empty', () => {
		expect(chartSeriesCssVars([])).toEqual({});
	});
});

describe('storyThemeToCssVars', () => {
	it('exposes the series palette as the chart colour tokens', () => {
		const series = DEFAULT_STORY_THEME.charts.series;
		const vars = storyThemeToCssVars(DEFAULT_STORY_THEME);

		expect(vars['--chart-1']).toBe(series[0]);
		expect(vars['--chart-12']).toBe(series[11 % series.length]);
	});

	it.each([
		['opens onto the page when tabs have borders', 1, '#ffffff'],
		['matches the hovered add button when tabs have no border', 0, 'color-mix(in srgb,#ffffff 50%,#dddddd)'],
	])('draws the virtual tab so it %s', (_label, borderWidth, expected) => {
		const theme = {
			...DEFAULT_STORY_THEME,
			surfaces: { ...DEFAULT_STORY_THEME.surfaces, page: '#ffffff', sunken: '#eeeeee' },
			block: { ...DEFAULT_STORY_THEME.block, background: '#dddddd', borderWidth },
		};

		expect(storyThemeToCssVars(theme)['--story-virtual-tab-bg']).toBe(expected);
	});
});
