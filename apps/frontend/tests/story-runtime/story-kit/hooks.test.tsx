// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useQueryData } from '@/story-runtime/story-kit/hooks';

const host = vi.hoisted(() => ({
	getStoryTheme: vi.fn(),
	isEditingEnabled: vi.fn(),
	readInitialQueryData: vi.fn<() => { columns: string[]; data: unknown[] } | null>(() => null),
	requestQueryData: vi.fn(),
	requestSql: vi.fn(),
	subscribeToEditing: vi.fn(),
	subscribeToTheme: vi.fn(),
}));

vi.mock('@/story-runtime/story-host', () => host);

let refetchRegion: () => void = () => {};

function RegionRows({ queryId, region }: { queryId: string; region: string }) {
	const rows = useQueryData(queryId, { filters: { region } });
	refetchRegion = rows.refetch;
	return <span data-testid='rows'>{rows.status === 'success' ? rows.data.length : rows.status}</span>;
}

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe('useQueryData', () => {
	it('refreshes the request on screen once: going back to any earlier one reads the cache again', async () => {
		host.requestQueryData.mockResolvedValue({ columns: ['n'], data: [{ n: 1 }] });
		const { rerender } = render(<RegionRows queryId='query_refresh' region='EU' />);
		await waitFor(() => expect(screen.getByTestId('rows').textContent).toBe('1'));

		rerender(<RegionRows queryId='query_refresh' region='US' />);
		await waitFor(() => expect(host.requestQueryData).toHaveBeenCalledTimes(2));
		act(() => refetchRegion());
		await waitFor(() => expect(host.requestQueryData).toHaveBeenCalledTimes(3));

		rerender(<RegionRows queryId='query_refresh' region='EU' />);
		await waitFor(() => expect(screen.getByTestId('rows').textContent).toBe('1'));
		rerender(<RegionRows queryId='query_refresh' region='US' />);
		await waitFor(() => expect(screen.getByTestId('rows').textContent).toBe('1'));
		expect(host.requestQueryData).toHaveBeenCalledTimes(3);
		expect(host.requestQueryData.mock.calls.map(([, options]) => options.fresh)).toEqual([false, false, true]);
	});

	it('renders embedded initial query rows synchronously without calling the host until refetched', async () => {
		host.readInitialQueryData.mockReturnValue({ columns: ['n'], data: [{ n: 1 }, { n: 2 }] });
		render(<RegionRows queryId='query_preloaded' region='EU' />);

		expect(screen.getByTestId('rows').textContent).toBe('2');
		expect(host.requestQueryData).not.toHaveBeenCalled();

		host.requestQueryData.mockResolvedValue({ columns: ['n'], data: [{ n: 1 }, { n: 2 }, { n: 3 }] });
		act(() => refetchRegion());
		await waitFor(() => expect(screen.getByTestId('rows').textContent).toBe('3'));
		expect(host.requestQueryData).toHaveBeenCalledTimes(1);
		expect(host.requestQueryData.mock.calls[0][1].fresh).toBe(true);
	});
});
