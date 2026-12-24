import { describe, expect, it } from 'vitest';

import { inlinePageHeightAt, inlinePageTheme } from '../src/inline-page';
import { DEFAULT_STORY_THEME, DEFAULT_STORY_THEME_PAIR } from '../src/story-theme';

describe('inlinePageHeightAt', () => {
	it.each([
		{ width: 320, height: 500 },
		{ width: 410, height: 450 },
		{ width: 500, height: 400 },
		{ width: 696, height: 300 },
		{ width: 200, height: 500, case: 'narrower than measured' },
		{ width: 900, height: 300, case: 'wider than measured' },
	])('gives $height px at $width px', ({ width, height }) => {
		const heights: [number, number][] = [
			[320, 500],
			[500, 400],
			[696, 300],
		];
		expect(inlinePageHeightAt(heights, width)).toBe(height);
	});

	it('has no height for a page that was not measured', () => {
		expect(inlinePageHeightAt([], 696)).toBeUndefined();
	});
});

describe('inlinePageTheme', () => {
	it('keeps the accent and chart colours of the project on the type and surfaces of the chat', () => {
		const project = {
			...DEFAULT_STORY_THEME,
			accent: { color: '#aa0000', ink: '#ffffff' },
			charts: { ...DEFAULT_STORY_THEME.charts, series: ['#aa0000', '#00aa00', '#0000aa'] },
			text: { ...DEFAULT_STORY_THEME.text, bodyFont: 'Papyrus', bodySize: 20 },
			block: { ...DEFAULT_STORY_THEME.block, background: '#ffeecc', borderWidth: 2 },
		};
		const chat = DEFAULT_STORY_THEME_PAIR.dark;

		const theme = inlinePageTheme(project, 'dark');

		expect(theme.accent).toEqual(project.accent);
		expect(theme.charts).toEqual(project.charts);
		expect(theme.surfaces).toEqual(chat.surfaces);
		expect(theme.block).toMatchObject({ background: chat.surfaces.page, borderWidth: 0 });
		expect(theme.text).toMatchObject({ bodySize: 16, headingFont: theme.text.bodyFont });
		expect(theme.text.bodyFont).toContain('Geist');
	});
});
