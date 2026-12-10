// @vitest-environment jsdom

import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useKeyboardShortcuts } from '@/hooks/use-keyboard-shortcuts';
import { isMac } from '@/lib/platform';

afterEach(() => {
	cleanup();
	document.body.innerHTML = '';
});

describe('useKeyboardShortcuts', () => {
	it('runs a plain-key shortcut when nothing is focused', () => {
		const focusChatInput = vi.fn();
		renderHook(() => useKeyboardShortcuts({ 'focus-chat-input': focusChatInput }));

		const event = pressKey(document.body, ' ');

		expect(focusChatInput).toHaveBeenCalledOnce();
		expect(event.defaultPrevented).toBe(true);
	});

	it.each(['button', 'a', 'input', 'textarea'])('leaves a plain key to a focused %s', (tagName) => {
		const focusChatInput = vi.fn();
		renderHook(() => useKeyboardShortcuts({ 'focus-chat-input': focusChatInput }));
		const element = document.body.appendChild(document.createElement(tagName));
		element.setAttribute('href', '#');

		const event = pressKey(element, ' ');

		expect(focusChatInput).not.toHaveBeenCalled();
		expect(event.defaultPrevented).toBe(false);
	});

	it('still runs modifier shortcuts from a focused button', () => {
		const toggleSidebar = vi.fn();
		renderHook(() => useKeyboardShortcuts({ 'toggle-sidebar': toggleSidebar }));
		const button = document.body.appendChild(document.createElement('button'));

		pressKey(button, 'b', { metaKey: isMac, ctrlKey: !isMac });

		expect(toggleSidebar).toHaveBeenCalledOnce();
	});
});

function pressKey(target: EventTarget, key: string, modifiers: KeyboardEventInit = {}): KeyboardEvent {
	const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
	target.dispatchEvent(event);
	return event;
}
