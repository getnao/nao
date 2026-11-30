import { searchPastChats } from '@nao/shared/tools';

import { renderToModelOutput, SearchPastChatsOutput } from '../../components/tool-outputs';
import * as chatQueries from '../../queries/chat.queries';
import { isValidIsoDateString, toUtcDayEnd, toUtcDayStart } from '../../utils/date';
import { canReadOthersAnswers, toPastChatLink } from '../../utils/past-chats';
import { createTool } from '../../utils/tools';
import { truncateMiddle } from '../../utils/utils';

const MAX_KEYWORDS = 8;
const MAX_FIRST_QUESTION_CHARS = 300;

export default createTool<searchPastChats.Input, searchPastChats.Output>({
	description: searchPastChats.description,
	inputSchema: searchPastChats.InputSchema,
	outputSchema: searchPastChats.OutputSchema,
	execute: async (input, context) => {
		const keywords = toKeywords(input.query);
		const chats = await chatQueries.searchPastChats(
			{ userId: context.userId, projectId: context.projectId },
			{
				keywords,
				author: input.author?.trim() || undefined,
				updatedAfter: toDate(input.updated_after, toUtcDayStart),
				updatedBefore: toDate(input.updated_before, toUtcDayEnd),
				excludeChatId: context.chatId ?? null,
				matchOthersAnswers: keywords.length === 0 || (await canReadOthersAnswers(context)),
				limit: input.limit ?? searchPastChats.DEFAULT_LIMIT,
			},
		);
		return { _version: '1', chats: chats.map((chat) => toChatResult(chat, context.userId)) };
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

function toDate(isoDate: string | undefined, toUtcDay: (isoDate: string) => Date): Date | undefined {
	if (!isoDate) {
		return undefined;
	}
	if (!isValidIsoDateString(isoDate)) {
		throw new Error(`"${isoDate}" is not a valid date. Use the YYYY-MM-DD format.`);
	}
	return toUtcDay(isoDate);
}

function toChatResult(chat: chatQueries.PastChatSummary, userId: string): searchPastChats.Chat {
	const link = toPastChatLink(chat, userId);
	return {
		chat_id: chat.id,
		title: chat.title,
		author: chat.authorName,
		is_own: link.isOwn,
		updated_at: chat.updatedAt.toISOString(),
		first_question: chat.firstQuestion ? truncateMiddle(chat.firstQuestion, MAX_FIRST_QUESTION_CHARS, ' … ') : null,
		share_id: link.shareId,
		url: link.url,
	};
}
