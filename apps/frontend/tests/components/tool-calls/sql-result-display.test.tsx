// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubResizeObserver } from '../../helpers/browser-stubs';
import { createTestQueryClient } from '../../helpers/query-client';
import type { executeSql } from '@nao/shared/tools';

import { SqlResultDisplay } from '@/components/tool-calls/sql-result-display';

vi.mock('@/main', () => {
	const procedure = { queryOptions: () => ({ queryKey: ['unused'], queryFn: () => null }) };
	return { trpc: { chat: { getQueryRows: procedure }, project: { getDisplaySettings: procedure } } };
});

const output = {
	id: 'q1',
	columns: ['n'],
	data: Array.from({ length: 30 }, (_, index) => ({ n: index })),
	row_count: 30,
} as unknown as executeSql.Output;

describe('SqlResultDisplay', () => {
	let containerHeight = 0;
	let resize: () => void;

	beforeEach(() => {
		resize = stubResizeObserver();
		vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => containerHeight);
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it.each([
		['shows ten rows per page by default', false, 10],
		['shows as many rows as fit in the filled height', true, 12],
	])('%s', (_, fillHeight, expectedRows) => {
		containerHeight = 37 + 41 + 29 * 12 + 20;

		const { container } = renderDisplay(fillHeight);

		expect(container.querySelectorAll('tbody tr')).toHaveLength(expectedRows);
	});

	it('fits and stretches the rows to a new height', () => {
		containerHeight = 37 + 41 + 29 * 12;
		const { container } = renderDisplay(true);

		containerHeight = 37 + 41 + 29 * 5 + 10;
		act(resize);

		expect(container.querySelectorAll('tbody tr')).toHaveLength(5);
		const fillingContainer = container.querySelector<HTMLElement>('[style*="--table-row-height"]');
		expect(fillingContainer?.style.getPropertyValue('--table-row-height')).toBe('31px');
	});
});

function renderDisplay(fillHeight: boolean) {
	return render(
		<QueryClientProvider client={createTestQueryClient()}>
			<SqlResultDisplay output={output} fillHeight={fillHeight} />
		</QueryClientProvider>,
	);
}
