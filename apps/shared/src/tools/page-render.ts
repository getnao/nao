import z from 'zod/v3';

/** Rows of a query an inline page receives: it shows an analysis, so the SQL should aggregate. */
export const MAX_INLINE_PAGE_ROWS = 5_000;

/** The one file of an inline page, which becomes the custom story's app.jsx when the page is saved as a story. */
export const PAGE_ENTRY_PATH = 'app.jsx';

export const InputSchema = z.object({
	title: z
		.string()
		.min(1)
		.max(200)
		.describe('Short name of the page, kept if it is saved as a story. It is not shown in the conversation.'),
	preview_id: z.string().describe('The preview_id page_preview returned for the page.'),
});

export const PageChartSchema = z.object({
	title: z.string().optional(),
	kind: z.string().describe('The chart type, or `table` or `map`.'),
});

export const OutputSchema = z.object({
	_version: z.literal('1'),
	errors: z.array(z.string()),
	app: z
		.object({ kind: z.literal('react'), bundle: z.string() })
		.optional()
		.describe('The built page; absent when it could not be shown.'),
	heights: z
		.array(z.tuple([z.number(), z.number()]))
		.optional()
		.describe('Height of the page at a few widths, so the chat reserves its space before it loads.'),
	code: z.string().optional().describe('The source of the page, kept so it can be saved as a story.'),
	charts: z
		.array(PageChartSchema)
		.optional()
		.describe('The charts, KPIs, tables and maps of the page, in order, listed in the overview of the chat.'),
	revision: z.number().int().optional().describe('Goes up each time the user edits a block of the shown page.'),
});

export type Input = z.infer<typeof InputSchema>;
export type Output = z.infer<typeof OutputSchema>;
export type PageChart = z.infer<typeof PageChartSchema>;
