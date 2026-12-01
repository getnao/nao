import { searchPastChats } from '@nao/shared/tools';

import { renderToModelOutput, SearchPastChatsOutput } from '../../components/tool-outputs';
import * as chatQueries from '../../queries/chat.queries';
import { toPastChatReference } from '../../utils/past-chats';
import { createTool } from '../../utils/tools';

const MAX_KEYWORDS = 8;

export default createTool<searchPastChats.Input, searchPastChats.Output>({
	description: searchPastChats.description,
	inputSchema: searchPastChats.InputSchema,
	outputSchema: searchPastChats.OutputSchema,
	execute: async (input, context) => {
		const chats = await chatQueries.searchPastChats(
			{ userId: context.userId, projectId: context.projectId },
			{
				keywords: toKeywords(input.query),
				author: input.author?.trim() || undefined,
				excludeChatId: context.chatId ?? null,
			},
		);
		return {
			_version: '1',
			chats: chats.map((chat) => ({
				...toPastChatReference(chat, context.userId),
				updated_at: chat.updatedAt.toISOString(),
			})),
		};
	},
	toModelOutput: ({ output }) => renderToModelOutput(SearchPastChatsOutput({ output }), output),
});

/** Punctuation splits words too: models often send "revenue, region" or a quoted phrase. */
function toKeywords(query: string | undefined): string[] {
	const words = (query ?? '')
		.toLowerCase()
		.split(/[^\p{L}\p{N}_]+/u)
		.filter(Boolean);
	return [...new Set(words)].slice(0, MAX_KEYWORDS);
}
