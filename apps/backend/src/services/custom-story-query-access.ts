import { extractQueryIds } from '@nao/shared/story-segments';

import type { DBStory } from '../db/abstractSchema';
import * as chatQueries from '../queries/chat.queries';
import * as storyQueries from '../queries/story.queries';
import * as storyFileQueries from '../queries/story-file.queries';
import { extractCustomStoryQueryIds } from '../utils/story-query-data';

export class CustomStoryQueryNotAllowedError extends Error {
	constructor(queryId: string) {
		super(`Query ${queryId} is not part of this story.`);
	}
}

interface StoryWriteOptions {
	fromMcpApp?: boolean;
}

/** Someone who does not own the chat may not reach its other queries by citing them in the story's sources. */
export async function assertWriterAddsNoChatQueries(
	story: Pick<DBStory, 'chatId' | 'slug'>,
	writerId: string,
	files: { content: string }[],
	options: StoryWriteOptions = {},
): Promise<void> {
	if (story.chatId && !(await mayCiteAnyChatQuery(story.chatId, writerId, options))) {
		await assertNoNewChatQueries(story.chatId, story.slug, files);
	}
}

/** Same rule for markdown stories: a non-owner may only cite queries some version of the story already cited. */
export async function assertWriterAddsNoMarkdownChatQueries(
	chatId: string,
	storySlug: string,
	writerId: string,
	code: string,
	options: StoryWriteOptions = {},
): Promise<void> {
	if (await mayCiteAnyChatQuery(chatId, writerId, options)) {
		return;
	}
	const versions = await storyQueries.listStoryVersions(chatId, storySlug);
	const knownIds = new Set(versions.flatMap((version) => [...extractQueryIds(version.code)]));
	const addedIds = [...extractQueryIds(code)].filter((queryId) => !knownIds.has(queryId));
	await assertNoneAreChatQueries(chatId, addedIds);
}

/** The queries the latest published version or the draft of the story reference. */
export async function listCustomStoryQueryIds(chatId: string, storySlug: string): Promise<Set<string>> {
	const [story, latestVersion] = await Promise.all([
		storyQueries.getStoryByChatAndSlug(chatId, storySlug),
		storyQueries.getLatestVersionByChatAndSlug(chatId, storySlug),
	]);
	const [versionFiles, draftFiles] = await Promise.all([
		latestVersion ? storyFileQueries.listVersionFiles(latestVersion.id) : [],
		story ? storyFileQueries.listDraftFiles(story.id) : [],
	]);
	return extractCustomStoryQueryIds([...versionFiles, ...draftFiles]);
}

/** The MCP app view only reaches the queries the story already uses, even when the chat owner opened it. */
async function mayCiteAnyChatQuery(chatId: string, writerId: string, options: StoryWriteOptions): Promise<boolean> {
	return !options.fromMcpApp && (await chatQueries.getChatOwnerId(chatId)) === writerId;
}

async function assertNoNewChatQueries(chatId: string, storySlug: string, files: { content: string }[]): Promise<void> {
	const knownIds = await listCustomStoryQueryIds(chatId, storySlug);
	const addedIds = [...extractCustomStoryQueryIds(files)].filter((queryId) => !knownIds.has(queryId));
	await assertNoneAreChatQueries(chatId, addedIds);
}

async function assertNoneAreChatQueries(chatId: string, queryIds: string[]): Promise<void> {
	if (queryIds.length === 0) {
		return;
	}
	const storedQueries = await storyQueries.getSqlQueriesByIds(chatId, new Set(queryIds));
	const chatQueryId = queryIds.find((queryId) => queryId in storedQueries);
	if (chatQueryId) {
		throw new CustomStoryQueryNotAllowedError(chatQueryId);
	}
}
