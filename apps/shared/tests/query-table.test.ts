import { describe, expect, it } from 'vitest';

import {
	applyTableLayout,
	formatQueryTableTag,
	parseQueryTableLine,
	parseQueryTableTag,
	type QueryTable,
	queryTableToMarkdown,
	replaceQueryTableLines,
	replaceQueryTableTag,
} from '../src/query-table';

const ROWS = [
	{ region: 'EMEA', revenue: 10, orders: 3 },
	{ region: 'APAC', revenue: 30, orders: 1 },
	{ region: 'AMER', revenue: 20, orders: 2 },
];
const COLUMNS = ['region', 'revenue', 'orders'];

describe('parseQueryTableTag', () => {
	it('reads the tag the agent writes', () => {
		const table = parseQueryTableTag(
			'<query-table query_id="query_a" title="Revenue" columns="region:Region, revenue_eur:Revenue (€)" sort="revenue_eur:desc" limit="10" />',
		);

		expect(table).toEqual({
			query_id: 'query_a',
			title: 'Revenue',
			columns: [
				{ key: 'region', label: 'Region' },
				{ key: 'revenue_eur', label: 'Revenue (€)' },
			],
			sort: { column: 'revenue_eur', direction: 'desc' },
			limit: 10,
		});
	});

	it.each([
		['a missing query id', '<query-table title="Revenue" />'],
		['an empty query id', '<query-table query_id=" " />'],
	])('rejects a tag with %s', (_, tag) => {
		expect(parseQueryTableTag(tag)).toBeNull();
	});

	it.each([
		['revenue', { column: 'revenue', direction: 'asc' }],
		['revenue desc', { column: 'revenue', direction: 'desc' }],
		['revenue:DESC', { column: 'revenue', direction: 'desc' }],
	])('reads sort="%s"', (sort, expected) => {
		expect(parseQueryTableTag(`<query-table query_id="q" sort="${sort}" />`)?.sort).toEqual(expected);
	});

	it('ignores a limit that is not a positive integer', () => {
		expect(parseQueryTableTag('<query-table query_id="q" limit="0" />')).toEqual({ query_id: 'q' });
	});
});

describe('formatQueryTableTag', () => {
	it('writes a tag that reads back as the same table, labels with separators and formatting included', () => {
		const table: QueryTable = {
			query_id: 'query_a',
			title: 'Revenue "net"',
			columns: [{ key: 'region', label: 'Region, country: code' }, { key: 'revenue' }],
			sort: { column: 'revenue', direction: 'asc' },
			limit: 5,
			conditional_formats: { revenue: { type: 'color-scale', color: '#3b82f6' } },
		};

		expect(parseQueryTableTag(formatQueryTableTag(table))).toEqual(table);
	});
});

describe('parseQueryTableLine', () => {
	it.each([
		['the tag alone', '  <query-table query_id="q" />  ', '<query-table query_id="q" />'],
		[
			'the tag with a closing tag',
			'<query-table query_id="q"></query-table>',
			'<query-table query_id="q"></query-table>',
		],
	])('reads %s', (_, line, tag) => {
		expect(parseQueryTableLine(line)?.tag).toBe(tag);
	});

	it('ignores a tag inside a sentence', () => {
		expect(parseQueryTableLine('See <query-table query_id="q" /> below')).toBeNull();
	});
});

describe('applyTableLayout', () => {
	it('shows the listed columns in order with their headers, sorted and limited', () => {
		const shown = applyTableLayout(COLUMNS, ROWS, {
			columns: [{ key: 'revenue', label: 'Revenue (€)' }, { key: 'region' }, { key: 'dropped_column' }],
			sort: { column: 'revenue', direction: 'desc' },
			limit: 2,
		});

		expect(shown).toEqual({
			columns: ['revenue', 'region'],
			columnLabels: { revenue: 'Revenue (€)' },
			rows: [ROWS[1], ROWS[2]],
		});
	});

	it('shows every column in query order without a layout', () => {
		expect(applyTableLayout(COLUMNS, ROWS, {})).toEqual({ columns: COLUMNS, columnLabels: {}, rows: ROWS });
	});
});

describe('replaceQueryTableTag', () => {
	it('swaps the first copy of the tag', () => {
		const tag = '<query-table query_id="q" />';

		expect(replaceQueryTableTag(`a\n${tag}\nb\n${tag}`, tag, '<new />')).toBe(`a\n<new />\nb\n${tag}`);
		expect(replaceQueryTableTag('no table', tag, '<new />')).toBeNull();
	});
});

describe('queryTableToMarkdown', () => {
	it('writes the shown rows under the table headers, keeping cells with pipes and blanks readable', () => {
		const table: QueryTable = {
			query_id: 'q',
			title: 'Top regions',
			columns: [{ key: 'region', label: 'Region' }, { key: 'revenue' }],
			sort: { column: 'revenue', direction: 'desc' },
			limit: 2,
		};
		const rows = [...ROWS, { region: 'A\\|B', revenue: 50, orders: null }];

		expect(queryTableToMarkdown(table, COLUMNS, rows)).toBe(
			[
				'**Top regions**',
				'',
				'| Region | revenue |',
				'| --- | --- |',
				'| A\\\\\\|B | 50 |',
				'| APAC | 30 |',
			].join('\n'),
		);
		expect(
			queryTableToMarkdown({ query_id: 'q', columns: [{ key: 'orders' }] }, COLUMNS, rows)
				.split('\n')
				.at(-1),
		).toBe('|  |');
	});
});

describe('replaceQueryTableLines', () => {
	it('replaces only the tags written alone on a line, outside code fences', () => {
		const text = [
			'Intro',
			'<query-table query_id="q" />',
			'See <query-table query_id="r" /> inline',
			'```',
			'<query-table query_id="example" />',
			'```',
		].join('\n');

		expect(replaceQueryTableLines(text, (table) => `[${table.query_id}]`)).toBe(
			[
				'Intro',
				'[q]',
				'See <query-table query_id="r" /> inline',
				'```',
				'<query-table query_id="example" />',
				'```',
			].join('\n'),
		);
	});
});
