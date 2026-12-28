import z from 'zod/v3';

export const MAX_PAGE_CODE_LENGTH = 200_000;

export const InputSchema = z.object({
	code: z
		.string()
		.min(1)
		.max(MAX_PAGE_CODE_LENGTH)
		.describe("The page's app.jsx: it default-exports the root React component, like a custom story's app.jsx."),
});

export const OutputSchema = z.object({
	_version: z.literal('1'),
	preview_id: z
		.string()
		.optional()
		.describe('Pass it to page_render to show the page; absent when it did not build.'),
	errors: z.array(z.string()).describe('Build and runtime errors; empty when the page rendered cleanly.'),
	content_height: z.number().optional(),
	preview_unavailable: z.string().optional().describe('Why the page built but could not be rendered headless.'),
});

export type Input = z.infer<typeof InputSchema>;
export type Output = z.infer<typeof OutputSchema>;
