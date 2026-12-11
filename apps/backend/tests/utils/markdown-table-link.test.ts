import { parseQueryTableTag } from '@nao/shared/query-table';
import { describe, expect, it } from 'vitest';

import type { QueryResult } from '../../src/types/tools';
import { linkMarkdownTable } from '../../src/utils/markdown-table-link';

const REVENUE: QueryResult = {
	columns: ['region', 'revenue_eur', 'share', 'month'],
	data: [
		{ region: 'EMEA', revenue_eur: 1203442.5, share: 0.5412, month: '2026-03-01' },
		{ region: 'APAC', revenue_eur: '611204.10', share: 0.2749, month: '2026-01-01' },
		{ region: 'AMER', revenue_eur: 408913, share: 0.1839, month: '2026-02-01' },
	],
};
const ORDERS: QueryResult = {
	columns: ['status', 'orders'],
	data: [
		{ status: 'shipped', orders: 120 },
		{ status: 'pending', orders: null },
	],
};
const RESULTS = new Map([
	['query_revenue', REVENUE],
	['query_orders', ORDERS],
]);

const table = (...lines: string[]) => lines.join('\n');
const linked = (markdown: string, results = RESULTS) => {
	const tag = linkMarkdownTable(markdown, results);
	return tag && parseQueryTableTag(tag);
};

describe('linkMarkdownTable', () => {
	it('links a table that copies a result as is, without a layout', () => {
		const markdown = table(
			'| region | revenue_eur | share | month |',
			'|---|---:|---:|---|',
			'| EMEA | 1203442.5 | 0.5412 | 2026-03-01 |',
			'| APAC | 611204.1 | 0.2749 | 2026-01-01 |',
			'| AMER | 408913 | 0.1839 | 2026-02-01 |',
		);

		expect(linked(markdown)).toEqual({ query_id: 'query_revenue' });
	});

	it('keeps the headers, column choice and order of the table, matching rounded and formatted cells', () => {
		const markdown = table(
			'| Revenue (€) | Region | Share |',
			'| --- | --- | --- |',
			'| **€1.2M** | **EMEA** | 54.1% |',
			'| 611,204 | APAC | 27.5 % |',
			'| 408 913 | AMER | 18% |',
		);

		expect(linked(markdown)).toEqual({
			query_id: 'query_revenue',
			columns: [{ key: 'revenue_eur', label: 'Revenue (€)' }, { key: 'region' }, { key: 'share' }],
		});
	});

	it('links the top rows of a result sorted another way as a sort and a limit', () => {
		const markdown = table('| Month | Region |', '|---|---|', '| Mar 2026 | EMEA |', '| Feb 2026 | AMER |');

		expect(linked(markdown)).toEqual({
			query_id: 'query_revenue',
			columns: [{ key: 'month' }, { key: 'region' }],
			sort: { column: 'month', direction: 'desc' },
			limit: 2,
		});
	});

	it('links a table that lists every row in an order of its own, with humanized values', () => {
		const statuses: QueryResult = {
			columns: ['order__status', 'orders'],
			data: [
				{ order__status: 'returned', orders: 4 },
				{ order__status: 'shipped', orders: 13 },
				{ order__status: 'return_pending', orders: 2 },
				{ order__status: 'placed', orders: 13 },
			],
		};
		const markdown = table(
			'| Order status | Orders |',
			'|---|---:|',
			'| Placed | 13 |',
			'| Shipped | 13 |',
			'| Return pending | 2 |',
			'| Returned | 4 |',
		);

		expect(linked(markdown, new Map([['query_statuses', statuses]]))).toEqual({ query_id: 'query_statuses' });
	});

	it('matches empty cells to nulls and cited numbers to their values', () => {
		const markdown = table(
			'| Status | Orders |',
			'|---|---|',
			'| shipped | <citation-number id="query_orders" column="orders">120</citation-number> |',
			'| pending | — |',
		);

		expect(linked(markdown)).toEqual({ query_id: 'query_orders' });
	});

	it.each([
		[
			'a totals row the result lacks',
			table('| Status | Orders |', '|---|---|', '| shipped | 120 |', '| **Total** | **120** |'),
		],
		['a number too far from the value', table('| Status | Orders |', '|---|---|', '| shipped | 125 |')],
		['a whole number one away from the value', table('| Status | Orders |', '|---|---|', '| shipped | 119 |')],
		['a column the result lacks', table('| Status | Orders | Owner |', '|---|---|---|', '| shipped | 120 | Ana |')],
		['a single cell', table('| Orders |', '|---|', '| 120 |')],
		['no separator row', table('| Status | Orders |', '| shipped | 120 |')],
	])('leaves a table with %s as markdown', (_, markdown) => {
		expect(linkMarkdownTable(markdown, RESULTS)).toBeNull();
	});

	it('skips results the user may not see', () => {
		const markdown = table('| Status | Orders |', '|---|---|', '| shipped | 120 |', '| pending | |');

		expect(linked(markdown, new Map([['query_orders', { ...ORDERS, accessDenied: true as const }]]))).toBeNull();
	});
});
