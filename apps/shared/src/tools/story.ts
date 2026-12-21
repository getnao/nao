import z from 'zod/v3';

export const MENTION_ID = '__story__';
export const CUSTOM_MENTION_ID = '__custom_story__';
export const MENTION_TRIGGER = '#';

/** The language of a fenced code block that holds a dbt Charts board, in a story or a chat message. */
export const BOARD_LANGUAGE = 'dbt-charts';

export const FileSchema = z.object({
	path: z.string().describe('Path relative to the story root, e.g. "app.jsx" or "components/kpi.jsx".'),
	content: z.string(),
});

export const InputSchema = z.object({
	action: z
		.enum(['create', 'update', 'replace', 'publish', 'delete_files', 'revert', 'check'])
		.describe(
			'The operation. "check" reports the latest data refresh errors of the published story, plus runtime and data-block errors for custom stories; use it when the user says a story is broken. Custom stories only: "publish" builds the draft files under /stories/<id>/ and, if they compile, snapshots them into a new version (build errors come back in build_errors and nothing is published); "delete_files" removes "paths" from the draft; "revert" resets the whole draft to the latest published version, or to "version" — publish afterwards to make an older version live again.',
		),
	id: z
		.string()
		.optional()
		.describe('The id of the story to act on. Omit it for "create", which returns the new id.'),
	title: z.string().optional().describe('A concise, descriptive title for the story. Required for "create".'),
	format: z
		.enum(['classic', 'custom'])
		.optional()
		.describe(
			'Only for "create": "classic" (default) for a markdown story, "custom" for a source-based app under /stories/<id>/.',
		),
	files: z
		.array(FileSchema)
		.optional()
		.describe(
			'Only for "create" with format "custom": the initial draft files. Omit to start from the story-kit starter app (nao.json, app.jsx, app.css).',
		),
	page: z
		.string()
		.optional()
		.describe(
			'Only for "create": the preview_id of an inline page of this chat. The story is a custom one whose draft is the page\'s app.jsx, so "format" and "files" are not needed; "publish" it next.',
		),
	code: z
		.string()
		.optional()
		.describe('The markdown content. Required for "create" (initial content) and "replace" (new content).'),
	paths: z
		.array(z.string())
		.optional()
		.describe(
			'Only for "delete_files": the draft files to remove, relative to the story root (e.g. "old-chart.jsx").',
		),
	version: z
		.number()
		.int()
		.positive()
		.optional()
		.describe('Only for "revert": the published version to reset the draft to. Defaults to the latest one.'),
	search: z.string().optional().describe('The exact text to find in the current story code. Required for "update".'),
	replace: z.string().optional().describe('The replacement text. Required for "update".'),
});

export const OutputSchema = z.object({
	_version: z.literal('1').optional(),
	success: z.boolean(),
	id: z.string().describe('The slug of the story, which the UI opens it by.'),
	version: z.number(),
	code: z.string().describe('The full story code after the operation.'),
	title: z.string(),
	format: z.enum(['classic', 'custom']).optional(),
	files: z.array(z.string()).optional().describe('Paths of the draft files of a custom story.'),
	error: z.string().optional(),
	template_warnings: z.array(z.string()).optional(),
	unlinked_tables: z
		.number()
		.optional()
		.describe('How many Markdown tables of a classic story are not linked to a query.'),
	board_reports: z
		.array(z.string())
		.optional()
		.describe('What each dbt Charts board of the story draws, or why it cannot be drawn.'),
	build_errors: z.array(z.string()).optional().describe('Why a custom story failed to build; nothing was published.'),
	render_errors: z
		.array(z.string())
		.optional()
		.describe(
			'Errors found while rendering the published story: runtime and data-block errors of a custom story, or charts and maps of a classic story that use columns their query does not return.',
		),
	refresh_errors: z.array(z.string()).optional().describe("Errors from the story's latest failed data refresh."),
	message: z.string().optional().describe('What the action did to a custom story draft, and what to do next.'),
	story_chat_id: z
		.string()
		.optional()
		.describe(
			'Only set when the story belongs to another conversation: the chat holding its versions, where the UI opens it.',
		),
	story_id: z.string().optional().describe('The id of the story.'),
});

/** "create" names a story after its title, so the UI can open it while the call still streams. */
export function toStorySlug(title: string): string {
	const slug = title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '');
	return slug || `untitled-${hashTitle(title)}`;
}

/** FNV-1a, so a title without latin letters or digits gets the same slug on the server and in the UI. */
function hashTitle(title: string): string {
	let hash = 0x811c9dc5;
	for (const character of title) {
		hash = Math.imul(hash ^ character.codePointAt(0)!, 0x01000193) >>> 0;
	}
	return hash.toString(36);
}

export type Input = z.infer<typeof InputSchema>;
export type Output = z.infer<typeof OutputSchema>;
export type File = z.infer<typeof FileSchema>;
