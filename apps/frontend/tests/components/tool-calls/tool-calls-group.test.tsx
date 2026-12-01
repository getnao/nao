// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { GroupablePart } from '@/types/ai';
import { ToolCallsGroup } from '@/components/tool-calls/tool-calls-group';
import { ChatViewProvider } from '@/contexts/chat-view';

vi.mock('@/components/tool-calls', () => ({
	ToolCall: ({ toolPart }: { toolPart: { toolCallId: string } }) => <div>tool call {toolPart.toolCallId}</div>,
}));

vi.mock('@/components/tool-calls/mcp-sub-group', () => ({ McpToolCallsSubGroup: () => null }));

afterEach(cleanup);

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
		expect(container.querySelector('svg[viewBox="0 0 112 65"]')).toBeTruthy();
		expect(container.querySelector('.lucide-chevron-right')?.getAttribute('class')).toContain(
			'group-hover/work-row:opacity-100',
		);
	});

	it.each([
		[true, 'the chevron', false],
		[false, 'the finished logo', true],
	])('ends a work row that can be expanded (%s) with %s', (isExpandable, _label, showsLogo) => {
		const { container } = render(
			<ToolCallsGroup
				parts={[RUNNING_QUERY]}
				isSettled
				settledTitle='Worked for 9s'
				workingLabel='Working for 9s'
				isExpandable={isExpandable}
			/>,
		);

		expect(screen.getByText('Worked for 9s')).toBeTruthy();
		expect(screen.queryByText('Working for 9s')).toBeNull();
		expect(!!container.querySelector('svg[viewBox="0 0 112 65"]')).toBe(showsLogo);
	});
});
