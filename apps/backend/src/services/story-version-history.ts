import type {
	StoryCreationSource,
	StoryOrigin,
	StoryVersionChange,
	StoryVersionOrigin,
	StoryVersionVia,
} from '@nao/shared/types';

import * as chatQueries from '../queries/chat.queries';
import * as storyQueries from '../queries/story.queries';
import type { SourcePlatform } from '../utils/chat-list';

type StoryChatLink = { id: string; chatId: string | null };

type VersionProvenance = { origin: StoryVersionOrigin | null; sourceChatId: string | null };

const CREATION_SOURCE_BY_PLATFORM: Record<SourcePlatform, StoryCreationSource> = {
	Web: 'chat',
	Admin: 'chat',
	'Context recommendations': 'chat',
	MCP: 'mcp',
	Slack: 'slack',
	Teams: 'teams',
	WhatsApp: 'whatsapp',
	Telegram: 'telegram',
	Mattermost: 'mattermost',
	Discord: 'discord',
};

export async function listStoryVersionChanges(
	story: StoryChatLink,
	viewerId: string,
): Promise<Map<number, StoryVersionChange>> {
	const rows = await storyQueries.listStoryVersionChanges(story.id);
	const firstVersion = rows[0] && { origin: rows[0].origin, sourceChatId: rows[0].sourceChat?.id ?? null };
	const originalChatId = findCreatingChat(firstVersion, story.chatId)?.chatId ?? null;
	return new Map(rows.map((row) => [row.version, describeChange(row, originalChatId, viewerId)]));
}

export async function getStoryOrigin(story: StoryChatLink, viewerId: string): Promise<StoryOrigin | null> {
	const firstVersion = await storyQueries.getFirstVersionProvenance(story.id);
	if (firstVersion?.origin === 'mcp' || firstVersion?.origin === 'copy') {
		return { via: firstVersion.origin };
	}
	const creation = findCreatingChat(firstVersion, story.chatId);
	return creation ? describeCreatingChat(creation.chatId, viewerId) : null;
}

/** A null source means the story was made in a chat that no longer exists, or before its origin was recorded. */
export async function withCreationSources<T extends { chatId: string | null }>(
	stories: T[],
	storyIdOf: (story: T) => string,
): Promise<(T & { creationSource: StoryCreationSource | null })[]> {
	const firstVersions = await storyQueries.listFirstVersionProvenances(stories.map(storyIdOf));
	const creatingChatIds = new Map(
		stories.map((story) => {
			const firstVersion = firstVersions.get(storyIdOf(story));
			return [storyIdOf(story), findCreatingChat(firstVersion, story.chatId)?.chatId ?? null];
		}),
	);
	const chatIds = [...new Set(creatingChatIds.values())].filter((chatId) => chatId !== null);
	const platformByChatId = await chatQueries.listChatSourcePlatforms(chatIds);
	return stories.map((story) => {
		const storyId = storyIdOf(story);
		const creatingChatId = creatingChatIds.get(storyId);
		const creatingChat = creatingChatId ? platformByChatId.get(creatingChatId) : undefined;
		return { ...story, creationSource: describeCreationSource(firstVersions.get(storyId), creatingChat) };
	});
}

async function describeCreatingChat(chatId: string | null, viewerId: string): Promise<StoryOrigin> {
	const chat = chatId ? await chatQueries.getChatListing(chatId) : null;
	if (!chatId || !chat || chat.deletedAt) {
		return { via: 'deleted_chat' };
	}
	if (chat.userId !== viewerId) {
		return { via: 'member_chat', ownerName: chat.ownerName };
	}
	return { via: 'chat', chatId, title: chat.title, updatedAt: chat.updatedAt };
}

/**
 * The first version records the chat that created the story, while the story's own chat can be one it was opened in
 * later, or none after a transfer. Versions saved before their origin was recorded fall back on the story's chat.
 * A null chat id means the story was made in a chat that no longer exists.
 */
function findCreatingChat(
	firstVersion: VersionProvenance | null | undefined,
	storyChatId: string | null,
): { chatId: string | null } | null {
	if (!firstVersion || firstVersion.origin === null) {
		return storyChatId ? { chatId: storyChatId } : null;
	}
	return firstVersion.origin === 'agent' ? { chatId: firstVersion.sourceChatId } : null;
}

function describeCreationSource(
	firstVersion: storyQueries.FirstVersionProvenance | undefined,
	creatingChat: chatQueries.ChatSourcePlatform | undefined,
): StoryCreationSource | null {
	if (firstVersion?.origin === 'mcp' || firstVersion?.origin === 'copy') {
		return firstVersion.origin;
	}
	if (!creatingChat) {
		return null;
	}
	if (creatingChat.isAutomationRun) {
		return 'automation';
	}
	return firstVersion?.isAskedThroughMcp ? 'mcp' : CREATION_SOURCE_BY_PLATFORM[creatingChat.sourcePlatform];
}

function describeChange(
	row: storyQueries.StoryVersionChangeRow,
	originalChatId: string | null,
	viewerId: string,
): StoryVersionChange {
	return {
		author: row.authorId && row.authorName ? { id: row.authorId, name: row.authorName } : null,
		via: describeVia(row, originalChatId),
		chat: visibleSourceChat(row, viewerId),
	};
}

function describeVia(row: storyQueries.StoryVersionChangeRow, originalChatId: string | null): StoryVersionVia {
	if (row.origin === null) {
		return row.source === 'assistant' ? 'agent' : 'editor';
	}
	if (row.origin !== 'agent') {
		return row.origin;
	}
	if (!row.sourceChat) {
		return 'agent';
	}
	if (row.sourceChat.id === originalChatId) {
		return 'original_chat';
	}
	return row.sourceChat.isQuickQuestion ? 'quick_question' : 'chat';
}

function visibleSourceChat(row: storyQueries.StoryVersionChangeRow, viewerId: string): StoryVersionChange['chat'] {
	const { sourceChat } = row;
	if (!sourceChat || sourceChat.ownerId !== viewerId || sourceChat.isDeleted) {
		return null;
	}
	return { id: sourceChat.id, title: sourceChat.title };
}
