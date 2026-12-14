// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deferred } from '../helpers/deferred';
import { createTestQueryClient } from '../helpers/query-client';
import DbtChartsBoard, { LiveBoard } from '@/components/dbt-charts-board';
import { setActiveProjectId } from '@/lib/active-project';

const mocks = vi.hoisted(() => ({ render: vi.fn() }));

vi.mock('@/main', () => ({ trpcClient: { dbtCharts: { render: { mutate: mocks.render } } } }));

const BOARD = 'title: Orders\n';
const PAGE = '<html><head><title>Orders</title></head><body>board</body></html>';

function renderBoard(isIncomplete = false) {
	return render(
		<QueryClientProvider client={createTestQueryClient()}>
			<DbtChartsBoard code={BOARD} isIncomplete={isIncomplete} language='dbt-charts' />
		</QueryClientProvider>,
	);
}

describe('DbtChartsBoard', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.render.mockResolvedValue({ output: PAGE, errors: [], warnings: [] });
	});

	afterEach(() => {
		cleanup();
		setActiveProjectId(null);
	});

	it('shows the rendered page in a frame that can run scripts but reach nothing', async () => {
		renderBoard();

		const frame = await screen.findByTitle<HTMLIFrameElement>('dbt Charts board');

		expect(mocks.render).toHaveBeenCalledWith({ board: BOARD, variables: {} });
		expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
		expect(frame.srcdoc).toContain("default-src 'none'");
		expect(frame.srcdoc).toContain('<title>Orders</title>');
	});

	it('renders a board file from its path, and says why without showing a source it never had', async () => {
		mocks.render.mockResolvedValue({
			output: null,
			errors: ['There is no dbt Charts board at a.yml.'],
			warnings: [],
		});

		const { container } = render(
			<QueryClientProvider client={createTestQueryClient()}>
				<LiveBoard source={{ path: 'a.yml' }} />
			</QueryClientProvider>,
		);

		expect(await screen.findByText('There is no dbt Charts board at a.yml.')).toBeTruthy();
		expect(mocks.render).toHaveBeenCalledWith({ path: 'a.yml', variables: {} });
		expect(container.querySelector('pre')).toBeNull();
	});

	it.each([
		{ source: { path: 'a.yml' }, kind: 'a board file again, as its repository may have changed it', renders: 2 },
		{ source: { board: BOARD }, kind: 'a written board from what it already rendered', renders: 1 },
	])('reopens $kind', async ({ source, renders }) => {
		const queryClient = createTestQueryClient();
		queryClient.setDefaultOptions({ queries: { retry: false, staleTime: 60_000 } });
		const open = () => {
			return render(
				<QueryClientProvider client={queryClient}>
					<LiveBoard source={source} />
				</QueryClientProvider>,
			);
		};
		const first = open();
		await screen.findByTitle('dbt Charts board');
		first.unmount();

		open();
		await screen.findByTitle('dbt Charts board');

		await waitFor(() => expect(mocks.render).toHaveBeenCalledTimes(renders));
	});

	it('waits for the end of a board that is still being written', () => {
		renderBoard(true);

		expect(mocks.render).not.toHaveBeenCalled();
	});

	it('renders the board again with the controls its reader changed', async () => {
		renderBoard();
		const frame = await screen.findByTitle<HTMLIFrameElement>('dbt Charts board');

		act(() => {
			window.dispatchEvent(
				new MessageEvent('message', {
					source: frame.contentWindow,
					data: { type: 'dbt-variable-change', variables: { region: 'west' } },
				}),
			);
		});

		await waitFor(() =>
			expect(mocks.render).toHaveBeenLastCalledWith({ board: BOARD, variables: { region: 'west' } }),
		);
	});

	it('drops the page of another project while its own is being rendered', async () => {
		renderBoard();
		await screen.findByTitle('dbt Charts board');
		mocks.render.mockReturnValue(deferred().promise);

		act(() => setActiveProjectId('another-project'));

		await waitFor(() => expect(mocks.render).toHaveBeenCalledTimes(2));
		expect(screen.queryByTitle('dbt Charts board')).toBeNull();
	});

	it('ignores a message that does not come from its own frame', async () => {
		renderBoard();
		await screen.findByTitle('dbt Charts board');

		act(() => {
			window.dispatchEvent(
				new MessageEvent('message', {
					source: window,
					data: { type: 'dbt-variable-change', variables: { region: 'west' } },
				}),
			);
		});

		expect(mocks.render).toHaveBeenCalledTimes(1);
	});

	it('says why a board cannot be drawn, next to what was written', async () => {
		mocks.render.mockResolvedValue({ output: null, errors: ['ERR-YAML-SYNTAX: Invalid YAML'], warnings: [] });

		renderBoard();

		expect(await screen.findByText('ERR-YAML-SYNTAX: Invalid YAML')).toBeTruthy();
		expect(screen.getByText('title: Orders')).toBeTruthy();
	});
});
