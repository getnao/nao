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
			const top = this.textContent?.includes('revenue') ? 40 : 0;
			return {
				x: 0,
				y: top,
				top,
				left: 0,
				right: 300,
				bottom: top + 40,
				width: 300,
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
		fireEvent.keyDown(document, { key: 'ArrowUp', code: 'ArrowUp' });
		fireEvent.keyDown(document, { key: ' ', code: 'Space' });
		await waitFor(() =>
			expect(
				screen.getAllByLabelText(/^Display label for /).map((input) => input.getAttribute('aria-label')),
			).toEqual(['Display label for revenue', 'Display label for customer_id']),
		);
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() => expect(savedColumns?.map(({ key }) => key)).toEqual(['revenue', 'customer_id']));

		view.unmount();
		render(<TableFormatEditDialog {...props} editableColumns={savedColumns} />);
		expect(
			screen.getAllByLabelText(/^Display label for /).map((input) => input.getAttribute('aria-label')),
		).toEqual(['Display label for revenue', 'Display label for customer_id']);
	});
});
