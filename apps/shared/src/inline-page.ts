import type { StoryTheme, StoryThemeMode } from './story-theme';
import { DEFAULT_STORY_THEME_PAIR } from './story-theme';

/** Width of a reply in the chat, where an inline page sits. */
export const INLINE_PAGE_WIDTH = 696;

/** The frame overhangs the reply on both sides by this much, as a chart of the chat does, so a block's card can too. */
export const INLINE_PAGE_GUTTER = 12;
/** Room above and below a block's card, which the frame keeps at its top and bottom too. */
const CARD_PADDING_Y = 8;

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

/** Loaded after the kit's styles: blocks look like the charts of the chat, their content in line with the reply. */
export const INLINE_PAGE_STYLES = `
html,body,#root{min-height:0}
html,body{background:transparent}
body{padding:${CARD_PADDING_Y}px ${INLINE_PAGE_GUTTER}px}
p{margin:0}
h1,h2,h3,h4{font-size:16px;font-weight:600;line-height:1.5}
.nao-block{position:relative;gap:8px;padding:0;background:transparent;border:0;border-radius:0}
.nao-block::before{content:'';position:absolute;inset:-${CARD_PADDING_Y}px -${INLINE_PAGE_GUTTER}px;border:1px solid transparent;border-radius:10px;pointer-events:none;transition:border-color .15s}
.nao-block .nao-block::before{display:none}
.nao-block:has(>.nao-block__header .nao-block__actions):hover::before{border-color:var(--border)}
.nao-block__header{align-items:center;min-height:24px}
.nao-block__title{font-size:14px;font-weight:500;line-height:20px}
.nao-block__actions{gap:4px;opacity:0;transition:opacity .15s}
.nao-block:hover .nao-block__actions,.nao-block__actions:focus-within,.nao-block:not([data-nao-block-view=visual]) .nao-block__actions{opacity:1}
.nao-block__action{width:24px;height:24px;color:color-mix(in srgb, var(--muted-foreground) 70%, transparent)}
.nao-block__action svg{width:12px;height:12px;stroke-width:2.25}
.nao-block__action:hover,.nao-block__action[aria-pressed=true]{color:color-mix(in srgb, var(--muted-foreground) 70%, transparent);background:color-mix(in srgb, var(--accent) 70%, transparent)}
.nao-block:not([data-nao-block-view=visual]){gap:0}
.nao-block:not([data-nao-block-view=visual])::before{border-color:var(--border)}
.nao-block:not([data-nao-block-view=visual])>.nao-block__header{margin:-${CARD_PADDING_Y}px -${INLINE_PAGE_GUTTER}px 0;padding:${CARD_PADDING_Y}px ${INLINE_PAGE_GUTTER}px;border-bottom:1px solid var(--border)}
.nao-block:not([data-nao-block-view=visual])>.nao-block__body{margin:0 -${INLINE_PAGE_GUTTER - 1}px -${CARD_PADDING_Y - 1}px;border-radius:0 0 9px 9px}
.nao-block:not([data-nao-block-view=visual]) .nao-table-display__scroll{border-top:0}
.nao-table-display td{font-family:'Geist Mono',ui-monospace,monospace}
.nao-sql{flex:1;max-height:none;font-family:'Geist Mono',ui-monospace,monospace;border:0;border-radius:0}
.nao-table--fill thead th{line-height:16px}
.nao-table--fill .nao-table-display__sort svg{margin:0}
.nao-table--fill .nao-table-display__sort svg+svg{margin-top:-4px}
.nao-kpi{gap:2px}
.nao-kpi .nao-block__header{min-height:0}
.nao-kpi .nao-block__actions{position:absolute;top:-2px;right:0;z-index:1;padding-left:16px;background:linear-gradient(to right,transparent,var(--background) 16px)}
.nao-kpi .nao-block__title{font-size:13px;font-weight:400;color:var(--muted-foreground)}
.nao-kpi-card__value{font-size:24px}
.nao-kpi-card__comparison{margin-top:2px;font-size:12px}
.nao-chart .recharts-cartesian-axis-line{display:none}
.nao-chips{gap:2px}
.nao-chip{min-height:26px;padding:0 10px;font-size:12px;color:var(--muted-foreground);background:transparent;border-color:transparent}
.nao-chip[aria-pressed=true],.nao-chip[aria-selected=true]{color:var(--foreground);background:var(--muted);border-color:transparent}
`;
