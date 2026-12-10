// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

afterEach(() => {
	cleanup();
	followUpSuggestionsStore.clearPrompt('chat-1');
});

describe('FollowUpSuggestions', () => {
	it('highlights the suggestion the chat input holds', () => {
		render(
			<SetChatInputCallbackProvider>
				<FollowUpSuggestions toolPart={TOOL_PART} />
			</SetChatInputCallbackProvider>,
		);

		act(() => followUpSuggestionsStore.setPrompt('chat-1', 'By month'));
		expect(highlightedSuggestions()).toEqual(['By month']);

		act(() => followUpSuggestionsStore.setPrompt('chat-1', 'By month and region'));
		expect(highlightedSuggestions()).toEqual([]);
	});

	it('stops offering its suggestions to the chat input once it unmounts', () => {
		const { unmount } = render(
			<SetChatInputCallbackProvider>
				<FollowUpSuggestions toolPart={TOOL_PART} />
			</SetChatInputCallbackProvider>,
		);
		expect(followUpSuggestionsStore.getNext('chat-1', 1)).toBe('By region');

		unmount();
		expect(followUpSuggestionsStore.getNext('chat-1', 1)).toBeUndefined();
	});
});

function highlightedSuggestions() {
	return screen
		.getAllByRole('button')
		.filter((button) => button.getAttribute('aria-current') === 'true')
		.map((button) => button.textContent);
}
