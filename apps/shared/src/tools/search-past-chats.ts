import z from 'zod/v3';

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 30;

export const description = [
	'Search the earlier chats of this project that the user can open: their own and the ones teammates shared with them.',
	'Use it when the question may already have been answered in an earlier chat, so you can reuse its SQL instead of redoing the analysis, or when the user refers to a past conversation.',
	'Matching is by plain keywords, not meaning: pass one or two short words likely to appear in the title or the messages (e.g. "revenue region"), and retry with synonyms ("sales") when nothing comes back.',
	'Returns the newest chats first. Call read_past_chat with a `chat_id` to read one.',
].join(' ');

const IsoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the YYYY-MM-DD format.');

export const InputSchema = z.object({
	query: z
		.string()
		.optional()
		.describe(
			'Keywords about the topic, separated by spaces. A chat matches when each of them appears in its title or messages. Omit to list the most recent chats.',
		),
	author: z
		.string()
		.optional()
		.describe(
			"Part of the author's name or email, to find the chats of a teammate. Put names here, never in `query`.",
		),
	updated_after: IsoDateSchema.optional().describe('Only chats active on or after this date (YYYY-MM-DD, UTC).'),
	updated_before: IsoDateSchema.optional().describe('Only chats active on or before this date (YYYY-MM-DD, UTC).'),
	limit: z
		.number()
		.int()
		.min(1)
		.max(MAX_LIMIT)
		.optional()
		.describe(`Maximum number of chats to return, ${DEFAULT_LIMIT} by default.`),
});

export const ChatSchema = z.object({
	chat_id: z.string(),
	title: z.string(),
	author: z.string(),
	is_own: z.boolean(),
	updated_at: z.string(),
	first_question: z.string().nullable(),
	share_id: z.string().nullable(),
	url: z.string(),
});

export const OutputSchema = z.object({
	_version: z.literal('1'),
	chats: z.array(ChatSchema),
});

export type Chat = z.infer<typeof ChatSchema>;
export type Input = z.infer<typeof InputSchema>;
export type Output = z.infer<typeof OutputSchema>;
