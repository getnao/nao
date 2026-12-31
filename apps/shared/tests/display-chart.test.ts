import { describe, expect, it } from 'vitest';

import { isBuiltinChartType, resolveShowDataLabels } from '../src/chart-types';
import { displayChart } from '../src/tools';

const chartInput = {
	query_id: 'query-1',
	chart_type: 'bubble',
	x_axis_key: 'revenue',
	x_axis_type: 'number' as const,
	series: [{ data_key: 'orders' }],
	title: 'Revenue and orders',
};

describe('display chart custom types', () => {
	it('accepts a valid custom chart type', () => {
		expect(displayChart.InputSchema.safeParse(chartInput).success).toBe(true);
	});

	it('rejects unsafe custom chart names', () => {
		expect(displayChart.InputSchema.safeParse({ ...chartInput, chart_type: '../bubble' }).success).toBe(false);
		expect(displayChart.InputSchema.safeParse({ ...chartInput, chart_type: 'Bubble Chart' }).success).toBe(false);
	});

	it('distinguishes built-in and custom chart types', () => {
		expect(isBuiltinChartType('line')).toBe(true);
		expect(isBuiltinChartType('horizontal_bar')).toBe(true);
		expect(isBuiltinChartType('horizontal_bar_100')).toBe(true);
		expect(isBuiltinChartType('bubble')).toBe(false);
	});

	it('defaults data labels on only for horizontal bars', () => {
		expect(resolveShowDataLabels('horizontal_bar', undefined)).toBe(true);
		expect(resolveShowDataLabels('horizontal_bar_100', undefined)).toBe(false);
		expect(resolveShowDataLabels('bar', undefined)).toBe(false);
		expect(resolveShowDataLabels('horizontal_bar', false)).toBe(false);
		expect(resolveShowDataLabels('horizontal_bar_100', true)).toBe(true);
		expect(resolveShowDataLabels('bar', true)).toBe(true);
	});

	it.each([
		['', false],
		['>table</table', false],
		['bar', true],
		['table', true],
		['bubble', true],
	])('validates display type %j as %s', (type, expected) => {
		expect(displayChart.isValidDisplayType(type)).toBe(expected);
	});
});

describe('display chart height', () => {
	it('preserves an explicitly requested chart height', () => {
		expect(displayChart.InputSchema.parse({ ...chartInput, height: 500 })).toMatchObject({ height: 500 });
	});

	it.each([199, 200.5, 2001])('rejects an invalid chart height of %s', (height) => {
		expect(displayChart.InputSchema.safeParse({ ...chartInput, height }).success).toBe(false);
	});

	it.each([
		[120, 200],
		[300.5, 301],
		[999999, 2000],
		[Number.NaN, 200],
		[Number.POSITIVE_INFINITY, 200],
	])('clamps chart height %s to %s', (input, expected) => {
		expect(displayChart.clampChartHeight(input)).toBe(expected);
	});
});

describe('display chart table configuration', () => {
	it('preserves the totals preference but ignores legacy agent-provided summable keys', () => {
		const input = displayChart.InputSchema.parse({
			query_id: 'query-1',
			chart_type: 'table',
			columns: [{ key: 'revenue', label: 'Net revenue' }, { key: 'region' }],
			original_columns: [{ key: 'region' }, { key: 'revenue', label: 'Revenue' }],
			summable_columns: ['revenue'],
			show_totals: true,
			totals_scope: 'matching',
		});

		expect(input.columns).toEqual([{ key: 'revenue', label: 'Net revenue' }, { key: 'region' }]);
		expect(input.original_columns).toEqual([{ key: 'region' }, { key: 'revenue', label: 'Revenue' }]);
		expect(input).not.toHaveProperty('summable_columns');
		expect(input.show_totals).toBe(true);
		expect(input.totals_scope).toBe('matching');
	});

	it('preserves order and labels when columns differ only by case', () => {
		const columns = [{ key: 'revenue', label: 'Net revenue' }, { key: 'Revenue' }];
		const originalColumns = [{ key: 'Revenue' }, { key: 'revenue', label: 'Revenue' }];
		const input = displayChart.InputSchema.parse({
			query_id: 'query-1',
			chart_type: 'table',
			columns,
			original_columns: originalColumns,
		});

		expect(input.columns).toEqual(columns);
		expect(input.original_columns).toEqual(originalColumns);
	});

	it.each(['columns', 'original_columns'])('rejects exact duplicate keys in %s', (field) => {
		const result = displayChart.InputSchema.safeParse({
			query_id: 'query-1',
			chart_type: 'table',
			[field]: [{ key: 'Revenue' }, { key: 'Revenue', label: 'Net revenue' }],
		});

		expect(result.success).toBe(false);
	});
});
