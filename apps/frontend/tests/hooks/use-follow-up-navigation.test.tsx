// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useFollowUpNavigation } from '@/hooks/use-follow-up-navigation';
import { followUpSuggestionsStore } from '@/stores/follow-up-suggestions';

const CHAT_ID = 'chat-navigation';

afterEach(() => {
	cleanup();
	followUpSuggestionsStore.hide(CHAT_ID);
});

describe('useFollowUpNavigation', () => {
	it.each([
		['ArrowUp picks the last suggestion', { key: 'ArrowUp' }, 'By month'],
		['ArrowDown picks the first suggestion', { key: 'ArrowDown' }, 'By region'],
		['Shift+ArrowUp keeps selecting text', { key: 'ArrowUp', shiftKey: true }, undefined],
		['Alt+ArrowDown keeps moving the caret', { key: 'ArrowDown', altKey: true }, undefined],
		['another key is left to the prompt', { key: 'ArrowLeft' }, undefined],
	])('from an empty prompt, %s', (_label, keyEvent, expected) => {
		const onSelect = renderPrompt({ prompt: '', enabled: true });

		const event = pressKey(keyEvent);

		expect(onSelect.mock.calls).toEqual(expected === undefined ? [] : [[expected]]);
		expect(event.defaultPrevented).toBe(expected !== undefined);
	});

	it.each([
		['a typed question', { prompt: 'Why did sales drop?', enabled: true }],
		['an input that does not fill from follow-ups', { prompt: '', enabled: false }],
	])('leaves the arrow keys alone for %s', (_label, options) => {
		const onSelect = renderPrompt(options);

		pressKey({ key: 'ArrowUp' });

		expect(onSelect).not.toHaveBeenCalled();
	});

	it('leaves the arrow keys to an open mention menu', () => {
		const onSelect = renderPrompt({ prompt: '', enabled: true, isMenuOpen: true });

		pressKey({ key: 'ArrowUp' });

		expect(onSelect).not.toHaveBeenCalled();
	});
});

function renderPrompt({
	prompt,
	enabled,
	isMenuOpen = false,
}: {
	prompt: string;
	enabled: boolean;
	isMenuOpen?: boolean;
}) {
	followUpSuggestionsStore.show(CHAT_ID, ['By region', 'By month']);
	const onSelect = vi.fn();
	render(<Prompt prompt={prompt} enabled={enabled} isMenuOpen={isMenuOpen} onSelect={onSelect} />);
	Object.defineProperty(screen.getByRole('textbox'), 'isContentEditable', { value: true });
	return onSelect;
}

function Prompt({
	prompt,
	enabled,
	isMenuOpen,
	onSelect,
}: {
	prompt: string;
	enabled: boolean;
	isMenuOpen: boolean;
	onSelect: (followUp: string) => void;
}) {
	const selectFollowUp = useFollowUpNavigation({ chatId: CHAT_ID, prompt, enabled, onSelect });
	return (
		<form onKeyDown={selectFollowUp}>
			<div
				role='textbox'
				contentEditable
				onKeyDown={(event) => {
					if (isMenuOpen) {
						event.preventDefault();
					}
				}}
			/>
		</form>
	);
}

function pressKey(init: KeyboardEventInit): KeyboardEvent {
	const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
	fireEvent(screen.getByRole('textbox'), event);
	return event;
}
