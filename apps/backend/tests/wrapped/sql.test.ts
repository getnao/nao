import { describe, expect, it } from 'vitest';

import { extractColumns, extractTables } from '../../src/wrapped/sql';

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
		['with recent(id) as (select id from orders) select * from recent', ['orders']],
		["select * from read_csv('orders.csv') join query_ab12cd34 on true", []],
		['select extract(year from coalesce(created_at, now())) from orders', ['orders']],
	])('reads the tables of %s', (sql, tables) => {
		expect(extractTables(sql)).toEqual(tables);
	});
});

describe('extractColumns', () => {
	it.each([
		[
			'with by_day as (select order_date, sum(amount_usd) as total_usd from fct_orders group by order_date) select date_trunc(order_date) from by_day',
			['order_date', 'amount_usd'],
		],
		['select o.order_date from my_project.prod_silver.orders o join query_ab12cd34 on true', ['order_date']],
	])('keeps columns without schemas, tables, aliases, CTEs or functions: %s', (sql, columns) => {
		expect(extractColumns(sql)).toEqual(columns);
	});
});
