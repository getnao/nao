import { pluralize, stripAssistantTags } from '@nao/shared';
import { type ParsedTableBlock, replaceTableTagLines } from '@nao/shared/story-segments';
import { z } from 'zod';

import { Block, CodeBlock, ListItem, renderToMarkdown, Span, TitledList, XML } from '../../lib/markdown';
import * as chatQueries from '../../queries/chat.queries';
import type { UIMessage, UIMessagePart } from '../../types/chat';
import type { ToolContext } from '../../types/tools';
import { joinAllTextParts } from '../../utils/ai';
import { truncateMiddle } from '../../utils/utils';
import { chatUrl, sharedChatUrl } from '../urls';
import { mcpErrorMessage, NAO_DATA_READ_ONLY_TOOL, type RegisterMcpToolOptions } from './register-mcp-tool';

const MAX_KEYWORDS = 8;
const MAX_MESSAGES = 20;
const MAX_TEXT_CHARS = 4_000;
const MAX_SQL_CHARS = 4_000;
const MAX_OUTPUT_CHARS = 40_000;
const TRUNCATION_MARK = ' … [truncated] … ';

const SEARCH_PAST_CHATS_DESCRIPTION =
	'Search the earlier chats of this project that the user can open: their own and the ones teammates shared with them.\n\n' +
	'USE WHEN: the question may already have been answered in an earlier chat, so you can reuse its SQL instead of ' +
	'redoing the analysis, or when the user refers to a past conversation.\n' +
	'Matching is by plain keywords, not meaning: pass one or two short words likely to appear in the title or the ' +
	'messages (e.g. "revenue region"), and retry with synonyms ("sales") when nothing comes back. Returns the newest ' +
	'chats first. Each returned `chat_id` is accepted by `read_past_chat`.';

const READ_PAST_CHAT_DESCRIPTION =
	'Read an earlier chat found with search_past_chats: its latest questions, its answers, the queries it ran and the ' +
	'charts it drew.\n\n' +
	'Past query results are never included, and quoted numbers may be stale or inaccessible to the current user. ' +
	'The displayed SQL may be truncated; verify or reconstruct it before rerunning with `execute_sql`. Semantic query definitions can be passed to ' +
	'`execute_semantic_query` to obtain current results, subject to current metric and database access.';

type PastChatsContext = Pick<ToolContext, 'projectId' | 'userId'> & Partial<Pick<ToolContext, 'chatId'>>;

interface PastChatReference {
	id: string;
	title: string;
	author: string;
	url: string;
}

interface PastQuery {
	queryId: string | null;
	name: string | null;
	databaseId: string | null;
	sql: string | null;
	semanticQuery: Record<string, unknown> | null;
}

interface PastChart {
	queryId: string | null;
	settings: Record<string, unknown>;
}

interface PastMessage {
	role: 'user' | 'assistant';
	text: string | null;
	queries: PastQuery[];
	charts: PastChart[];
}

/** The tools of the agent's internal server to find and reuse the chats the user can open. */
export function pastChatMcpTools(context: PastChatsContext): RegisterMcpToolOptions[] {
	return [searchPastChatsMcpTool(context), readPastChatMcpTool(context)];
}

function searchPastChatsMcpTool(context: PastChatsContext): RegisterMcpToolOptions {
	return {
		name: 'search_past_chats',
		title: 'Search Past Chats',
		annotations: NAO_DATA_READ_ONLY_TOOL,
		description: SEARCH_PAST_CHATS_DESCRIPTION,
		inputSchema: {
			query: z
				.string()
				.optional()
				.describe(
					'Keywords about the topic, separated by spaces. A chat matches when each of them appears in its ' +
						'title or messages. Omit to list the most recent chats.',
				),
			author: z
				.string()
				.optional()
				.describe(
					"Part of the author's name or email, to find the chats of a teammate. Put names here, never in `query`.",
				),
		},
		errorMessage: (error) =>
			toErrorMessage(
				error,
				'search_past_chats',
				'Check the search keywords, author filter, and project access, then try again.',
			),
		handler: async ({ query, author }: { query?: string; author?: string }) => {
			const chats = await chatQueries.searchPastChats(
				{ userId: context.userId, projectId: context.projectId },
				{
					keywords: toKeywords(query),
					author: author?.trim() || undefined,
					excludeChatId: context.chatId ?? null,
				},
			);
			const results = chats.map((chat) => ({
				...toPastChatReference(chat, context.userId),
				updatedAt: chat.updatedAt,
			}));
			return textResult(renderToMarkdown(<SearchPastChatsResult chats={results} />));
		},
	};
}

function readPastChatMcpTool(context: PastChatsContext): RegisterMcpToolOptions {
	return {
		name: 'read_past_chat',
		title: 'Read Past Chat',
		annotations: NAO_DATA_READ_ONLY_TOOL,
		description: READ_PAST_CHAT_DESCRIPTION,
		inputSchema: {
			chat_id: z.string().describe('The `chat_id` of a chat returned by search_past_chats.'),
		},
		errorMessage: (error) =>
			toErrorMessage(
				error,
				'read_past_chat',
				'Check that the chat ID came from `search_past_chats` and is accessible, then try again.',
			),
		handler: async ({ chat_id }: { chat_id: string }) => {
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
			const messages = (chat?.messages ?? []).flatMap(toPastMessage).slice(-MAX_MESSAGES);
			const markdown = renderToMarkdown(
				<ReadPastChatResult chat={toPastChatReference(summary, context.userId)} messages={messages} />,
			);
			return textResult(truncateMiddle(markdown, MAX_OUTPUT_CHARS, TRUNCATION_MARK));
		},
	};
}

const SearchPastChatsResult = ({ chats }: { chats: (PastChatReference & { updatedAt: Date })[] }) => {
	if (chats.length === 0) {
		return <Block>No past chat matches. Try other keywords or a synonym.</Block>;
	}
	return (
		<Block>
			<TitledList title={`${pluralize('Chat', chats.length)} (${chats.length}), newest first`}>
				{chats.map((chat) => (
					<ListItem key={chat.id}>
						"{chat.title}" (chat_id: {chat.id}), by {chat.author}, last active{' '}
						{chat.updatedAt.toISOString().slice(0, 10)}. Link: {chat.url}
					</ListItem>
				))}
			</TitledList>
		</Block>
	);
};

const ReadPastChatResult = ({ chat, messages }: { chat: PastChatReference; messages: PastMessage[] }) => (
	<Block>
		<Span>
			Chat "{chat.title}" (chat_id: {chat.id}) by {chat.author}.
		</Span>
		<Span>Its past query results are not included: re-run a query before stating a number from it.</Span>
		<Span>
			If your answer reuses it, say so and link it: [{chat.title}]({chat.url})
		</Span>
		{messages.map((message, index) => (
			<PastMessageBlock key={index} message={message} />
		))}
	</Block>
);

const PastMessageBlock = ({ message }: { message: PastMessage }) => (
	<XML tag={message.role === 'user' ? 'question' : 'answer'}>
		{message.text && escapeXmlText(message.text)}
		{message.queries.length > 0 &&
			message.queries.map((query, index) => <PastQueryBlock key={`query-${index}`} query={query} />)}
		{message.charts.length > 0 &&
			message.charts.map((chart, index) => <PastChartBlock key={`chart-${index}`} chart={chart} />)}
	</XML>
);

const PastQueryBlock = ({ query }: { query: PastQuery }) => (
	<Block separator={'\n'}>
		<Span>{describeQuery(query)}</Span>
		{query.sql !== null ? (
			<CodeBlock header='sql'>{query.sql}</CodeBlock>
		) : (
			<CodeBlock header='json'>{JSON.stringify(query.semanticQuery)}</CodeBlock>
		)}
	</Block>
);

const PastChartBlock = ({ chart }: { chart: PastChart }) => (
	<Block separator={'\n'}>
		<Span>
			Chart of query {chart.queryId ?? 'unknown'}: to redraw it, re-run that query and call display_chart with the
			new query_id and these settings:
		</Span>
		<CodeBlock header='json'>{JSON.stringify(chart.settings)}</CodeBlock>
	</Block>
);

/** The user's own chat opens as itself, someone else's through the share that lets the user read it. */
function toPastChatReference(chat: chatQueries.PastChatSummary, userId: string): PastChatReference {
	const isOwn = chat.authorId === userId;
	const shareId = isOwn ? null : chat.shareId;
	return {
		id: chat.id,
		title: chat.title,
		author: isOwn ? 'the user' : chat.authorName,
		url: shareId ? sharedChatUrl(shareId) : chatUrl(chat.id),
	};
}

/** Punctuation splits words too: models often send "revenue, region" or a quoted phrase. */
function toKeywords(query: string | undefined): string[] {
	const words = (query ?? '')
		.toLowerCase()
		.split(/[^\p{L}\p{N}_]+/u)
		.filter(Boolean);
	return [...new Set(words)].slice(0, MAX_KEYWORDS);
}

/** Keeps what can be reused without the past results: questions, answers, queries and chart settings. */
function toPastMessage(message: UIMessage): PastMessage[] {
	if (message.role !== 'user' && message.role !== 'assistant') {
		return [];
	}
	const text = stripAssistantTags(replaceTableTagLines(joinAllTextParts(message, '\n\n'), describeQueryTable));
	const pastMessage: PastMessage = {
		role: message.role,
		text: text ? truncateMiddle(text, MAX_TEXT_CHARS, TRUNCATION_MARK) : null,
		queries: message.parts.flatMap(toPastQuery),
		charts: message.parts.flatMap(toPastChart),
	};
	const hasContent = pastMessage.text !== null || pastMessage.queries.length > 0 || pastMessage.charts.length > 0;
	return hasContent ? [pastMessage] : [];
}

function describeQueryTable(table: ParsedTableBlock): string {
	return `[Table${table.title ? ` "${table.title}"` : ''} of ${table.queryId}]`;
}

function toPastQuery(part: UIMessagePart): PastQuery[] {
	if (part.type === 'tool-execute_sql' && part.state === 'output-available') {
		return [
			{
				queryId: part.output.id,
				name: part.input.name ?? null,
				databaseId: part.input.database_id ?? null,
				sql: truncateMiddle(part.input.sql_query, MAX_SQL_CHARS, TRUNCATION_MARK),
				semanticQuery: null,
			},
		];
	}
	if (part.type === 'tool-execute_semantic_query' && part.state === 'output-available') {
		const { name, ...semanticQuery } = part.input;
		return [
			{
				queryId: part.output.id,
				name: name ?? null,
				databaseId: part.output.database_id ?? null,
				sql: null,
				semanticQuery,
			},
		];
	}
	return [];
}

/** The query id is kept apart: it only exists in the past chat, so display_chart needs the id of the re-run query. */
function toPastChart(part: UIMessagePart): PastChart[] {
	if (part.type === 'tool-display_chart' && part.state === 'output-available') {
		const { query_id, ...settings } = part.input;
		return [{ queryId: query_id ?? null, settings }];
	}
	return [];
}

function describeQuery(query: PastQuery): string {
	const tool = query.sql !== null ? 'execute_sql' : 'execute_semantic_query';
	const details = [query.queryId, query.name && `"${query.name}"`, query.databaseId && `on ${query.databaseId}`];
	return `Query ${details.filter(Boolean).join(' ')} (re-run with ${tool}):`;
}

/** Past text must not close the question or answer tag around it. */
function escapeXmlText(text: string): string {
	return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function textResult(text: string) {
	return { content: [{ type: 'text' as const, text }] };
}

function toErrorMessage(error: unknown, toolName: string, correctiveAction: string): string {
	return mcpErrorMessage(toolName, error instanceof Error ? error.message : undefined, correctiveAction);
}
