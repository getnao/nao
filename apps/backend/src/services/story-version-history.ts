import type { StoryOriginalChat, StoryVersionChange, StoryVersionOrigin, StoryVersionVia } from '@nao/shared/types';

import * as chatQueries from '../queries/chat.queries';
import * as storyQueries from '../queries/story.queries';

type StoryChatLink = { id: string; chatId: string | null };

type VersionProvenance = { origin: StoryVersionOrigin | null; sourceChatId: string | null };

export async function listStoryVersionChanges(
	story: StoryChatLink,
	viewerId: string,
): Promise<Map<number, StoryVersionChange>> {
	const rows = await storyQueries.listStoryVersionChanges(story.id);
	const firstVersion = rows[0] && { origin: rows[0].origin, sourceChatId: rows[0].sourceChat?.id ?? null };
	const originalChatId = findCreatingChat(firstVersion, story.chatId)?.chatId ?? null;
	return new Map(rows.map((row) => [row.version, describeChange(row, originalChatId, viewerId)]));
}

/** Tells the viewer which chat created the story, or why they can't open it, without exposing someone else's chat. */
export async function getStoryOriginalChat(story: StoryChatLink, viewerId: string): Promise<StoryOriginalChat | null> {
	const creation = findCreatingChat(await storyQueries.getFirstVersionProvenance(story.id), story.chatId);
	if (!creation) {
		return null;
	}
	const chat = creation.chatId ? await chatQueries.getChatListing(creation.chatId) : null;
	if (!creation.chatId || !chat || chat.deletedAt) {
		return { status: 'deleted' };
	}
	if (chat.userId !== viewerId) {
		return { status: 'not_owned', ownerName: chat.ownerName };
	}
	return { status: 'available', chatId: creation.chatId, title: chat.title, updatedAt: chat.updatedAt };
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
