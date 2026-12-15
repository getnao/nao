import type { StoryTheme, StoryThemeMode } from './story-theme';
import { DEFAULT_STORY_THEME_PAIR } from './story-theme';

/** Width of a reply in the chat, where an inline page sits. */
export const INLINE_PAGE_WIDTH = 696;

/** Same URL as the app's own font link, as a sandboxed frame does not inherit the faces of the chat. */
const CHAT_FONT_STYLESHEET =
	'https://fonts.googleapis.com/css2?family=Geist+Mono:wght@100..900&family=Geist:wght@100..900&display=swap';
const CHAT_LINE_HEIGHT = 1.5;

/** Heights of a page measured at a few widths, as `[width, height]` in pixels, by ascending width. */
export type InlinePageHeights = [number, number][];

/**
 * An inline page reads as part of the reply, so it takes the chat's type and surfaces.
 * Only the accent and chart colours come from the project's story theme.
 */
export function inlinePageTheme(projectTheme: StoryTheme | null, mode: StoryThemeMode): StoryTheme {
	const chat = DEFAULT_STORY_THEME_PAIR[mode];
	const { accent, charts } = projectTheme ?? chat;
	return {
		...chat,
		accent,
		charts,
		text: {
			...chat.text,
			bodyColor: chat.text.headingColor,
			headingFont: chat.text.bodyFont,
			fontStylesheets: [CHAT_FONT_STYLESHEET],
			lineHeight: CHAT_LINE_HEIGHT,
		},
		block: { ...chat.block, background: chat.surfaces.page },
		table: { ...chat.table, background: chat.surfaces.page },
	};
}

/** The height a page will take at this width, read between the two closest measures. */
export function inlinePageHeightAt(heights: InlinePageHeights, width: number): number | undefined {
	const above = heights.find(([measuredWidth]) => measuredWidth >= width) ?? heights.at(-1);
	const below = heights.filter(([measuredWidth]) => measuredWidth <= width).at(-1) ?? heights[0];
	if (!above || !below) {
		return undefined;
	}
	const span = above[0] - below[0];
	const progress = span === 0 ? 0 : (width - below[0]) / span;
	return Math.round(below[1] + (above[1] - below[1]) * progress);
}

/** Loaded after the kit's styles: blocks lose their card, so their edges line up with the text of the reply. */
export const INLINE_PAGE_STYLES = `
html,body,#root{min-height:0}
html,body{background:transparent}
p{margin:0}
h1,h2,h3,h4{font-size:16px;font-weight:600;line-height:1.5}
.nao-block{padding:0;background:transparent;border:0;border-radius:0}
.nao-block__header{min-height:22px}
.nao-block__title{font-size:14px;font-weight:500;line-height:22px}
.nao-block__actions{opacity:0;transition:opacity .15s}
.nao-block:hover .nao-block__actions,.nao-block__actions:focus-within,.nao-block__actions:has([aria-pressed=true]){opacity:1}
.nao-kpi{gap:2px}
.nao-kpi .nao-block__title{font-size:13px;font-weight:400;color:var(--muted-foreground)}
.nao-kpi-card__value{font-size:24px}
.nao-kpi-card__comparison{margin-top:2px;font-size:12px}
.nao-chart .recharts-cartesian-axis-line{display:none}
.nao-chips{gap:2px}
.nao-chip{min-height:26px;padding:0 10px;font-size:12px;color:var(--muted-foreground);background:transparent;border-color:transparent}
.nao-chip[aria-pressed=true],.nao-chip[aria-selected=true]{color:var(--foreground);background:var(--muted);border-color:transparent}
`;
