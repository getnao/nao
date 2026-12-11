// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { chatDraftStore } from '@/stores/chat-drafts';

describe('chatDraftStore', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		chatDraftStore.clear();
	});

	afterEach(() => {
		chatDraftStore.clear();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('debounces localStorage writes during rapid edits and flushes after the delay', () => {
		const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
		const getItemSpy = vi.spyOn(Storage.prototype, 'getItem');

		chatDraftStore.set('chat-1', { text: 'a', mentions: [] });
		chatDraftStore.set('chat-1', { text: 'ab', mentions: [] });
		chatDraftStore.set('chat-1', { text: 'abc', mentions: [] });

		expect(chatDraftStore.get('chat-1')?.text).toBe('abc');
		expect(setItemSpy).not.toHaveBeenCalled();
		expect(getItemSpy).not.toHaveBeenCalled();

		vi.advanceTimersByTime(300);

		expect(setItemSpy).toHaveBeenCalledTimes(1);
		expect(JSON.parse(localStorage.getItem('nao-chat-drafts') ?? '{}')).toEqual({
			'chat-1': { text: 'abc', mentions: [] },
		});
	});

	it('flushes immediately when a draft is cleared or beforeunload fires', () => {
		const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

		chatDraftStore.set('chat-1', { text: 'hello', mentions: [] });
		window.dispatchEvent(new Event('beforeunload'));
		expect(setItemSpy).toHaveBeenCalledTimes(1);

		chatDraftStore.set('chat-1', { text: '   ', mentions: [] });
		expect(setItemSpy).toHaveBeenCalledTimes(2);
		expect(chatDraftStore.get('chat-1')).toBeUndefined();
	});

	it('notifies presence listeners only when draft membership changes', () => {
		const listener = vi.fn();
		const unsubscribe = chatDraftStore.subscribePresence(listener);

		chatDraftStore.set('chat-1', { text: 'h', mentions: [] });
		expect(listener).toHaveBeenCalledTimes(1);
		expect(chatDraftStore.getPresenceSnapshot().has('chat-1')).toBe(true);

		chatDraftStore.set('chat-1', { text: 'he', mentions: [] });
		chatDraftStore.set('chat-1', { text: 'hel', mentions: [] });
		expect(listener).toHaveBeenCalledTimes(1);

		chatDraftStore.set('chat-1', { text: '', mentions: [] });
		expect(listener).toHaveBeenCalledTimes(2);
		expect(chatDraftStore.getPresenceSnapshot().has('chat-1')).toBe(false);

		unsubscribe();
	});

	it.each([
		['the draft key is removed', new StorageEvent('storage', { key: 'nao-chat-drafts', newValue: null })],
		['all storage is cleared', new StorageEvent('storage', { key: null, newValue: null })],
	])('drops pending edits and cancels the flush when %s in another tab', (_case, event) => {
		const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

		chatDraftStore.set('chat-1', { text: 'unsaved secret', mentions: [] });
		window.dispatchEvent(event);

		expect(chatDraftStore.get('chat-1')).toBeUndefined();
		expect(chatDraftStore.getPresenceSnapshot().size).toBe(0);

		vi.advanceTimersByTime(500);
		window.dispatchEvent(new Event('beforeunload'));
		expect(setItemSpy).not.toHaveBeenCalled();
		expect(localStorage.getItem('nao-chat-drafts')).toBeNull();
	});
});
