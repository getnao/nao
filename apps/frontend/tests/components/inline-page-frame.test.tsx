// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { TRPCClientError } from '@trpc/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestQueryClient } from '../helpers/query-client';
import type { ReactNode } from 'react';
import { useChatQueryData } from '@/components/inline-page-frame';

const mocks = vi.hoisted(() => ({ isRunning: false, fetchRows: vi.fn() }));

vi.mock('@/contexts/agent.provider', () => ({ useAgentRunning: () => mocks.isRunning }));
vi.mock('@/main', () => ({
	trpc: {
		chat: {
			getQueryData: {
				queryOptions: (input: { queryId: string }) => ({
					queryKey: ['getQueryData', input],
					queryFn: () => mocks.fetchRows(input.queryId),
				}),
			},
		},
	},
}));

const ROWS = { columns: ['total'], data: [{ total: 3 }] };
const NOT_FOUND = new TRPCClientError('Query q1 was not run in this chat.', {
	result: { error: { data: { code: 'NOT_FOUND' } } } as never,
});

function renderUseChatQueryData() {
	const queryClient = createTestQueryClient();
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
	return renderHook(() => useChatQueryData('chat-1'), { wrapper });
}

describe('useChatQueryData', () => {
	beforeEach(() => {
		mocks.isRunning = false;
		mocks.fetchRows.mockReset();
	});

	it('reads a query of the running answer again once the answer is saved', async () => {
		mocks.isRunning = true;
		mocks.fetchRows.mockRejectedValueOnce(NOT_FOUND).mockResolvedValueOnce(ROWS);
		const hook = renderUseChatQueryData();

		const rows = hook.result.current('q1', false);
		await vi.waitFor(() => expect(mocks.fetchRows).toHaveBeenCalledOnce());
		mocks.isRunning = false;
		act(() => hook.rerender());

		await expect(rows).resolves.toEqual(ROWS);
		expect(mocks.fetchRows).toHaveBeenCalledTimes(2);
	});

	it('fails at once on a query missing when no answer runs', async () => {
		mocks.fetchRows.mockRejectedValueOnce(NOT_FOUND);
		const hook = renderUseChatQueryData();

		await expect(hook.result.current('q1', false)).rejects.toBe(NOT_FOUND);
		expect(mocks.fetchRows).toHaveBeenCalledOnce();
	});
});
