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
});
