import { stripAssistantTags } from '@nao/shared';
import { readPastChat } from '@nao/shared/tools';
import type { Tool } from 'ai';

import { ReadPastChatOutput } from '../../components/tool-outputs';
import { renderToMarkdown } from '../../lib/markdown';
import * as chatQueries from '../../queries/chat.queries';
import type { UIMessage, UIMessagePart } from '../../types/chat';
import { joinAllTextParts } from '../../utils/ai';
import { toPastChatReference } from '../../utils/past-chats';
import { createTool } from '../../utils/tools';
import { truncateMiddle } from '../../utils/utils';

const MAX_MESSAGES = 20;
const MAX_TEXT_CHARS = 4_000;
const MAX_SQL_CHARS = 4_000;
const MAX_OUTPUT_CHARS = 40_000;
const TRUNCATION_MARK = ' … [truncated] … ';

/** Typed up front: its messages are typed from the tool set, which includes this tool. */
const readPastChatTool: Tool<readPastChat.Input, readPastChat.Output> = createTool<
	readPastChat.Input,
	readPastChat.Output
>({
	description: readPastChat.description,
	inputSchema: readPastChat.InputSchema,
	outputSchema: readPastChat.OutputSchema,
	execute: async ({ chat_id }, context) => {
		const summary = await chatQueries.getPastChatSummary(chat_id, {
			userId: context.userId,
			projectId: context.projectId,
		});
		if (!summary) {
			throw new Error(
				`There is no chat "${chat_id}" the user can open in this project. Use a chat_id returned by search_past_chats.`,
			);
		}

		const [chat] = await chatQueries.getChat(chat_id, { queryResultPreviews: true });
		const messages = (chat?.messages ?? []).flatMap(toPastChatMessage).slice(-MAX_MESSAGES);
		return { _version: '1', ...toPastChatReference(summary, context.userId), messages };
	},
	toModelOutput: ({ output }) => ({
		type: 'text',
		value: truncateMiddle(renderToMarkdown(ReadPastChatOutput({ output })), MAX_OUTPUT_CHARS, TRUNCATION_MARK),
	}),
});

export default readPastChatTool;

/** Keeps what can be reused without the past results: questions, answers, queries and chart settings. */
function toPastChatMessage(message: UIMessage): readPastChat.Message[] {
	if (message.role !== 'user' && message.role !== 'assistant') {
		return [];
	}
	const text = stripAssistantTags(joinAllTextParts(message, '\n\n'));
	const pastMessage: readPastChat.Message = {
		role: message.role,
		text: text ? truncateMiddle(text, MAX_TEXT_CHARS, TRUNCATION_MARK) : null,
		queries: message.parts.flatMap(toPastQuery),
		charts: message.parts.flatMap(toPastChart),
	};
	return hasContent(pastMessage) ? [pastMessage] : [];
}

function toPastQuery(part: UIMessagePart): readPastChat.Query[] {
	if (part.type === 'tool-execute_sql' && part.state === 'output-available') {
		return [
			{
				query_id: part.output.id,
				name: part.input.name ?? null,
				database_id: part.input.database_id ?? null,
				sql: truncateMiddle(part.input.sql_query, MAX_SQL_CHARS, TRUNCATION_MARK),
				semantic_query: null,
			},
		];
	}
	if (part.type === 'tool-execute_semantic_query' && part.state === 'output-available') {
		const { name, ...semanticQuery } = part.input;
		return [
			{
				query_id: part.output.id,
				name: name ?? null,
				database_id: part.output.database_id ?? null,
				sql: null,
				semantic_query: semanticQuery,
			},
		];
	}
	return [];
}

/** The query id is kept apart: it only exists in the past chat, so display_chart needs the id of the re-run query. */
function toPastChart(part: UIMessagePart): readPastChat.Chart[] {
	if (part.type === 'tool-display_chart' && part.state === 'output-available') {
		const { query_id, ...settings } = part.input;
		return [{ query_id: query_id ?? null, settings }];
	}
	return [];
}

function hasContent(message: readPastChat.Message): boolean {
	return message.text !== null || message.queries.length > 0 || message.charts.length > 0;
}
