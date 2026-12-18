import { useCallback, useEffect } from 'react';
import { hasModifier } from '@nao/shared/keyboard-shortcut';
import type { KeyboardEvent, RefObject } from 'react';
import type { FollowUpStep } from '@/stores/follow-up-suggestions';
import { removeCitationTokens } from '@/lib/citation-mention';
import { followUpSuggestionsStore, useSyncFollowUpPrompt } from '@/stores/follow-up-suggestions';

const FOLLOW_UP_STEPS: Partial<Record<string, FollowUpStep>> = { ArrowUp: -1, ArrowDown: 1 };

export function syncFollowUpPrompt(chatId: string | undefined, prompt: string, enabled: boolean): void {
	if (enabled && chatId) {
		followUpSuggestionsStore.setPrompt(chatId, removeCitationTokens(prompt));
	}
}

/** Returns the keydown handler that steps a prompt through the follow-up suggestions of its chat with the arrow keys. */
export function useFollowUpNavigation({
	chatId,
	prompt,
	promptRef,
	enabled,
	onSelect,
}: {
	chatId: string | undefined;
	prompt?: string;
	promptRef?: RefObject<string>;
	enabled: boolean;
	onSelect: (followUp: string) => void;
}) {
	useSyncFollowUpPrompt(chatId, prompt !== undefined ? removeCitationTokens(prompt) : undefined, enabled);
	useEffect(() => {
		if (promptRef) {
			syncFollowUpPrompt(chatId, promptRef.current, enabled);
		}
	}, [chatId, enabled, promptRef]);

	return useCallback(
		(event: KeyboardEvent) => {
			const step = getFollowUpStep(event);
			const followUp = enabled && chatId && step ? followUpSuggestionsStore.getNext(chatId, step) : undefined;
			if (followUp === undefined) {
				return;
			}
			event.preventDefault();
			onSelect(followUp);
		},
		[enabled, chatId, onSelect],
	);
}

function getFollowUpStep(event: KeyboardEvent): FollowUpStep | undefined {
	const isTypingInPrompt = event.target instanceof HTMLElement && event.target.isContentEditable;
	const { nativeEvent } = event;
	if (!isTypingInPrompt || event.defaultPrevented || nativeEvent.isComposing) {
		return undefined;
	}
	if (nativeEvent.shiftKey || hasModifier(nativeEvent)) {
		return undefined;
	}
	return FOLLOW_UP_STEPS[nativeEvent.key];
}
