// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UIToolPart } from '@nao/backend/chat';

import { FollowUpSuggestions } from '@/components/chat-messages/follow-up-suggestions';
import { SetChatInputCallbackProvider } from '@/contexts/set-chat-input-callback';
import { followUpSuggestionsStore } from '@/stores/follow-up-suggestions';

vi.mock('@/hooks/use-chat-id', () => ({ useChatId: () => 'chat-1' }));

const TOOL_PART = {
	type: 'tool-suggest_follow_ups',
	toolCallId: 'follow-ups',
	state: 'input-available',
	input: { suggestions: ['By region', 'By month'] },
} as UIToolPart<'suggest_follow_ups'>;

const resizeCallbacks = new Set<ResizeObserverCallback>();

beforeEach(() => {
	vi.stubGlobal(
		'ResizeObserver',
		class {
			constructor(private readonly callback: ResizeObserverCallback) {}
			observe() {
				resizeCallbacks.add(this.callback);
			}
			disconnect() {
				resizeCallbacks.delete(this.callback);
			}
		},
	);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	resizeCallbacks.clear();
	followUpSuggestionsStore.clearPrompt('chat-1');
});

describe('FollowUpSuggestions', () => {
	it('highlights the suggestion the chat input holds', () => {
		renderSuggestions();

		act(() => followUpSuggestionsStore.setPrompt('chat-1', 'By month'));
		expect(highlightedSuggestions()).toEqual(['By month']);

		act(() => followUpSuggestionsStore.setPrompt('chat-1', 'By month and region'));
		expect(highlightedSuggestions()).toEqual([]);
	});

	it('keeps the highlight behind the selected suggestion when the list resizes', () => {
		const { container } = renderSuggestions();
		act(() => followUpSuggestionsStore.setPrompt('chat-1', 'By month'));

		Object.defineProperty(screen.getByRole('button', { name: 'By month' }), 'offsetTop', { value: 72 });
		resizeCallbacks.forEach((callback) => callback([], {} as ResizeObserver));

		const highlight = container.querySelector<HTMLElement>('[data-slot="follow-up-highlight"]');
		expect(highlight?.style.top).toBe('72px');
	});

	it('shows a repeated suggestion once, so the arrow keys can reach the ones after it', () => {
		renderSuggestions({ ...TOOL_PART, input: { suggestions: ['By region', 'By region', 'By month'] } });
		act(() => followUpSuggestionsStore.setPrompt('chat-1', 'By region'));

		expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['By region', 'By month']);
		expect(followUpSuggestionsStore.getNext('chat-1', 1)).toBe('By month');
	});

	it('stops offering its suggestions to the chat input once it unmounts', () => {
		const { unmount } = renderSuggestions();
		expect(followUpSuggestionsStore.getNext('chat-1', 1)).toBe('By region');

		unmount();
		expect(followUpSuggestionsStore.getNext('chat-1', 1)).toBeUndefined();
	});
});

function renderSuggestions(toolPart = TOOL_PART) {
	return render(
		<SetChatInputCallbackProvider>
			<FollowUpSuggestions toolPart={toolPart} />
		</SetChatInputCallbackProvider>,
	);
}

function highlightedSuggestions() {
	return screen
		.getAllByRole('button')
		.filter((button) => button.getAttribute('aria-current') === 'true')
		.map((button) => button.textContent);
}
