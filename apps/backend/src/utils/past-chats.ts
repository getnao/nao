import { chatUrl, sharedChatUrl } from '../mcp/urls';
import type { PastChatSummary } from '../queries/chat.queries';
import { hasEffectiveWarehouseRestrictions } from '../services/user-group-context-access.service';
import type { ToolContext } from '../types/tools';

export interface PastChatLink {
	isOwn: boolean;
	shareId: string | null;
	url: string;
}

/** The user's own chat opens as itself, someone else's through the share that lets the user read it. */
export function toPastChatLink(
	chat: Pick<PastChatSummary, 'id' | 'authorId' | 'shareId'>,
	userId: string,
): PastChatLink {
	const isOwn = chat.authorId === userId;
	const shareId = isOwn ? null : chat.shareId;
	return { isOwn, shareId, url: shareId ? sharedChatUrl(shareId) : chatUrl(chat.id) };
}

/**
 * Like the stories rebuilt for a restricted viewer: someone else's answers may quote rows the user cannot read. Best
 * effort: their questions, SQL and chart settings are kept and can still mention values.
 */
export async function canReadOthersAnswers(context: Pick<ToolContext, 'projectId' | 'userId'>): Promise<boolean> {
	return !(await hasEffectiveWarehouseRestrictions(context.projectId, context.userId));
}
