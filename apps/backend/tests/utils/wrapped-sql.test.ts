import { describe, expect, it } from 'vitest';

import { extractColumns, extractTables } from '../../src/utils/wrapped-sql';

describe('extractTables', () => {
	it.each([
		['select * from analytics.fct_orders o join dim_customers c on o.id = c.id', ['fct_orders', 'dim_customers']],
		['select * from `proj.ds.stg_payments`', ['stg_payments']],
		['with recent as (select * from orders), top as (select 1) select * from recent join top on true', ['orders']],
		["select extract(year from created_at), 'from fake_table' from events -- from commented", ['events']],
		['select * from (select * from "public"."users") u', ['users']],
		['with monthly (month, total) as (select 1, 2 from sales) select * from monthly', ['sales']],
		['select extract(year from coalesce(paid_at, created_at)) from payments', ['payments']],
		['select * from generate_series(1, 3) g join lateral (select 1 from items) i on true', ['items']],
	])('reads the tables of %s', (sql, tables) => {
		expect(extractTables(sql)).toEqual(tables);
	});
});

describe('extractColumns', () => {
	it('keeps snake_case columns, without tables, aliases, CTEs or functions', () => {
		const sql =
			'with by_day as (select order_date, sum(amount_usd) as total_usd from fct_orders group by order_date) select date_trunc(order_date) from by_day';
		expect(extractColumns(sql)).toEqual(['order_date', 'amount_usd']);
	});
});
