import z from 'zod/v3';

export const description = [
	'Read an earlier chat found with search_past_chats: its latest questions, its answers, the queries it ran and the charts it drew.',
	'Past query results are never included. Re-run a query with execute_sql (or execute_semantic_query) before stating any number from it, and trust your own result over a number quoted in the past chat: the data may have changed and the user may see different rows than its author.',
	'When you reuse a past chat, say so and link it.',
].join(' ');

export const InputSchema = z.object({
	chat_id: z.string().describe('The `chat_id` of a chat returned by search_past_chats.'),
});

export const QuerySchema = z.object({
	query_id: z.string().nullable(),
	name: z.string().nullable(),
	database_id: z.string().nullable(),
	sql: z.string().nullable(),
	semantic_query: z.record(z.unknown()).nullable(),
});

export const ChartSchema = z.object({
	query_id: z.string().nullable(),
	settings: z.record(z.unknown()),
});

export const MessageSchema = z.object({
	role: z.enum(['user', 'assistant']),
	text: z.string().nullable(),
	queries: z.array(QuerySchema),
	charts: z.array(ChartSchema),
});

export const OutputSchema = z.object({
	_version: z.literal('1'),
	chat_id: z.string(),
	title: z.string(),
	author: z.string(),
	url: z.string(),
	messages: z.array(MessageSchema),
});

export type Query = z.infer<typeof QuerySchema>;
export type Chart = z.infer<typeof ChartSchema>;
export type Message = z.infer<typeof MessageSchema>;
export type Input = z.infer<typeof InputSchema>;
export type Output = z.infer<typeof OutputSchema>;
