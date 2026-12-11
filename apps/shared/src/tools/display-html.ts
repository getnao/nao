import z from 'zod/v3';

export const FormatEnum = z.enum(['html', 'react']);

export const InputSchema = z.object({
	title: z.string().describe('Short title shown above the asset, like a chart title.'),
	format: FormatEnum.default('html').describe(
		'"html": an HTML fragment or page with inline <style> and <script type="module">. "react": the source of app.jsx, default-exporting a component built with @nao/story-kit blocks.',
	),
	code: z.string().describe('The whole source of the asset. To change an asset, call the tool again with all of it.'),
});

export const OutputSchema = z.object({
	_version: z.literal('1').optional(),
	success: z.boolean(),
	error: z.string().optional(),
	/** The built page, rendered by the chat and never sent back to the model. */
	app: z
		.discriminatedUnion('kind', [
			z.object({ kind: z.literal('react'), bundle: z.string() }),
			z.object({ kind: z.literal('html'), bundle: z.string(), pageShell: z.string() }),
		])
		.optional(),
});

export type Format = z.infer<typeof FormatEnum>;
export type Input = z.infer<typeof InputSchema>;
export type Output = z.infer<typeof OutputSchema>;
