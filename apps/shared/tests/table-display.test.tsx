import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { TableDisplay } from '../src/table-display';

describe('TableDisplay', () => {
	it('renders paginated rows with numeric right-alignment and column minimum widths', () => {
		const data = Array.from({ length: 150 }, (_, index) => ({
			region: `Region ${index}`,
			revenue: index * 100,
		}));

		const markup = renderToStaticMarkup(
			<TableDisplay
				data={data}
				maxRowsBeforePagination={10}
				renderPagination={({ totalRows, pageCount }) => (
					<div data-testid='pagination'>
						{totalRows}:{pageCount}
					</div>
				)}
			/>,
		);

		expect(markup).toContain('Region 0');
		expect(markup).not.toContain('Region 25');
		expect(markup).toContain('text-right');
		expect(markup).toContain('150:15');
	});

	it('sizes columns from rows beyond the current page so widths stay stable across pages', () => {
		const data = Array.from({ length: 30 }, (_, index) => ({ region: index === 15 ? 'Longest region name' : 'R' }));

		const markup = renderToStaticMarkup(
			<TableDisplay data={data} maxRowsBeforePagination={10} renderPagination={() => null} />,
		);

		expect(markup).not.toContain('Longest region name');
		expect(markup).toContain('min-width:calc(19ch + 1.5rem)');
	});

	it('supports custom column headers without changing cell rendering', () => {
		const markup = renderToStaticMarkup(
			<TableDisplay
				data={[{ customer_id: 1 }]}
				columnLabels={{ customer_id: 'Customer ID' }}
				renderColumnHeader={({ column, label }) => <input aria-label={`Edit ${column}`} defaultValue={label} />}
				renderPagination={() => null}
			/>,
		);

		expect(markup).toContain('aria-label="Edit customer_id"');
		expect(markup).toContain('value="Customer ID"');
		expect(markup).toContain('>1</td>');
	});

	it('shows grouped totals by scope and labels only the approximate columns', () => {
		const markup = renderToStaticMarkup(
			<TableDisplay
				data={[
					{ region: 'North', orders: 50, revenue: 10.5 },
					{ region: 'South', orders: 40, revenue: 1.5 },
				]}
				rowTotals={{
					scope: 'matching',
					values: new Map([
						['orders', '120'],
						['revenue', '12.5'],
					]),
					approximateColumns: new Set(['revenue']),
				}}
				renderPagination={() => null}
			/>,
		);

		expect(markup).toContain('>2 rows · Totals: all results</span>');
		expect(markup).toContain('>120</td>');
		expect(markup).toContain(`title="Approximate total"`);
		expect(markup).toContain(`≈ </span>${(12.5).toLocaleString()}</span></td>`);
	});

	it('renders exact totals without rounding wide integers or decimal places', () => {
		const markup = renderToStaticMarkup(
			<TableDisplay
				data={[{ count: null, money: null, tiny: null }]}
				rowTotals={{
					values: new Map([
						['count', '9007199254740993'],
						['money', '123456789012345.68'],
						['tiny', '-0.00000000000000000000001'],
					]),
				}}
				renderPagination={() => null}
			/>,
		);

		const decimalSeparator = new Intl.NumberFormat()
			.formatToParts(0.1)
			.find(({ type }) => type === 'decimal')?.value;
		expect(markup).toContain(`>${9007199254740993n.toLocaleString()}</td>`);
		expect(markup).toContain(
			`>${123456789012345n.toLocaleString()}${decimalSeparator}${(68).toLocaleString()}</td>`,
		);
		expect(markup).toContain(
			`>${(-0).toLocaleString()}${decimalSeparator}${(0).toLocaleString().repeat(22)}${(1).toLocaleString()}</td>`,
		);
	});
});
