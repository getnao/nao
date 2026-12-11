// @vitest-environment jsdom

import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_CACHED_SQL_QUERIES, SqlQueryDisplay } from '@/components/tool-calls/sql-query-display';

const mocks = vi.hoisted(() => ({
	tokenizeSql: vi.fn(),
}));

vi.mock('@/lib/sql-highlighter', () => ({
	tokenizeSql: mocks.tokenizeSql,
}));

describe('SqlQueryDisplay', () => {
	beforeEach(() => {
		mocks.tokenizeSql.mockReset();
	});

	afterEach(cleanup);

	it('renders plain SQL immediately and updates with highlighted tokens once resolved', async () => {
		mocks.tokenizeSql.mockResolvedValueOnce([
			[
				{ content: 'SELECT', style: { '--shiki-light': '#00f', '--shiki-dark': '#9cf' } },
				{ content: ' 42', style: { '--shiki-light': '#090', '--shiki-dark': '#9f9' } },
			],
		]);

		const { container } = render(<SqlQueryDisplay query='  SELECT 42  ' />);

		expect(container.textContent).toBe('SELECT 42');

		await waitFor(() => {
			const firstToken = container.querySelector('code span span');
			expect(firstToken?.getAttribute('style')).toContain('--shiki-light: #00f');
		});
		expect(mocks.tokenizeSql).toHaveBeenCalledTimes(1);

		cleanup();
		render(<SqlQueryDisplay query='SELECT 42' />);
		expect(mocks.tokenizeSql).toHaveBeenCalledTimes(1);
	});

	it('evicts the oldest highlighted query once the cache is full', async () => {
		mocks.tokenizeSql.mockImplementation(async (code: string) => [[{ content: code, style: {} }]]);
		const queries = Array.from({ length: MAX_CACHED_SQL_QUERIES + 1 }, (_, index) => `SELECT ${index} AS evicted`);
		for (const query of queries) {
			render(<SqlQueryDisplay query={query} />);
			await act(async () => {});
			cleanup();
		}
		mocks.tokenizeSql.mockClear();

		render(<SqlQueryDisplay query={queries.at(-1)!} />);
		render(<SqlQueryDisplay query={queries[0]} />);

		expect(mocks.tokenizeSql).toHaveBeenCalledTimes(1);
		expect(mocks.tokenizeSql).toHaveBeenCalledWith(queries[0]);
	});
});
