import { useSyncExternalStore } from 'react';
import { Store } from './abstract-store';
import type { CitationData } from '@nao/shared/types';
import type { SelectedMention } from 'prompt-mentions';

export type ChatDraft = { text: string; citations?: CitationData[]; mentions: SelectedMention[] };

const STORAGE_KEY = 'nao-chat-drafts';

/** Unsent prompts per chat, kept across reloads so the tasks sidebar can show them as drafts. */
class ChatDraftStore extends Store<Record<string, ChatDraft>> {
	protected state = readDrafts();
	/** Edits the browser refused to store, replayed over storage; `null` is a deleted draft. */
	private unsavedEdits: Record<string, ChatDraft | null> = {};

	constructor() {
		super();
		window.addEventListener('storage', (event) => {
			if (event.key === STORAGE_KEY || event.key === null) {
				this.state = applyEdits(readDrafts(), this.unsavedEdits);
				this.notify();
			}
		});
	}

	get = (chatId: string): ChatDraft | undefined => this.state[chatId];

	getAll = () => this.state;

	set = (chatId: string, draft: ChatDraft) => {
		const isEmpty = !draft.text.trim();
		if (isEmpty && !this.state[chatId]) {
			return;
		}
		const edits = { ...this.unsavedEdits, [chatId]: isEmpty ? null : draft };
		const next = applyEdits(readDrafts(), edits);
		this.state = next;
		this.unsavedEdits = writeDrafts(next) ? {} : edits;
		this.notify();
	};

	clear = () => {
		this.state = {};
		this.unsavedEdits = {};
		writeDrafts({});
		this.notify();
	};
}

export const EMPTY_CHAT_DRAFT: ChatDraft = { text: '', mentions: [] };

export const chatDraftStore = new ChatDraftStore();

export const useChatDrafts = () => useSyncExternalStore(chatDraftStore.subscribe, chatDraftStore.getAll);

function applyEdits(drafts: Record<string, ChatDraft>, edits: Record<string, ChatDraft | null>) {
	const next = { ...drafts };
	for (const [chatId, draft] of Object.entries(edits)) {
		if (draft) {
			next[chatId] = draft;
		} else {
			delete next[chatId];
		}
	}
	return next;
}

function readDrafts(): Record<string, ChatDraft> {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		return stored ? JSON.parse(stored) : {};
	} catch {
		return {};
	}
}

function writeDrafts(drafts: Record<string, ChatDraft>): boolean {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(drafts));
		return true;
	} catch {
		return false;
	}
}
