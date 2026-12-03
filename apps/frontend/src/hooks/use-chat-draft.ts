import { useCallback, useEffect, useRef } from 'react';
import type { PromptHandle } from 'prompt-mentions';
import type { ChatDraft } from '@/stores/chat-drafts';
import { chatDraftStore } from '@/stores/chat-drafts';

/**
 * Restores the unsent prompt of a chat when the user opens it and returns the function that saves it on change.
 * The prompt stays mounted across chats, so leaving a chat clears what was typed there.
 */
export function useChatDraft({
	chatId,
	enabled,
	promptRef,
	onRestore,
}: {
	chatId: string | undefined;
	enabled: boolean;
	promptRef: React.RefObject<PromptHandle | null>;
	onRestore: (draft: ChatDraft | undefined) => void;
}) {
	const draftChatIdRef = useRef<string | undefined>(undefined);
	const onRestoreRef = useRef(onRestore);
	onRestoreRef.current = onRestore;

	useEffect(() => {
		const previousChatId = draftChatIdRef.current;
		draftChatIdRef.current = undefined;
		if (!enabled || !chatId) {
			return;
		}
		const draft = chatDraftStore.get(chatId);
		if (draft || previousChatId) {
			onRestoreRef.current(draft);
		}
		draftChatIdRef.current = chatId;
	}, [chatId, enabled]);

	return useCallback(
		(text: string) => {
			const draftChatId = draftChatIdRef.current;
			if (draftChatId) {
				chatDraftStore.set(draftChatId, { text, mentions: promptRef.current?.getMentions() ?? [] });
			}
		},
		[promptRef],
	);
}
