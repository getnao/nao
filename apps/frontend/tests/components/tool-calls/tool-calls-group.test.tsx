// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { GroupablePart } from '@/types/ai';
import { ToolCallsGroup } from '@/components/tool-calls/tool-calls-group';
import { AssistantMessageProvider } from '@/contexts/assistant-message';
import { ChatViewProvider } from '@/contexts/chat-view';
import { MIN_TITLE_DISPLAY_MS } from '@/hooks/use-tool-group-summary-title';

vi.mock('@/components/tool-calls', () => ({
	ToolCall: ({ toolPart }: { toolPart: { toolCallId: string } }) => <div>tool call {toolPart.toolCallId}</div>,
}));

vi.mock('@/components/tool-calls/mcp-sub-group', () => ({ McpToolCallsSubGroup: () => null }));

vi.mock('@/hooks/use-branding', () => ({ useAppName: () => 'nao' }));

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

const LOGO = 'svg[viewBox="0 0 112 65"]';

const FAILED_READ = {
	type: 'tool-read',
	toolCallId: 'read-1',
	state: 'output-error',
	input: { file_path: 'nao_config.yaml' },
	errorText: 'Access denied: nao_config.yaml',
} as unknown as GroupablePart;

const RUNNING_QUERY = {
	type: 'tool-execute_sql',
	toolCallId: 'sql-1',
	state: 'input-available',
	input: { sql_query: 'select * from orders', name: 'orders' },
} as unknown as GroupablePart;

describe('ToolCallsGroup', () => {
	it.each([
		[true, 1],
		[false, 0],
	])('with isExpandable %s, opens on a failed tool when the view expands errors', (isExpandable, shownCalls) => {
		render(
			<ChatViewProvider expandOnError>
				<ToolCallsGroup
					parts={[FAILED_READ]}
					isSettled
					settledTitle='Worked for 4s'
					isExpandable={isExpandable}
				/>
			</ChatViewProvider>,
		);

		expect(screen.queryAllByText('tool call read-1')).toHaveLength(shownCalls);
		expect(screen.queryAllByRole('button')).toHaveLength(shownCalls);
	});

	it('titles a running group of only reasoning as Thinking', () => {
		const reasoning = { type: 'reasoning', text: 'Looking at orders', state: 'streaming' } as GroupablePart;
		render(<ToolCallsGroup parts={[reasoning]} isSettled={false} />);

		expect(screen.getByText('Thinking')).toBeTruthy();
	});

	it('keeps titling an opened running group of tools without a label as Exploring', () => {
		const unlabelledTool = {
			type: 'tool-unknown_tool',
			toolCallId: 'unknown-1',
			state: 'input-available',
			input: {},
		} as unknown as GroupablePart;
		vi.useFakeTimers();
		render(<ToolCallsGroup parts={[unlabelledTool]} isSettled={false} />);
		fireEvent.click(screen.getByRole('button'));
		act(() => vi.advanceTimersByTime(MIN_TITLE_DISPLAY_MS));

		expect(screen.getByRole('button').textContent).toBe('Exploring');
	});

	it('shows a folded story action as its status line instead of its card', () => {
		const createdStory = {
			type: 'tool-story',
			toolCallId: 'story-1',
			state: 'output-available',
			input: { action: 'create', id: 'revenue' },
			output: { success: true, id: 'revenue', version: 1 },
		} as unknown as GroupablePart;
		render(
			<AssistantMessageProvider isSettled>
				<ToolCallsGroup parts={[createdStory, FAILED_READ]} isSettled settledTitle='Worked for 4s' />
			</AssistantMessageProvider>,
		);
		fireEvent.click(screen.getByRole('button', { name: /Worked for 4s/ }));

		expect(screen.getByText('Created story')).toBeTruthy();
		expect(screen.queryByText('tool call story-1')).toBeNull();
		expect(screen.getByText('tool call read-1')).toBeTruthy();
	});

	it('opens on a folded story action that failed and counts it as an error', () => {
		const failedStory = {
			type: 'tool-story',
			toolCallId: 'story-1',
			state: 'output-available',
			input: { action: 'create', id: 'revenue' },
			output: { success: false, id: 'revenue', version: 0, error: '"code" and "title" are required' },
		} as unknown as GroupablePart;
		render(
			<ChatViewProvider expandOnError>
				<AssistantMessageProvider isSettled>
					<ToolCallsGroup parts={[failedStory]} isSettled settledTitle='Worked for 4s' />
				</AssistantMessageProvider>
			</ChatViewProvider>,
		);

		expect(screen.getByText('Worked for 4s (1 error)')).toBeTruthy();
		expect(screen.getByText('Could not create story')).toBeTruthy();
	});

	it('shows only the title when it cannot be expanded', () => {
		render(<ToolCallsGroup parts={[FAILED_READ]} isSettled settledTitle='Worked for 4s' isExpandable={false} />);

		expect(screen.getByText(/Worked for 4s/)).toBeTruthy();
	});

	it('leads a running work row with the logo, the time and the current step, and brings the chevron back on hover', () => {
		const { container } = render(
			<ToolCallsGroup parts={[RUNNING_QUERY]} isSettled={false} workingLabel='Working for 6s' />,
		);

		expect(screen.getByText('Working for 6s')).toBeTruthy();
		expect(screen.getByText('Running orders')).toBeTruthy();
		expect(container.querySelector(LOGO)).toBeTruthy();
		expect(container.querySelector('.lucide-chevron-right')?.getAttribute('class')).toContain(
			'group-hover/work-row:opacity-100',
		);
	});

	it('ends a work row that can be expanded with the chevron instead of the logo', () => {
		const { container } = render(
			<ToolCallsGroup
				parts={[RUNNING_QUERY]}
				isSettled
				settledTitle='Worked for 9s'
				workingLabel='Working for 9s'
			/>,
		);

		expect(screen.getByText('Worked for 9s')).toBeTruthy();
		expect(screen.queryByText('Working for 9s')).toBeNull();
		expect(container.querySelector(LOGO)).toBeNull();
		expect(container.querySelector('.lucide-chevron-right')).toBeTruthy();
	});

	it('fades the logo of a row that cannot open out once the work is done, leaving only the title', () => {
		vi.useFakeTimers();
		const props = { parts: [RUNNING_QUERY], settledTitle: 'Worked for 9s', workingLabel: 'Working for 9s' };
		const { container, rerender } = render(<ToolCallsGroup {...props} isSettled={false} isExpandable={false} />);
		rerender(<ToolCallsGroup {...props} isSettled isExpandable={false} />);

		expect(container.querySelector(LOGO)?.closest('span')?.className).toContain('opacity-0');
		act(() => vi.advanceTimersByTime(300));
		expect(container.querySelector(LOGO)).toBeNull();
		expect(screen.getByText('Worked for 9s')).toBeTruthy();
	});
});
