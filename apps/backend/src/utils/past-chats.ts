import { chatUrl, sharedChatUrl } from '../mcp/urls';
import type { PastChatSummary } from '../queries/chat.queries';

export interface PastChatReference {
	chat_id: string;
	title: string;
	author: string;
	url: string;
}

/** The user's own chat opens as itself, someone else's through the share that lets the user read it. */
export function toPastChatReference(chat: PastChatSummary, userId: string): PastChatReference {
	const isOwn = chat.authorId === userId;
	const shareId = isOwn ? null : chat.shareId;
	return {
		chat_id: chat.id,
		title: chat.title,
		author: isOwn ? 'the user' : chat.authorName,
		url: shareId ? sharedChatUrl(shareId) : chatUrl(chat.id),
	};
}
