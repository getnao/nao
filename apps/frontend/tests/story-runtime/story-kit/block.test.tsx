// @vitest-environment jsdom

import { STORY_QUERY_ACCESS_DENIED_MESSAGE } from '@nao/shared/story-app';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubResizeObserver } from '../../helpers/browser-stubs';
import type * as StoryHost from '@/story-runtime/story-host';
import type { BlockData } from '@/story-runtime/story-kit/use-block-data';
import { Block, BlockState } from '@/story-runtime/story-kit/block';

const host = vi.hoisted(() => ({
	requestQuerySql: vi.fn(),
	requestQueryData: vi.fn(),
	exportTable: vi.fn(),
	requestBlockMenu: vi.fn(),
}));
vi.mock('@/story-runtime/story-host', async (importOriginal) => ({
	...(await importOriginal<typeof StoryHost>()),
	...host,
}));

const ROWS = [{ amount: 12 }, { amount: 30 }];
const READY_ROWS: BlockData = { status: 'ready', rows: ROWS, columns: ['amount'], error: null };

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

describe('Block', () => {
	beforeEach(() => {
		vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
		vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
	});

	it('shows the rows as the query returned them, then the SQL in place of the visual', async () => {
		stubResizeObserver();
		host.requestQuerySql.mockResolvedValue('select amount from sales');
		render(
			<Block
				kind='chart'
				queryId='query_views'
				title='Revenue'
				source={{ ...READY_ROWS, rows: [{ amount: '00123' }] }}
			>
				<p>the chart</p>
			</Block>,
		);

		fireEvent.click(screen.getByRole('button', { name: 'View data' }));

		expect(await screen.findByText('amount')).toBeDefined();
		expect(screen.getByText('00123')).toBeDefined();
		expect(screen.queryByText('the chart')).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'View SQL query' }));

		await waitFor(() =>
			expect([...document.querySelectorAll('code > span')].map((line) => line.textContent)).toEqual([
				'SELECT',
				'  amount',
				'FROM',
				'  sales',
			]),
		);

		fireEvent.click(screen.getByRole('button', { name: 'View chart' }));

		expect(screen.getByText('the chart')).toBeDefined();
	});

	it('hands a small block over to a menu of the host, with what the menu needs', () => {
		stubResizeObserver();
		vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(160);
		vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(48);
		render(
			<Block kind='kpi' queryId='query_kpi' title='Revenue' source={READY_ROWS}>
				<p>42</p>
			</Block>,
		);

		expect(screen.queryByRole('button', { name: 'View data' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Block actions' }));

		expect(host.requestBlockMenu).toHaveBeenCalledWith({
			block: { kind: 'kpi', title: 'Revenue', queryId: 'query_kpi' },
			anchor: { x: 0, y: 0 },
			columns: ['amount'],
			rows: ROWS,
			edit: undefined,
		});
	});

	it('reads the rows of its query when it is given none', async () => {
		host.requestQueryData.mockResolvedValue({ columns: ['amount'], data: ROWS });
		render(
			<Block kind='chart' queryId='query_own_rows'>
				<p>the chart</p>
			</Block>,
		);

		expect(await screen.findByRole('button', { name: 'View data' })).toBeDefined();
		expect(host.requestQueryData).toHaveBeenCalledWith('query_own_rows', expect.anything());
	});

	it('leaves a table, which has its own toolbar, without views of the unfiltered query', () => {
		render(
			<Block kind='data-table' queryId='query_table' title='Orders'>
				<p>the table</p>
			</Block>,
		);

		expect(screen.queryAllByRole('button')).toHaveLength(0);
		expect(host.requestQueryData).not.toHaveBeenCalled();
	});

	it('exports the rows it draws', () => {
		render(
			<Block kind='chart' title='Revenue' source={READY_ROWS}>
				<p>the chart</p>
			</Block>,
		);

		fireEvent.click(screen.getByRole('button', { name: 'Export data' }));
		fireEvent.click(screen.getByRole('button', { name: 'CSV' }));

		expect(host.exportTable).toHaveBeenCalledWith('csv', 'Revenue', ['amount'], ROWS, undefined);
	});
});

describe('BlockState', () => {
	it('shows access denial as an unavailable placeholder instead of a broken block', () => {
		render(
			<BlockState
				data={{
					status: 'error',
					rows: null,
					columns: null,
					error: STORY_QUERY_ACCESS_DENIED_MESSAGE,
					refetch: vi.fn(),
				}}
			>
				{() => null}
			</BlockState>,
		);

		expect(screen.getByText('Data unavailable with your current access.')).toBeDefined();
		expect(document.querySelector('.nao-block__state--error')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
	});
});
