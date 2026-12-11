import { useSyncExternalStore } from 'react';
import { Store } from './abstract-store';
import type { CitationData } from '@nao/shared/types';
import type { SelectedMention } from 'prompt-mentions';

export type ChatDraft = { text: string; citations?: CitationData[]; mentions: SelectedMention[] };

const STORAGE_KEY = 'nao-chat-drafts';
const PERSIST_DEBOUNCE_MS = 300;

/** Unsent prompts per chat, kept across reloads so the tasks sidebar can show them as drafts. */
class ChatDraftStore extends Store<Record<string, ChatDraft>> {
	protected state = readDrafts();
	/** Edits not yet persisted to storage; `null` is a deleted draft. */
	private unsavedEdits: Record<string, ChatDraft | null> = {};
	private persistTimer: ReturnType<typeof setTimeout> | null = null;
	private presenceListeners = new Set<() => void>();
	private presenceSnapshot: ReadonlySet<string> = new Set(Object.keys(this.state));

	constructor() {
		super();
		window.addEventListener('storage', (event) => {
			if (event.key !== STORAGE_KEY && event.key !== null) {
				return;
			}
			if (event.key === null || event.newValue === null) {
				this.cancelPendingPersist();
				this.unsavedEdits = {};
				this.state = {};
			} else {
				this.state = applyEdits(readDrafts(), this.unsavedEdits);
			}
			this.syncPresence();
			this.notify();
		});
		const flushPending = () => this.flush();
		window.addEventListener('beforeunload', flushPending);
		window.addEventListener('pagehide', flushPending);
	}

	get = (chatId: string): ChatDraft | undefined => this.state[chatId];

	getAll = () => this.state;

	getPresenceSnapshot = (): ReadonlySet<string> => this.presenceSnapshot;

	subscribePresence = (listener: () => void) => {
		this.presenceListeners.add(listener);
		return () => {
			this.presenceListeners.delete(listener);
		};
	};

	set = (chatId: string, draft: ChatDraft) => {
		const isEmpty = !draft.text.trim();
		const hadDraft = chatId in this.state;
		if (isEmpty && !hadDraft) {
			return;
		}
		const edit = isEmpty ? null : draft;
		this.unsavedEdits = { ...this.unsavedEdits, [chatId]: edit };
		this.state = applySingleEdit(this.state, chatId, edit);
		this.syncPresence();
		this.notify();

		if (isEmpty) {
			this.flush();
		} else {
			this.schedulePersist();
		}
	};

	flush = () => {
		this.cancelPendingPersist();
		if (Object.keys(this.unsavedEdits).length === 0) {
			return;
		}
		const merged = applyEdits(readDrafts(), this.unsavedEdits);
		this.state = merged;
		if (writeDrafts(merged)) {
			this.unsavedEdits = {};
		}
	};

	clear = () => {
		this.cancelPendingPersist();
		this.state = {};
		this.unsavedEdits = {};
		removeDrafts();
		this.syncPresence();
		this.notify();
	};

	private cancelPendingPersist() {
		if (this.persistTimer !== null) {
			clearTimeout(this.persistTimer);
			this.persistTimer = null;
		}
	}

	private schedulePersist() {
		if (this.persistTimer !== null) {
			clearTimeout(this.persistTimer);
		}
		this.persistTimer = setTimeout(() => {
			this.persistTimer = null;
			this.flush();
		}, PERSIST_DEBOUNCE_MS);
	}

	private syncPresence() {
		const nextKeys = Object.keys(this.state);
		if (nextKeys.length === this.presenceSnapshot.size && nextKeys.every((key) => this.presenceSnapshot.has(key))) {
			return;
		}
		this.presenceSnapshot = new Set(nextKeys);
		this.presenceListeners.forEach((listener) => listener());
	}
}

export const EMPTY_CHAT_DRAFT: ChatDraft = { text: '', mentions: [] };

export const chatDraftStore = new ChatDraftStore();

export const useChatDrafts = () => useSyncExternalStore(chatDraftStore.subscribe, chatDraftStore.getAll);

/** Subscribes only to which chat IDs currently have a draft, ignoring keystroke edits within an existing draft. */
export const useChatDraftPresence = () =>
	useSyncExternalStore(chatDraftStore.subscribePresence, chatDraftStore.getPresenceSnapshot);

function applySingleEdit(drafts: Record<string, ChatDraft>, chatId: string, edit: ChatDraft | null) {
	const next = { ...drafts };
	if (edit) {
		next[chatId] = edit;
	} else {
		delete next[chatId];
	}
	return next;
}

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

/** Ensures a `removeItem` storage event fires in sibling tabs even when no draft had been flushed yet. */
function removeDrafts(): void {
	try {
		if (localStorage.getItem(STORAGE_KEY) === null) {
			localStorage.setItem(STORAGE_KEY, '{}');
		}
		localStorage.removeItem(STORAGE_KEY);
	} catch {
		// Storage unavailable
	}
}
