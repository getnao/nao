// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { stubResizeObserver } from '../../helpers/browser-stubs';
import { DataTable } from '@/story-runtime/story-kit/data-table';

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it('copies and exports rows in display order with custom column labels', () => {
	stubResizeObserver();
	const postMessage = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
	const rows = [{ customer_id: 1, total: 25 }];
	const columns = ['total', 'customer_id'];
	const columnLabels = { customer_id: 'Customer ID' };
	render(
		<DataTable title='Customers' data={rows} columns={['total', { key: 'customer_id', label: 'Customer ID' }]} />,
	);

	fireEvent.click(screen.getByRole('button', { name: 'Copy rows' }));
	fireEvent.click(screen.getByRole('button', { name: 'Export data' }));
	fireEvent.click(screen.getByRole('button', { name: 'CSV' }));
	fireEvent.click(screen.getByRole('button', { name: 'Export data' }));
	fireEvent.click(screen.getByRole('button', { name: 'Excel (XLSX)' }));

	expect(postMessage).toHaveBeenCalledWith({ type: 'nao-story:copy-table', columns, columnLabels, rows }, '*');
	for (const format of ['csv', 'xlsx']) {
		expect(postMessage).toHaveBeenCalledWith(
			{ type: 'nao-story:export-table', format, filename: 'Customers', columns, columnLabels, rows },
			'*',
		);
	}
});
