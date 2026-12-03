import { useSyncExternalStore } from 'react';
import { Store } from './abstract-store';
import type { CitationData } from '@nao/shared/types';
import type { SelectedMention } from 'prompt-mentions';

export type ChatDraft = { text: string; citations?: CitationData[]; mentions: SelectedMention[] };

const STORAGE_KEY = 'nao-chat-drafts';

/** Unsent prompts per chat, kept across reloads so the tasks sidebar can show them as drafts. */
class ChatDraftStore extends Store<Record<string, ChatDraft>> {
	protected state = readDrafts();
	/** Drafts that only live in memory because the browser refused to store them. */
	private unsavedDrafts: Record<string, ChatDraft> = {};

	constructor() {
		super();
		window.addEventListener('storage', (event) => {
			if (event.key === STORAGE_KEY || event.key === null) {
				this.state = { ...readDrafts(), ...this.unsavedDrafts };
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
		const next = { ...readDrafts(), ...this.unsavedDrafts };
		if (isEmpty) {
			delete next[chatId];
		} else {
			next[chatId] = draft;
		}
		this.state = next;
		this.unsavedDrafts = writeDrafts(next) ? {} : next;
		this.notify();
	};

	clear = () => {
		this.state = {};
		this.unsavedDrafts = {};
		writeDrafts({});
		this.notify();
	};
}

export const EMPTY_CHAT_DRAFT: ChatDraft = { text: '', mentions: [] };

export const chatDraftStore = new ChatDraftStore();

export const useChatDrafts = () => useSyncExternalStore(chatDraftStore.subscribe, chatDraftStore.getAll);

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
