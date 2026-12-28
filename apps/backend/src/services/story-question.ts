import { isDeepStrictEqual } from 'node:util';

import { toStoryReferenceMentionId } from '@nao/shared';

import type { Steps } from '../db/query-steps';
import * as chatQueries from '../queries/chat.queries';
import * as executeSqlQueries from '../queries/execute-sql.queries';
import * as storyImageQueries from '../queries/story-image.queries';
import * as storyReferenceQueries from '../queries/story-reference.queries';
import type { ForkMetadata, UIMessage, UIMessagePart } from '../types/chat';
import type { LinkedStory, QueryResult } from '../types/tools';
import { buildQueryPart } from '../utils/chat-message-story';
import { loadUpstreamSqlQueries, type StorySqlQueries } from './story-sql-queries';

type MessageLike = Omit<UIMessage, 'id'>;

interface StoryQuestion {
	chatId: string;
	queryResults: Map<string, QueryResult>;
	adminMode?: boolean;
}

/** What joins a story with its new version, in the same transaction. */
export interface StoryVersionAdditions {
	imageIds?: string[];
	queryCopy?: chatQueries.UpsertedMessage | null;
}

/** The story a quick question is about, editable from it by the users who can edit the story. */
export async function resolveLinkedStory(chat: {
	userId: string;
	projectId: string;
	forkMetadata?: ForkMetadata | null;
}): Promise<LinkedStory | undefined> {
	if (chat.forkMetadata?.type !== 'story_question') {
		return undefined;
	}
	const story = await storyReferenceQueries.getReferenceableStory(chat.userId, chat.projectId, chat.forkMetadata.id);
	if (!story?.chatId) {
		return undefined;
	}
	return {
		storyId: story.storyId,
		slug: story.slug,
		chatId: story.chatId,
		title: story.title,
		format: story.format,
		canEdit: story.canEdit,
	};
}

/**
 * A quick question references its story from its first message, so the story's latest content reaches the
 * agent through the referenced story block on every turn, like a story the user @-mentions.
 */
export function addStoryQuestionReference<T extends MessageLike>(
	messages: T[],
	forkMetadata: ForkMetadata | null | undefined,
): T[] {
	if (forkMetadata?.type !== 'story_question') {
		return messages;
	}
	const firstUserMessageIndex = messages.findIndex((message) => message.role === 'user');
	if (firstUserMessageIndex === -1) {
		return messages;
	}
	const reference: UIMessagePart = {
		type: 'text',
		text: `This question is about the story @[${toStoryReferenceMentionId(forkMetadata.id)}].`,
	};
	return messages.map((message, index) =>
		index === firstUserMessageIndex ? { ...message, parts: [reference, ...message.parts] } : message,
	);
}

export async function copyQueriesToStoryChat(
	question: StoryQuestion,
	storyChatId: string,
	queryIds: Set<string>,
): Promise<void> {
	const message = await buildStoryChatQueryCopy(question, storyChatId, queryIds);
	if (message) {
		await chatQueries.upsertMessage(message);
	}
}

/** The message bringing the story chat the queries it lacks, for a caller that saves it with the story. */
export async function buildStoryChatQueryCopy(
	question: StoryQuestion,
	storyChatId: string,
	queryIds: Set<string>,
): Promise<chatQueries.UpsertedMessage | null> {
	const idsToCopy = await withUpstreamQueryIds(question, queryIds);
	const currentTurnIds = question.adminMode ? [] : [...idsToCopy].filter((queryId) => runThisTurn(question, queryId));
	const storedIds = new Set([...idsToCopy].filter((queryId) => !currentTurnIds.includes(queryId)));
	const parts = [
		...currentTurnIds.map((queryId) => fromCurrentTurn(queryId, question.queryResults.get(queryId)!)),
		...(await fromStoredQueriesOutdatedInStoryChat(question.chatId, storyChatId, storedIds)),
	];
	return parts.length > 0 ? { chatId: storyChatId, role: 'assistant', isForked: true, parts } : null;
}

export function* saveStoryVersionAdditionsSteps(
	storyId: string,
	{ imageIds = [], queryCopy }: StoryVersionAdditions,
): Steps<void> {
	yield* storyImageQueries.linkStoryImagesSteps(storyId, imageIds);
	if (queryCopy) {
		yield* chatQueries.upsertMessageSteps(queryCopy);
	}
}

/** A local query reads the queries it names, so they join the story chat with it or it could not refresh there. */
async function withUpstreamQueryIds(question: StoryQuestion, queryIds: Set<string>): Promise<Set<string>> {
	const loadSqlQueries = async (ids: Set<string>) => ({
		...(await executeSqlQueries.getLatestSqlQueriesByIds(question.chatId, ids)),
		...currentTurnSqlQueries(question, ids),
	});
	const upstream = await loadUpstreamSqlQueries(await loadSqlQueries(queryIds), loadSqlQueries);
	return new Set([...queryIds, ...Object.keys(upstream)]);
}

function currentTurnSqlQueries(question: StoryQuestion, queryIds: Set<string>): StorySqlQueries {
	return Object.fromEntries(
		[...queryIds]
			.filter((queryId) => runThisTurn(question, queryId))
			.map((queryId) => {
				const { sqlQuery, databaseId, semanticQuery } = question.queryResults.get(queryId)!;
				return [
					queryId,
					{ sqlQuery: sqlQuery!, databaseId, semanticQuery, adminMode: question.adminMode ?? false },
				];
			}),
	);
}

function runThisTurn(question: { queryResults: Map<string, QueryResult> }, queryId: string): boolean {
	return question.queryResults.get(queryId)?.sqlQuery !== undefined;
}

function fromCurrentTurn(queryId: string, result: QueryResult): UIMessagePart {
	return buildQueryPart(
		queryId,
		{ sqlQuery: result.sqlQuery!, databaseId: result.databaseId, semanticQuery: result.semanticQuery },
		result,
	);
}

/**
 * A query the question ran after the story chat last did replaces the story chat's version, even with the same SQL,
 * since its rows may have changed. A fork keeps the rows it was forked with, which must not replace newer ones.
 */
async function fromStoredQueriesOutdatedInStoryChat(
	chatId: string,
	storyChatId: string,
	queryIds: Set<string>,
): Promise<UIMessagePart[]> {
	if (queryIds.size === 0) {
		return [];
	}
	const queryIdsByChat = new Map([
		[chatId, queryIds],
		[storyChatId, queryIds],
	]);
	const [sqlByChat, dataByChat, runTimesByChat] = await Promise.all([
		executeSqlQueries.getLatestSqlQueriesByChats(queryIdsByChat),
		executeSqlQueries.getLatestSqlQueryDataByChats(queryIdsByChat),
		executeSqlQueries.getLatestSqlQueryRunTimesByChats(queryIdsByChat),
	]);
	const sqlById = sqlByChat.get(chatId) ?? {};
	const dataById = dataByChat.get(chatId) ?? {};
	const runTimeById = runTimesByChat.get(chatId) ?? {};
	const storyChatSqlById = sqlByChat.get(storyChatId) ?? {};
	const storyChatDataById = dataByChat.get(storyChatId) ?? {};
	const storyChatRunTimeById = runTimesByChat.get(storyChatId) ?? {};
	return [...queryIds].flatMap((queryId) => {
		const query = sqlById[queryId];
		const result = dataById[queryId];
		const storyChatRanAt = storyChatRunTimeById[queryId];
		const isNewer = storyChatRanAt === undefined || (runTimeById[queryId] ?? 0) > storyChatRanAt;
		const isChanged =
			!isSameQuery(query, storyChatSqlById[queryId]) || !isDeepStrictEqual(result, storyChatDataById[queryId]);
		return query && result && !query.adminMode && isNewer && isChanged
			? [buildQueryPart(queryId, query, result)]
			: [];
	});
}

function isSameQuery(query?: executeSqlQueries.StoredSqlQuery, other?: executeSqlQueries.StoredSqlQuery): boolean {
	return (
		query?.sqlQuery === other?.sqlQuery &&
		query?.databaseId === other?.databaseId &&
		JSON.stringify(query?.semanticQuery) === JSON.stringify(other?.semanticQuery)
	);
}
