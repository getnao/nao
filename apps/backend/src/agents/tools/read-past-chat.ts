import { stripAssistantTags } from '@nao/shared';
import { readPastChat } from '@nao/shared/tools';
import type { Tool } from 'ai';

import { ReadPastChatOutput, renderToModelOutput } from '../../components/tool-outputs';
import * as chatQueries from '../../queries/chat.queries';
import type { UIMessage, UIMessagePart } from '../../types/chat';
import { joinAllTextParts } from '../../utils/ai';
import { canReadOthersAnswers, toPastChatLink } from '../../utils/past-chats';
import { createTool } from '../../utils/tools';
import { truncateMiddle } from '../../utils/utils';

const MAX_MESSAGES = 20;
const MAX_OUTPUT_CHARS = 40_000;
const MAX_TEXT_CHARS = 4_000;
const MAX_SQL_CHARS = 10_000;
const MAX_MESSAGE_SQL_CHARS = 20_000;
const TRUNCATION_MARK = ' … [truncated] … ';

type UnnumberedMessage = Omit<readPastChat.Message, 'number'>;

/** Typed up front: its messages are typed from the tool set, which includes this tool. */
const readPastChatTool: Tool<readPastChat.Input, readPastChat.Output> = createTool<
	readPastChat.Input,
	readPastChat.Output
>({
	description: readPastChat.description,
	inputSchema: readPastChat.InputSchema,
	outputSchema: readPastChat.OutputSchema,
	execute: async ({ chat_id, before }, context) => {
		const summary = await chatQueries.getPastChatSummary(chat_id, {
			userId: context.userId,
			projectId: context.projectId,
		});
		if (!summary) {
			throw new Error(
				`There is no chat "${chat_id}" the user can open in this project. Use a chat_id returned by search_past_chats.`,
			);
		}

		const link = toPastChatLink(summary, context.userId);
		const hidesOthersAnswers = !(await canReadOthersAnswers(context));
		const isHiddenAnswer = (message: UIMessage) => hidesOthersAnswers && isOthersAnswer(message, link.isOwn);
		const [chat] = await chatQueries.getChat(chat_id, { queryResultPreviews: true });
		const chatMessages = chat?.messages ?? [];
		const messages = chatMessages
			.flatMap((message) => toPastChatMessage(message, isHiddenAnswer(message)))
			.map((message, index) => ({ number: index + 1, ...message }));
		const shownMessages = selectShownMessages(messages, before);

		return {
			_version: '1',
			chat_id: summary.id,
			title: summary.title,
			author: summary.authorName,
			is_own: link.isOwn,
			share_id: link.shareId,
			url: link.url,
			answers_hidden: chatMessages.some(isHiddenAnswer),
			omitted_message_count: shownMessages.length > 0 ? shownMessages[0].number - 1 : 0,
			messages: shownMessages,
		};
	},
	toModelOutput: ({ output }) => renderToModelOutput(ReadPastChatOutput({ output }), output),
});

export default readPastChatTool;

/** An answer written for someone else: in their chat, or copied into the user's chat when they forked it. */
function isOthersAnswer(message: UIMessage, isOwnChat: boolean): boolean {
	return message.role === 'assistant' && (!isOwnChat || message.isForked === true);
}

/** Keeps what can be reused without the past results: questions, answers, queries and chart settings. */
function toPastChatMessage(message: UIMessage, hidesText: boolean): UnnumberedMessage[] {
	if (message.role !== 'user' && message.role !== 'assistant') {
		return [];
	}
	const text = hidesText ? '' : stripAssistantTags(joinAllTextParts(message, '\n\n'));
	const pastMessage: UnnumberedMessage = {
		role: message.role,
		text: text ? truncateMiddle(text, MAX_TEXT_CHARS, TRUNCATION_MARK) : null,
		queries: shareSqlBudget(message.parts.flatMap(toPastQuery)),
		charts: message.parts.flatMap(toPastChart),
	};
	return hasContent(pastMessage) ? [pastMessage] : [];
}

/**
 * The queries of one answer share a SQL budget, so an answer that ran many long queries still fits the output budget,
 * which always keeps the latest message. Every query stays listed: only long SQL is shortened in the middle.
 */
function shareSqlBudget(queries: readPastChat.Query[]): readPastChat.Query[] {
	const sqlQueryCount = queries.filter((query) => query.sql !== null).length;
	const maxSqlChars = Math.min(MAX_SQL_CHARS, Math.floor(MAX_MESSAGE_SQL_CHARS / Math.max(sqlQueryCount, 1)));
	return queries.map((query) =>
		query.sql === null ? query : { ...query, sql: truncateMiddle(query.sql, maxSqlChars, TRUNCATION_MARK) },
	);
}

/** The latest messages numbered below `before` that fit the output budget, and always at least one. */
function selectShownMessages(messages: readPastChat.Message[], before: number | undefined): readPastChat.Message[] {
	const candidates = before === undefined ? messages : messages.filter((message) => message.number < before);
	const shownMessages: readPastChat.Message[] = [];
	let outputChars = 0;
	for (const message of [...candidates].reverse()) {
		outputChars += JSON.stringify(message).length;
		if (shownMessages.length === MAX_MESSAGES || (shownMessages.length > 0 && outputChars > MAX_OUTPUT_CHARS)) {
			break;
		}
		shownMessages.unshift(message);
	}
	return shownMessages;
}

function toPastQuery(part: UIMessagePart): readPastChat.Query[] {
	if (part.type === 'tool-execute_sql' && part.state === 'output-available') {
		return [
			{
				query_id: part.output.id,
				name: part.input.name ?? null,
				database_id: part.input.database_id ?? null,
				sql: part.input.sql_query,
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

function hasContent(message: UnnumberedMessage): boolean {
	return message.text !== null || message.queries.length > 0 || message.charts.length > 0;
}
