import { afterEach, describe, expect, it } from 'vitest';
import { followUpSuggestionsStore } from '@/stores/follow-up-suggestions';

const CHAT_ID = 'chat-follow-ups';
const SUGGESTIONS = ['By region', 'By month', 'By product'];

afterEach(() => {
	followUpSuggestionsStore.hide(CHAT_ID);
	followUpSuggestionsStore.clearPrompt(CHAT_ID);
});

describe('followUpSuggestionsStore', () => {
	it.each([
		['an empty prompt, up', '', -1, 'By product'],
		['an empty prompt, down', '  ', 1, 'By region'],
		['the first suggestion, up', 'By region', -1, 'By product'],
		['the first suggestion, down', 'By region', 1, 'By month'],
		['the last suggestion, down', 'By product ', 1, 'By region'],
		['a typed question, down', 'Why did sales drop?', 1, undefined],
	] as const)('steps from %s', (_label, prompt, step, expected) => {
		followUpSuggestionsStore.show(CHAT_ID, SUGGESTIONS);
		followUpSuggestionsStore.setPrompt(CHAT_ID, prompt);

		expect(followUpSuggestionsStore.getNext(CHAT_ID, step)).toBe(expected);
	});

	it('has nothing to step through once the suggestions are hidden', () => {
		followUpSuggestionsStore.show(CHAT_ID, SUGGESTIONS);
		followUpSuggestionsStore.hide(CHAT_ID);

		expect(followUpSuggestionsStore.getNext(CHAT_ID, 1)).toBeUndefined();
	});

	it.each([
		['the suggestion the prompt holds', 'By month', 1],
		['no suggestion for a typed question', 'By month and region', -1],
		['no suggestion for an empty prompt', '', -1],
	])('highlights %s', (_label, prompt, expected) => {
		followUpSuggestionsStore.show(CHAT_ID, SUGGESTIONS);
		followUpSuggestionsStore.setPrompt(CHAT_ID, prompt);

		expect(followUpSuggestionsStore.getHighlightedIndex(CHAT_ID)).toBe(expected);
	});
});
