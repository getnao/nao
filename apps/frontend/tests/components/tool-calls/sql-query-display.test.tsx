// @vitest-environment jsdom

import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SqlQueryDisplay } from '@/components/tool-calls/sql-query-display';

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
});
