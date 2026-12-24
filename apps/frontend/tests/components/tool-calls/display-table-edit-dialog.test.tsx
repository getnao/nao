// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubResizeObserver } from '../../helpers/browser-stubs';
import { TableFormatEditDialog } from '@/components/tool-calls/display-table-edit-dialog';

describe('TableFormatEditDialog', () => {
	afterEach(cleanup);

	it('shows formatting tabs for callers without column-editing props', async () => {
		stubResizeObserver();
		const onSave = vi.fn().mockResolvedValue(undefined);

		render(
			<TableFormatEditDialog
				open
				onOpenChange={vi.fn()}
				columns={['customer id', 'revenue']}
				columnLabels={{ 'customer id': 'Customer ID' }}
				data={[{ 'customer id': 1, revenue: 10 }]}
				formats={{}}
				onSave={onSave}
			/>,
		);

		expect(screen.queryByRole('button', { name: 'Reorder customer id' })).toBeNull();
		expect(screen.queryByLabelText('Display label for customer id')).toBeNull();
		const customerTab = screen.getByRole('tab', { name: 'Customer ID' });
		const customerPanel = screen.getByRole('tabpanel');
		expect(customerTab.getAttribute('aria-selected')).toBe('true');
		expect(customerTab.getAttribute('aria-controls')).toBe(customerPanel.id);
		expect(`${customerTab.id}${customerPanel.id}`).not.toMatch(/\s/);
		fireEvent.click(screen.getByRole('tab', { name: 'Revenue' }));
		expect(screen.getByRole('tab', { name: 'Revenue' }).getAttribute('aria-selected')).toBe('true');
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() => expect(onSave).toHaveBeenCalledWith({}));
	});

	it('restores each column formatting state when switching tabs', () => {
		stubResizeObserver();

		render(
			<TableFormatEditDialog
				open
				onOpenChange={vi.fn()}
				columns={['customer_id', 'revenue']}
				columnLabels={{ customer_id: 'Customer ID' }}
				data={[{ customer_id: 1, revenue: 10 }]}
				formats={{ revenue: { type: 'threshold', operator: '>=', value: 5, color: 'rgb(1, 2, 3)' } }}
				onSave={vi.fn().mockResolvedValue(undefined)}
			/>,
		);

		expect(screen.getAllByRole('combobox')[0].textContent).toContain('None');
		fireEvent.click(screen.getByRole('tab', { name: 'Revenue' }));
		expect(screen.getAllByRole('combobox')[0].textContent).toContain('Threshold');
		fireEvent.click(screen.getByRole('tab', { name: 'Customer ID' }));
		expect(screen.getAllByRole('combobox')[0].textContent).toContain('None');
		fireEvent.click(screen.getByRole('tab', { name: 'Revenue' }));
		expect(screen.getAllByRole('combobox')[0].textContent).toContain('Threshold');
	});

	it('shows the resolved gradient beside a color-scale picker', () => {
		stubResizeObserver();

		render(
			<TableFormatEditDialog
				open
				onOpenChange={vi.fn()}
				columns={['revenue']}
				columnLabels={{ revenue: 'Revenue' }}
				data={[{ revenue: 10 }]}
				formats={{ revenue: { type: 'color-scale', color: '#ff0000' } }}
				onSave={vi.fn().mockResolvedValue(undefined)}
			/>,
		);

		const gradient = screen.getByRole('img', { name: 'Color scale preview for Revenue' });

		expect(gradient.style.backgroundImage).toContain('linear-gradient');
		expect(gradient.style.backgroundImage).toContain('rgba(255, 0, 0, 0.55)');
	});
});
