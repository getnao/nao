// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AutomationRunError } from '@/components/chat-messages/automation-run-error';

const mocks = vi.hoisted(() => ({
	chat: {} as { automationRun?: { status: string; errorMessage: string | null } },
}));

vi.mock('@/queries/use-chat-query', () => ({
	useChatQuery: ({ select }: { select: (chat: typeof mocks.chat) => unknown }) => ({ data: select(mocks.chat) }),
}));

afterEach(() => {
	cleanup();
	mocks.chat = {};
});

describe('AutomationRunError', () => {
	it('shows why the automation run of the chat failed', () => {
		mocks.chat = { automationRun: { status: 'failed', errorMessage: 'Database error: connection refused' } };

		render(<AutomationRunError chatId='chat-1' />);

		expect(screen.getByRole('alert').textContent).toBe('Automation run failedDatabase error: connection refused');
	});

	it.each([
		['a regular chat', {}],
		['a running run', { automationRun: { status: 'running', errorMessage: null } }],
		['a completed run', { automationRun: { status: 'completed', errorMessage: null } }],
		['a failed run without a reason', { automationRun: { status: 'failed', errorMessage: null } }],
	])('shows nothing for %s', (_label, chat) => {
		mocks.chat = chat;

		render(<AutomationRunError chatId='chat-1' />);

		expect(screen.queryByRole('alert')).toBeNull();
	});
});
