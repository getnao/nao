import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { SelectorStore } from './abstract-store';

export type FollowUpStep = -1 | 1;

type FollowUpSuggestionsState = {
	suggestions: Record<string, readonly string[]>;
	prompts: Record<string, string>;
};

const NO_SUGGESTIONS: readonly string[] = [];

/** The follow-up suggestions shown under each chat's last answer, and the prompt its chat input holds. */
class FollowUpSuggestionsStore extends SelectorStore<FollowUpSuggestionsState> {
	protected state: FollowUpSuggestionsState = { suggestions: {}, prompts: {} };

	show = (chatId: string, suggestions: readonly string[]) => {
		this.state = { ...this.state, suggestions: { ...this.state.suggestions, [chatId]: suggestions } };
		this.notify(chatId);
	};

	hide = (chatId: string) => {
		const { [chatId]: _hidden, ...suggestions } = this.state.suggestions;
		this.state = { ...this.state, suggestions };
		this.notify(chatId);
	};

	setPrompt = (chatId: string, prompt: string) => {
		if (this.state.prompts[chatId] === prompt) {
			return;
		}
		this.state = { ...this.state, prompts: { ...this.state.prompts, [chatId]: prompt } };
		this.notify(chatId);
	};

	clearPrompt = (chatId: string) => {
		const { [chatId]: _cleared, ...prompts } = this.state.prompts;
		this.state = { ...this.state, prompts };
		this.notify(chatId);
	};

	getHighlightedIndex = (chatId: string): number => {
		const prompt = this.getPrompt(chatId);
		return prompt ? this.getSuggestions(chatId).indexOf(prompt) : -1;
	};

	/** Steps through the suggestions from an empty prompt or one holding a suggestion, wrapping at both ends. */
	getNext = (chatId: string, step: FollowUpStep): string | undefined => {
		const suggestions = this.getSuggestions(chatId);
		const currentIndex = this.getHighlightedIndex(chatId);
		if (!suggestions.length || (this.getPrompt(chatId) && currentIndex === -1)) {
			return undefined;
		}
		const startIndex = currentIndex === -1 ? (step === 1 ? -1 : 0) : currentIndex;
		return suggestions[(startIndex + step + suggestions.length) % suggestions.length];
	};

	private getSuggestions = (chatId: string) => this.state.suggestions[chatId] ?? NO_SUGGESTIONS;

	private getPrompt = (chatId: string) => this.state.prompts[chatId]?.trim() ?? '';
}

export const followUpSuggestionsStore = new FollowUpSuggestionsStore();

export function useShowFollowUpSuggestions(chatId: string | undefined, suggestions: readonly string[]): void {
	useEffect(() => {
		if (!chatId) {
			return;
		}
		followUpSuggestionsStore.show(chatId, suggestions);
		return () => followUpSuggestionsStore.hide(chatId);
	}, [chatId, suggestions]);
}

export function useSyncFollowUpPrompt(chatId: string | undefined, prompt: string | undefined, enabled: boolean): void {
	useEffect(() => {
		if (!enabled || !chatId) {
			return;
		}
		return () => followUpSuggestionsStore.clearPrompt(chatId);
	}, [enabled, chatId]);

	useEffect(() => {
		if (enabled && chatId && prompt !== undefined) {
			followUpSuggestionsStore.setPrompt(chatId, prompt);
		}
	}, [enabled, chatId, prompt]);
}

export function useHighlightedFollowUpIndex(chatId: string | undefined): number {
	const subscribe = useCallback(
		(callback: () => void) => (chatId ? followUpSuggestionsStore.subscribe(chatId, callback) : () => {}),
		[chatId],
	);
	return useSyncExternalStore(subscribe, () => (chatId ? followUpSuggestionsStore.getHighlightedIndex(chatId) : -1));
}
