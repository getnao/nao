import { useEffect, useSyncExternalStore } from 'react';
import { documentMediaType } from '@nao/shared/attachments';
import { ValueStore } from './value-store';
import type { DocumentAttachment } from '@/lib/attachments';

type StoredFile = { path: string; filename: string };

export type ChatInputAttachRequest = {
	documents: DocumentAttachment[];
};

/** Files to attach to the mounted chat input, picked from a file panel. */
const chatInputAttachStore = new ValueStore<ChatInputAttachRequest | null>(null);

/** How many chat inputs take the files; with none, a request would wait and land in a chat opened later. */
const chatInputReceiverCountStore = new ValueStore<number>(0);

export function attachToChatInput(files: StoredFile[]): void {
	if (chatInputReceiverCountStore.getSnapshot() === 0) {
		return;
	}
	chatInputAttachStore.set({ documents: files.map(toStoredDocument) });
}

export function toStoredDocument({ path, filename }: StoredFile): DocumentAttachment {
	return { path, filename, mediaType: documentMediaType(filename) ?? 'application/octet-stream' };
}

/** Hands the request over once, even when the consuming effect runs twice. */
export function takeChatInputAttachRequest(): ChatInputAttachRequest | null {
	const request = chatInputAttachStore.getSnapshot();
	chatInputAttachStore.set(null);
	return request;
}

export function useChatInputAttachRequest(enabled: boolean): ChatInputAttachRequest | null {
	useEffect(() => {
		if (!enabled) {
			return;
		}
		changeReceiverCount(1);
		return () => {
			changeReceiverCount(-1);
		};
	}, [enabled]);
	return useSyncExternalStore(
		enabled ? chatInputAttachStore.subscribe : subscribeNoop,
		enabled ? chatInputAttachStore.getSnapshot : getEmptySnapshot,
	);
}

export const useCanAttachToChatInput = () => useSyncExternalStore(chatInputReceiverCountStore.subscribe, hasReceiver);

function changeReceiverCount(change: number): void {
	const receiverCount = chatInputReceiverCountStore.getSnapshot() + change;
	chatInputReceiverCountStore.set(receiverCount);
	if (receiverCount === 0) {
		chatInputAttachStore.set(null);
	}
}

function hasReceiver(): boolean {
	return chatInputReceiverCountStore.getSnapshot() > 0;
}

const subscribeNoop = () => () => {};
const getEmptySnapshot = () => null;
