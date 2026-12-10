import { useSyncExternalStore } from 'react';
import { ValueStore } from './value-store';

const chatInputFocusStore = new ValueStore(0);

/** Focuses the mounted chat input, even when the navigation that asked for it went nowhere. */
export function requestChatInputFocus(): void {
	chatInputFocusStore.set(chatInputFocusStore.getSnapshot() + 1);
}

export const useChatInputFocusRequest = () =>
	useSyncExternalStore(chatInputFocusStore.subscribe, chatInputFocusStore.getSnapshot);
