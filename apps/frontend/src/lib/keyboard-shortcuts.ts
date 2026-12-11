import { ADD_SELECTION_TO_CHAT_SHORTCUT } from '@nao/shared/keyboard-shortcut';
import type { Shortcut } from '@/lib/platform';
import { formatShortcut, formatShortcutLabel, isMac } from '@/lib/platform';

export type ShortcutId =
	| 'toggle-sidebar'
	| 'command-menu'
	| 'toggle-theme'
	| 'new-chat'
	| 'settle-chat'
	| 'go-to-stories'
	| 'toggle-story-chat'
	| 'keyboard-help'
	| 'stop-generation'
	| 'focus-chat-input'
	| 'cycle-model'
	| 'swap-steer-queue'
	| 'select-follow-up'
	| 'go-to-file'
	| 'close-file-tab'
	| 'toggle-test-drawer'
	| 'run-tests'
	| 'add-selection-to-chat'
	| 'add-block-to-chat'
	| 'report-issue';
export type ShortcutGroup = 'General' | 'Navigation' | 'Chat' | 'File Explorer';

export type ShortcutDefinition = {
	id: ShortcutId;
	label: string;
	group: ShortcutGroup;
	shortcut: Shortcut;
	alternateShortcuts?: readonly Shortcut[];
	allowInInput?: boolean;
	isHandledInStory?: boolean;
	isSettingsOnly?: boolean;
	isInternal?: boolean;
};

export const SHORTCUTS: readonly ShortcutDefinition[] = [
	{
		id: 'toggle-sidebar',
		label: 'Toggle sidebar',
		group: 'General',
		shortcut: { mod: true, key: 'b' },
	},
	{
		id: 'toggle-story-chat',
		label: 'Toggle story side panel',
		group: 'General',
		shortcut: { mod: true, shift: true, key: 'b' },
	},
	{
		id: 'command-menu',
		label: 'Command menu',
		group: 'General',
		shortcut: { mod: true, key: 'k' },
	},
	{
		id: 'toggle-theme',
		label: 'Toggle light/dark mode',
		group: 'General',
		shortcut: { mod: true, shift: true, key: 'l' },
	},
	{
		id: 'keyboard-help',
		label: 'Keyboard shortcuts',
		group: 'General',
		shortcut: { mod: true, key: '/' },
		alternateShortcuts: [{ mod: true, key: ':' }],
	},
	{
		id: 'new-chat',
		label: 'New chat',
		group: 'Navigation',
		shortcut: { mod: true, shift: true, key: 'o' },
	},
	// Takes over Go to Stories while the open chat of the zen sidebar can be settled, so it must come first.
	{
		id: 'settle-chat',
		label: 'Settle the open chat',
		group: 'Chat',
		shortcut: { mod: true, shift: true, key: 's' },
	},
	{
		id: 'go-to-stories',
		label: 'Go to Stories',
		group: 'Navigation',
		shortcut: { mod: true, shift: true, key: 's' },
	},
	{
		id: 'stop-generation',
		label: 'Cancel messages',
		group: 'Chat',
		shortcut: { ctrl: true, key: 'c' },
	},
	{
		id: 'focus-chat-input',
		label: 'Focus the chat input',
		group: 'Chat',
		shortcut: { key: ' ' },
	},
	// Handled by the chat input alone, so that Shift+Tab keeps moving focus everywhere else.
	{
		id: 'cycle-model',
		label: 'Cycle model',
		group: 'Chat',
		shortcut: { shift: true, key: 'Tab' },
	},
	// Handled by the chat input alone: while the agent runs, it does what Enter does not (steer or queue).
	{
		id: 'swap-steer-queue',
		label: 'Steer the running agent instead of queuing',
		group: 'Chat',
		shortcut: { mod: true, key: 'Enter' },
	},
	// Handled by the chat input alone, while its prompt is empty or holds a suggestion.
	{
		id: 'select-follow-up',
		label: 'Select a follow-up suggestion',
		group: 'Chat',
		shortcut: { key: 'ArrowUp' },
		alternateShortcuts: [{ key: 'ArrowDown' }],
	},
	{
		id: 'go-to-file',
		label: 'Go to file',
		group: 'File Explorer',
		shortcut: { mod: true, key: 'p' },
		isSettingsOnly: true,
	},
	// Browsers keep Cmd+W, and Ctrl+W outside macOS, to close their own tab.
	{
		id: 'close-file-tab',
		label: 'Close the file tab',
		group: 'File Explorer',
		shortcut: isMac ? { ctrl: true, key: 'w' } : { alt: true, key: 'w' },
	},
	{
		id: 'toggle-test-drawer',
		label: 'Show or hide the tests',
		group: 'File Explorer',
		shortcut: { mod: true, key: 'j' },
	},
	{
		id: 'run-tests',
		label: 'Run the tests',
		group: 'File Explorer',
		shortcut: { mod: true, key: 'e' },
	},
	{
		id: 'add-selection-to-chat',
		label: 'Add selection to chat',
		group: 'Chat',
		shortcut: ADD_SELECTION_TO_CHAT_SHORTCUT,
		isHandledInStory: true,
	},
	{
		id: 'add-block-to-chat',
		label: 'Add story block to chat',
		group: 'Chat',
		shortcut: { mod: true, key: 'Click' },
		isHandledInStory: true,
	},
	{
		id: 'report-issue',
		label: 'Report an issue on GitHub',
		group: 'General',
		shortcut: { mod: true, key: 'i' },
		isInternal: true,
	},
];

export function getShortcut(id: ShortcutId): ShortcutDefinition {
	const shortcut = SHORTCUTS.find((entry) => entry.id === id);
	if (!shortcut) {
		throw new Error(`Unknown keyboard shortcut: ${id}`);
	}
	return shortcut;
}

export function getShortcutTokens(id: ShortcutId): string[] {
	return formatShortcut(getShortcut(id).shortcut);
}

export function getAppWideShortcuts(): Shortcut[] {
	return SHORTCUTS.filter(
		(entry) => entry.shortcut.mod && !entry.isHandledInStory && !entry.isSettingsOnly && !entry.isInternal,
	).flatMap((entry) => [entry.shortcut, ...(entry.alternateShortcuts ?? [])]);
}

export function getShortcutLabel(id: ShortcutId): string {
	const { shortcut, alternateShortcuts = [] } = getShortcut(id);
	return [shortcut, ...alternateShortcuts].map(formatShortcutLabel).join(' · ');
}

export function isTypingTarget(event: KeyboardEvent): boolean {
	const target = event.target instanceof HTMLElement ? event.target : null;
	const activeElement = typeof document !== 'undefined' ? document.activeElement : null;

	return isEditableElement(target) || (activeElement instanceof HTMLElement && isEditableElement(activeElement));
}

function isEditableElement(element: HTMLElement | null): boolean {
	return element?.tagName === 'INPUT' || element?.tagName === 'TEXTAREA' || Boolean(element?.isContentEditable);
}
