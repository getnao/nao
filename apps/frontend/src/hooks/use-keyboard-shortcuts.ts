import { useEffect, useRef } from 'react';

import type { ShortcutDefinition, ShortcutId } from '@/lib/keyboard-shortcuts';
import type { Shortcut } from '@/lib/platform';
import { isTypingTarget, SHORTCUTS } from '@/lib/keyboard-shortcuts';
import { matchesShortcut } from '@/lib/platform';

type ShortcutHandlers = Partial<Record<ShortcutId, () => void>>;

export function useKeyboardShortcuts(handlers: ShortcutHandlers) {
	const handlersRef = useRef(handlers);
	handlersRef.current = handlers;

	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			for (const entry of SHORTCUTS) {
				const handler = handlersRef.current[entry.id];
				if (!handler) {
					continue;
				}
				if (isTypingTarget(event) && !isAllowedWhileTyping(entry)) {
					continue;
				}
				if (!hasModifierKey(entry.shortcut) && !isNothingFocused(event)) {
					continue;
				}
				const shortcuts = [entry.shortcut, ...(entry.alternateShortcuts ?? [])];
				if (shortcuts.some((shortcut) => matchesShortcut(event, shortcut))) {
					event.preventDefault();
					if (!event.repeat) {
						handler();
					}
					return;
				}
			}
		};

		document.addEventListener('keydown', handleKeyDown);
		return () => document.removeEventListener('keydown', handleKeyDown);
	}, []);
}

function isAllowedWhileTyping(entry: ShortcutDefinition): boolean {
	return Boolean(entry.allowInInput || hasModifierKey(entry.shortcut));
}

function hasModifierKey(shortcut: Shortcut): boolean {
	return Boolean(shortcut.mod || shortcut.ctrl || shortcut.alt);
}

/** Keeps plain keys like Space for the focused button, link, menu or dialog. */
function isNothingFocused(event: KeyboardEvent): boolean {
	return event.target === document.body || event.target === document.documentElement;
}
