// @vitest-environment jsdom

import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from '@nao/shared/utils';
import type { UIMessage } from '@nao/backend/chat';
import type { AutomationDraftUpdate } from '@nao/shared/automation-draft';
import { useAutomationDraftUpdates } from '@/hooks/use-automation-draft-updates';

const mocks = vi.hoisted(() => ({
	messages: [] as unknown[],
	savedMessages: undefined as unknown[] | undefined,
}));

vi.mock('@/main', () => ({ trpc: {} }));
vi.mock('@/contexts/agent.provider', () => ({
	useAgentMessagesSelector: <T,>(selector: (messages: never) => T) => selector(mocks.messages as never),
}));
vi.mock('@/hooks/use-chat-id', () => ({ useChatId: () => 'chat-1' }));
vi.mock('@/queries/use-chat-query', () => ({
	useChatQuery: () => ({ data: mocks.savedMessages ? { messages: mocks.savedMessages } : undefined }),
}));

const onSave = vi.fn();

afterEach(() => {
	cleanup();
	mocks.messages = [];
	mocks.savedMessages = undefined;
	onSave.mockReset();
});

describe('useAutomationDraftUpdates', () => {
	it('hands each new change over once it is settled', () => {
		const onUpdate = vi.fn();
		const handledUpdates = createHandledUpdates();
		const { rerender } = renderHook(() =>
			useAutomationDraftUpdates({ isResumed: false, handledUpdates, onUpdate, onSave }),
		);

		mocks.messages = [assistantMessage([updatePart('call-1', { title: 'Daily' }, 'input-available')])];
		rerender();
		expect(onUpdate).not.toHaveBeenCalled();

		mocks.messages = [assistantMessage([updatePart('call-1', { title: 'Daily' })])];
		rerender();
		mocks.messages = [...mocks.messages];
		rerender();

		expect(onUpdate).toHaveBeenCalledOnce();
		expect(onUpdate).toHaveBeenCalledWith({ title: 'Daily' });
	});

	it('leaves out the changes a resumed conversation already made', () => {
		const onUpdate = vi.fn();
		const pastMessage = assistantMessage([updatePart('call-1', { title: 'Old' })]);
		mocks.savedMessages = [pastMessage];
		const handledUpdates = createHandledUpdates();
		const { rerender } = renderHook(() =>
			useAutomationDraftUpdates({ isResumed: true, handledUpdates, onUpdate, onSave }),
		);

		mocks.messages = [pastMessage];
		rerender();
		expect(onUpdate).not.toHaveBeenCalled();

		mocks.messages = [pastMessage, assistantMessage([updatePart('call-2', { webhookEnabled: true })])];
		rerender();

		expect(onUpdate).toHaveBeenCalledOnce();
		expect(onUpdate).toHaveBeenCalledWith({ webhookEnabled: true });
	});

	it('hands over a change settled before a resumed conversation loaded its saved messages', () => {
		const onUpdate = vi.fn();
		const pastMessage = assistantMessage([updatePart('call-1', { title: 'Old' })]);
		mocks.messages = [pastMessage, assistantMessage([updatePart('call-2', { title: 'New' })])];
		mocks.savedMessages = [pastMessage];

		renderHook(() =>
			useAutomationDraftUpdates({ isResumed: true, handledUpdates: createHandledUpdates(), onUpdate, onSave }),
		);

		expect(onUpdate).toHaveBeenCalledExactlyOnceWith({ title: 'New' });
	});

	it('does not hand a change over again when the chat is reopened', () => {
		const onUpdate = vi.fn();
		const handledUpdates = createHandledUpdates();
		mocks.messages = [assistantMessage([updatePart('call-1', { title: 'Daily' })])];
		const firstMount = renderHook(() =>
			useAutomationDraftUpdates({ isResumed: false, handledUpdates, onUpdate, onSave }),
		);
		expect(onUpdate).toHaveBeenCalledOnce();

		firstMount.unmount();
		renderHook(() => useAutomationDraftUpdates({ isResumed: false, handledUpdates, onUpdate, onSave }));

		expect(onUpdate).toHaveBeenCalledOnce();
	});

	it('ignores failed changes and other tools', () => {
		const onUpdate = vi.fn();
		const handledUpdates = createHandledUpdates();
		const { rerender } = renderHook(() =>
			useAutomationDraftUpdates({ isResumed: false, handledUpdates, onUpdate, onSave }),
		);

		mocks.messages = [
			assistantMessage([
				updatePart('call-1', { title: 'Daily' }, 'output-error'),
				{ type: 'tool-get_automation', toolCallId: 'call-2', state: 'output-available', input: {}, output: {} },
			]),
		];
		rerender();

		expect(onUpdate).not.toHaveBeenCalled();
		expect(onSave).not.toHaveBeenCalled();
	});

	it('reports each save once, leaving out failed ones and those of a resumed conversation', () => {
		const onUpdate = vi.fn();
		const pastMessage = assistantMessage([savePart('call-1')]);
		mocks.savedMessages = [pastMessage];
		const handledUpdates = createHandledUpdates();
		const { rerender } = renderHook(() =>
			useAutomationDraftUpdates({ isResumed: true, handledUpdates, onUpdate, onSave }),
		);

		mocks.messages = [pastMessage, assistantMessage([savePart('call-2', 'output-error')])];
		rerender();
		expect(onSave).not.toHaveBeenCalled();

		mocks.messages = [...mocks.messages, assistantMessage([savePart('call-3')])];
		rerender();
		mocks.messages = [...mocks.messages];
		rerender();

		expect(onSave).toHaveBeenCalledOnce();
		expect(onUpdate).not.toHaveBeenCalled();
	});
});

function createHandledUpdates() {
	return { updates: new Map(), saves: new Map() };
}

function savePart(toolCallId: string, state = 'output-available') {
	return {
		type: 'tool-save_automation',
		toolCallId,
		state,
		input: {},
		...(state === 'output-available' && { output: { automation: {} } }),
		...(state === 'output-error' && { errorText: 'Add a trigger before saving.' }),
	};
}

function assistantMessage(parts: unknown[]): UIMessage {
	return { id: randomUUID(), role: 'assistant', parts } as UIMessage;
}

function updatePart(toolCallId: string, update: AutomationDraftUpdate, state = 'output-available') {
	return {
		type: 'tool-update_automation',
		toolCallId,
		state,
		input: {},
		...(state === 'output-available' && { output: { changedFields: [], update } }),
		...(state === 'output-error' && { errorText: 'Invalid cron' }),
	};
}
