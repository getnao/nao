// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubResizeObserver } from '../../helpers/browser-stubs';
import { TableFormatEditDialog } from '@/components/tool-calls/display-table-edit-dialog';

describe('TableFormatEditDialog', () => {
	afterEach(cleanup);

	it('saves edited display labels without changing column keys', async () => {
		stubResizeObserver();
		const onSave = vi.fn().mockResolvedValue(undefined);

		render(
			<TableFormatEditDialog
				open
				onOpenChange={vi.fn()}
				columns={['customer_id', 'revenue']}
				editableColumns={[{ key: 'customer_id' }, { key: 'revenue', label: 'Revenue' }]}
				data={[{ customer_id: 1, revenue: 10 }]}
				formats={{}}
				onSave={onSave}
			/>,
		);

		expect(screen.getAllByText('Customer Id').length).toBeGreaterThan(0);
		expect(screen.getByText('customer_id')).toBeTruthy();
		expect(screen.queryByLabelText('Display label for customer_id')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Edit customer_id' }));
		fireEvent.change(screen.getByLabelText('Display label for customer_id'), {
			target: { value: 'Customer ID' },
		});
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(onSave).toHaveBeenCalledWith({}, [
				{ key: 'customer_id', label: 'Customer ID' },
				{ key: 'revenue', label: 'Revenue' },
			]),
		);
	});

	it('persists keyboard drag order when the saved columns are reloaded', async () => {
		stubResizeObserver();
		vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
			const left = this.textContent?.includes('revenue') ? 160 : 0;
			return {
				x: left,
				y: 0,
				top: 0,
				left,
				right: left + 160,
				bottom: 40,
				width: 160,
				height: 40,
				toJSON: () => ({}),
			};
		});
		let savedColumns: { key: string; label?: string }[] | undefined;
		const onSave = vi.fn().mockImplementation(async (_formats, columns) => {
			savedColumns = columns;
		});
		const props = {
			open: true,
			onOpenChange: vi.fn(),
			columns: ['customer_id', 'revenue'],
			data: [{ customer_id: 1, revenue: 10 }],
			formats: {},
			onSave,
		};
		const view = render(
			<TableFormatEditDialog
				{...props}
				editableColumns={[{ key: 'customer_id' }, { key: 'revenue', label: 'Revenue' }]}
			/>,
		);

		const revenueHandle = screen.getByRole('button', { name: 'Reorder revenue' });
		revenueHandle.focus();
		fireEvent.keyDown(revenueHandle, { key: ' ', code: 'Space' });
		await waitFor(() => expect(revenueHandle.getAttribute('aria-pressed')).toBe('true'));
		fireEvent.keyDown(document, { key: 'ArrowLeft', code: 'ArrowLeft' });
		fireEvent.keyDown(document, { key: ' ', code: 'Space' });
		await waitFor(() =>
			expect(
				screen.getAllByRole('button', { name: /^Edit / }).map((button) => button.getAttribute('aria-label')),
			).toEqual(['Edit revenue', 'Edit customer_id']),
		);
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() => expect(savedColumns?.map(({ key }) => key)).toEqual(['revenue', 'customer_id']));

		view.unmount();
		render(<TableFormatEditDialog {...props} editableColumns={savedColumns} />);
		expect(
			screen.getAllByRole('button', { name: /^Edit / }).map((button) => button.getAttribute('aria-label')),
		).toEqual(['Edit revenue', 'Edit customer_id']);
	});

	it('previews conditional formatting on sample rows', () => {
		stubResizeObserver();

		render(
			<TableFormatEditDialog
				open
				onOpenChange={vi.fn()}
				columns={['revenue']}
				editableColumns={[{ key: 'revenue' }]}
				data={[{ revenue: 10 }]}
				formats={{ revenue: { type: 'threshold', operator: '>=', value: 5, color: 'rgb(1, 2, 3)' } }}
				onSave={vi.fn().mockResolvedValue(undefined)}
			/>,
		);

		expect(screen.getByText('10').style.backgroundColor).toBe('rgb(1, 2, 3)');
	});

	it('uses the app tab bar when opened only for formatting', async () => {
		stubResizeObserver();
		const onSave = vi.fn().mockResolvedValue(undefined);

		render(
			<TableFormatEditDialog
				open
				onOpenChange={vi.fn()}
				columns={['customer_id', 'revenue']}
				editableColumns={[{ key: 'customer_id', label: 'Customer ID' }, { key: 'revenue' }]}
				data={[{ customer_id: 1, revenue: 10 }]}
				formats={{}}
				onSave={onSave}
				editColumns={false}
			/>,
		);

		expect(screen.queryByRole('button', { name: 'Reorder customer_id' })).toBeNull();
		expect(screen.queryByLabelText('Display label for customer_id')).toBeNull();
		expect(screen.getByRole('tab', { name: 'Customer ID' }).getAttribute('aria-selected')).toBe('true');
		fireEvent.click(screen.getByRole('tab', { name: 'Revenue' }));
		expect(screen.getByRole('tab', { name: 'Revenue' }).getAttribute('aria-selected')).toBe('true');
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() => expect(onSave).toHaveBeenCalledWith({}, undefined));
	});

	it('restores each column formatting state when switching tabs', () => {
		stubResizeObserver();

		render(
			<TableFormatEditDialog
				open
				onOpenChange={vi.fn()}
				columns={['customer_id', 'revenue']}
				editableColumns={[{ key: 'customer_id', label: 'Customer ID' }, { key: 'revenue' }]}
				data={[{ customer_id: 1, revenue: 10 }]}
				formats={{ revenue: { type: 'threshold', operator: '>=', value: 5, color: 'rgb(1, 2, 3)' } }}
				onSave={vi.fn().mockResolvedValue(undefined)}
				editColumns={false}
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
				editableColumns={[{ key: 'revenue', label: 'Revenue' }]}
				data={[{ revenue: 10 }]}
				formats={{ revenue: { type: 'color-scale', color: '#ff0000' } }}
				onSave={vi.fn().mockResolvedValue(undefined)}
			/>,
		);

		fireEvent.click(screen.getByRole('button', { name: 'Edit revenue' }));
		const gradient = screen.getByRole('img', { name: 'Color scale preview for Revenue' });

		expect(gradient.style.backgroundImage).toContain('linear-gradient');
		expect(gradient.style.backgroundImage).toContain('rgba(255, 0, 0, 0.55)');
	});
});
