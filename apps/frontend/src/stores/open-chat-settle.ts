import { useSyncExternalStore } from 'react';
import { ValueStore } from './value-store';

const openChatSettleStore = new ValueStore<(() => void) | null>(null);

/** Settles the chat open in the zen sidebar when it can be settled, taking over the Go to Stories shortcut while set. */
export const setOpenChatSettle = openChatSettleStore.set;

export const useOpenChatSettle = () =>
	useSyncExternalStore(openChatSettleStore.subscribe, openChatSettleStore.getSnapshot);
