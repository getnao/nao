import { describe, expect, it } from 'vitest';

import { buildStoryChartBlock, buildStoryTableBlock } from '../src/chart-block';
import type { ColumnConditionalFormats } from '../src/conditional-formatting';
import {
	injectTableFormatting,
	parseTableBlock,
	replaceTableTagLines,
	splitCodeIntoSegments,
} from '../src/story-segments';
import { selectTableData } from '../src/story-table-utils';
import { displayChart } from '../src/tools';

describe('buildStoryTableBlock', () => {
	it('round-trips a table with conditional formatting through the story parser', () => {
		const block = buildStoryTableBlock({
			query_id: 'query_abc',
			title: 'Revenue by region',
			conditional_formats: {
				revenue: { type: 'color-scale' },
				churn: { type: 'threshold', operator: '>=', value: 0.1, color: 'rgba(239,68,68,0.3)' },
			},
		});

		const attrString = block.replace(/^<table\s+/, '').replace(/\s*\/>$/, '');
		const parsed = parseTableBlock(attrString);

		expect(parsed).not.toBeNull();
		expect(parsed?.queryId).toBe('query_abc');
		expect(parsed?.title).toBe('Revenue by region');
		expect(parsed?.conditionalFormats).toEqual({
			revenue: { type: 'color-scale' },
			churn: { type: 'threshold', operator: '>=', value: 0.1, color: 'rgba(239,68,68,0.3)' },
		});
	});

	it('preserves a color-scale main color through build → split → parse', () => {
		const conditionalFormats = {
			revenue: { type: 'color-scale' as const, color: '#ff0000' },
			margin: { type: 'color-scale' as const, minColor: '#000000', maxColor: '#ffffff', min: 0, max: 1 },
		};
		const block = buildStoryTableBlock({
			query_id: 'query_z',
			title: 'Perf',
			conditional_formats: conditionalFormats,
		});

		const segments = splitCodeIntoSegments(block);
		const table = segments.find((segment) => segment.type === 'table');
		expect(table?.type === 'table' && table.table.conditionalFormats).toEqual(conditionalFormats);
	});

	it('round-trips the selected columns and row limit', () => {
		const block = buildStoryTableBlock({ query_id: 'query_c', columns: ['region', 'revenue'], limit: 5 });

		expect(block).toBe('<table query_id="query_c" columns="region, revenue" limit="5" />');
		const table = splitCodeIntoSegments(block).find((segment) => segment.type === 'table');
		expect(table?.type === 'table' && [table.table.columns, table.table.limit]).toEqual([['region', 'revenue'], 5]);
	});

	it('round-trips display labels without changing column keys', () => {
		const block = buildStoryTableBlock({
			query_id: 'query_labels',
			columns: ['customer_id', 'revenue'],
			column_labels: { customer_id: 'Customer ID', revenue: 'Net revenue' },
		});

		const table = splitCodeIntoSegments(block).find((segment) => segment.type === 'table');
		expect(table?.type === 'table' && table.table.columns).toEqual(['customer_id', 'revenue']);
		expect(table?.type === 'table' && table.table.columnLabels).toEqual({
			customer_id: 'Customer ID',
			revenue: 'Net revenue',
		});
	});

	it.each([
		['columns=" , " limit="0"', undefined, undefined],
		['limit="-2"', undefined, undefined],
		['limit="2.5"', undefined, undefined],
		['columns="a,b" limit="3"', ['a', 'b'], 3],
	])('parses %s', (attributes, columns, limit) => {
		const parsed = parseTableBlock(`query_id="q" ${attributes}`);
		expect([parsed?.columns, parsed?.limit]).toEqual([columns, limit]);
	});

	it('omits the formatting attribute when there are no rules', () => {
		const block = buildStoryTableBlock({ query_id: 'query_x', title: 'Plain' });
		expect(block).not.toContain('formatting=');
	});

	it('produces a table segment recognised by splitCodeIntoSegments', () => {
		const block = buildStoryTableBlock({
			query_id: 'query_1',
			conditional_formats: { amount: { type: 'color-scale' } },
		});
		const segments = splitCodeIntoSegments(block);
		const table = segments.find((segment) => segment.type === 'table');
		expect(table).toBeDefined();
		expect(table?.type === 'table' && table.table.conditionalFormats).toEqual({
			amount: { type: 'color-scale' },
		});
	});

	it('keeps threshold formatting through splitCodeIntoSegments despite ">" in the operator', () => {
		const block = buildStoryTableBlock({
			query_id: 'query_2',
			title: 'Churn',
			conditional_formats: {
				churn: { type: 'threshold', operator: '>=', value: 0.1, color: 'rgba(239,68,68,0.3)' },
				growth: { type: 'threshold', operator: '>', value: 0, color: '#22c55e' },
			},
		});

		const segments = splitCodeIntoSegments(block);
		const table = segments.find((segment) => segment.type === 'table');
		expect(table).toBeDefined();
		expect(table?.type === 'table' && table.table.conditionalFormats).toEqual({
			churn: { type: 'threshold', operator: '>=', value: 0.1, color: 'rgba(239,68,68,0.3)' },
			growth: { type: 'threshold', operator: '>', value: 0, color: '#22c55e' },
		});
	});

	it('parses a hand-written table tag with ">" inside quoted formatting without truncation', () => {
		const code = `Intro text\n<table query_id="q1" formatting='{"score":{"type":"threshold","operator":">=","value":90,"color":"green"}}' />\nOutro`;
		const segments = splitCodeIntoSegments(code);
		const table = segments.find((segment) => segment.type === 'table');
		expect(table?.type === 'table' && table.table.conditionalFormats).toEqual({
			score: { type: 'threshold', operator: '>=', value: 90, color: 'green' },
		});
		expect(segments.some((segment) => segment.type === 'markdown' && segment.content === 'Outro')).toBe(true);
	});

	it('sets rawTag on the parsed table segment', () => {
		const tag = `<table query_id="q9" title="Sales" />`;
		const segments = splitCodeIntoSegments(`text\n${tag}\nmore`);
		const table = segments.find((segment) => segment.type === 'table');
		expect(table?.type === 'table' && table.table.rawTag).toBe(tag);
	});
});

describe('injectTableFormatting', () => {
	const formatsByQueryId: Record<string, ColumnConditionalFormats> = {
		q1: { revenue: { type: 'color-scale', color: '#ff0000' } },
		q2: { churn: { type: 'threshold', operator: '>=', value: 0.1, color: 'red' } },
	};

	it('injects formatting into a plain table tag that has a matching query_id', () => {
		const injected = injectTableFormatting('<table query_id="q1" title="Revenue" />', formatsByQueryId);
		const parsed = splitCodeIntoSegments(injected).find((s) => s.type === 'table');
		expect(parsed?.type === 'table' && parsed.table.conditionalFormats).toEqual({
			revenue: { type: 'color-scale', color: '#ff0000' },
		});
	});

	it('leaves tables with explicit formatting untouched (agent-authored wins)', () => {
		const original = `<table query_id="q1" formatting='{"revenue":{"type":"color-scale"}}' />`;
		expect(injectTableFormatting(original, formatsByQueryId)).toBe(original);
	});

	it('leaves tables whose query_id has no stored formatting untouched', () => {
		const original = '<table query_id="qX" title="Other" />';
		expect(injectTableFormatting(original, formatsByQueryId)).toBe(original);
	});

	it('injects threshold formatting (quote-aware) and round-trips', () => {
		const injected = injectTableFormatting('<table query_id="q2" />', formatsByQueryId);
		const parsed = splitCodeIntoSegments(injected).find((s) => s.type === 'table');
		expect(parsed?.type === 'table' && parsed.table.conditionalFormats).toEqual({
			churn: { type: 'threshold', operator: '>=', value: 0.1, color: 'red' },
		});
	});

	it('keeps the selected columns and row limit when injecting formatting', () => {
		const injected = injectTableFormatting('<table query_id="q1" columns="region" limit="3" />', formatsByQueryId);
		const parsed = splitCodeIntoSegments(injected).find((s) => s.type === 'table');
		expect(parsed?.type === 'table' && [parsed.table.columns, parsed.table.limit]).toEqual([['region'], 3]);
		expect(parsed?.type === 'table' && parsed.table.conditionalFormats).toBeDefined();
	});

	it('is a no-op when the formats map is empty', () => {
		const original = '<table query_id="q1" />';
		expect(injectTableFormatting(original, {})).toBe(original);
	});
});

describe('replaceTableTagLines', () => {
	const describeTable = (table: { queryId: string }) => `[${table.queryId}]`;

	it.each([
		['a tag on its own line', '<table query_id="q1" />', '[q1]'],
		['a tag in a list item', '- <table query_id="q1" />', '[q1]'],
		['an indented code example', '    <table query_id="q1" />', '    <table query_id="q1" />'],
		['a fenced code example', '```\n<table query_id="q1" />\n```', '```\n<table query_id="q1" />\n```'],
		[
			'a code example after a shorter fence inside a longer one',
			'````\n```\n<table query_id="q1" />\n````\n<table query_id="q2" />',
			'````\n```\n<table query_id="q1" />\n````\n[q2]',
		],
		['a tag inside a sentence', 'See <table query_id="q1" /> here', 'See <table query_id="q1" /> here'],
	])('handles %s', (_, text, expected) => {
		expect(replaceTableTagLines(text, describeTable)).toBe(expected);
	});
});

describe('selectTableData', () => {
	const columns = ['Region', 'revenue', 'orders'];
	const rows = [
		{ Region: 'EU', revenue: 3, orders: 1 },
		{ Region: 'US', revenue: 2, orders: 4 },
		{ Region: 'APAC', revenue: 1, orders: 2 },
	];

	it.each([
		[{}, columns, 3],
		[{ columns: ['revenue', 'region'] }, ['revenue', 'Region'], 3],
		[{ columns: ['missing', 'orders'] }, ['orders'], 3],
		[{ columns: ['missing'] }, columns, 3],
		[{ limit: 2 }, columns, 2],
	])('selects %j', (selection, expectedColumns, expectedRowCount) => {
		const selected = selectTableData(selection, columns, rows);
		expect(selected.columns).toEqual(expectedColumns);
		expect(selected.rows).toHaveLength(expectedRowCount);
	});

	it('keeps exact matches for columns that differ only by case', () => {
		const selected = selectTableData({ columns: ['revenue', 'Revenue'] }, ['Revenue', 'revenue'], []);

		expect(selected.columns).toEqual(['revenue', 'Revenue']);
	});
});

describe('displayChart.InputSchema table variant', () => {
	it('accepts a valid chart config', () => {
		const result = displayChart.InputSchema.safeParse({
			query_id: 'query_1',
			chart_type: 'bar',
			x_axis_key: 'month',
			x_axis_type: 'category',
			series: [{ data_key: 'sales' }],
			title: 'Monthly sales',
		});
		expect(result.success).toBe(true);
	});

	it('accepts a kpi_card input without x-axis fields', () => {
		const result = displayChart.InputSchema.safeParse({
			query_id: 'q1',
			chart_type: 'kpi_card',
			series: [{ data_key: 'revenue' }],
			title: 'Revenue',
		});
		expect(result.success).toBe(true);
	});

	it('still requires x_axis_key for line charts', () => {
		const result = displayChart.InputSchema.safeParse({
			query_id: 'q1',
			chart_type: 'line',
			series: [{ data_key: 'revenue' }],
			title: 'Revenue',
		});
		expect(result.success).toBe(false);
	});

	it('omits the x_axis_key attribute for kpi cards without an axis', () => {
		const block = buildStoryChartBlock({
			query_id: 'q1',
			chart_type: 'kpi_card',
			x_axis_type: null,
			series: [{ data_key: 'revenue' }],
			title: 'Revenue',
		});
		expect(block).not.toContain('x_axis_key=');
		expect(block).toContain('chart_type="kpi_card"');
	});

	it('retains KPI comparison mode only in the dispatched KPI schema', () => {
		const input = {
			query_id: 'query_1',
			chart_type: 'kpi_card' as const,
			x_axis_key: 'year',
			x_axis_type: 'date' as const,
			series: [{ data_key: 'sales' }],
			title: 'Annual sales',
			comparison_mode: 'percentage' as const,
		};

		const chartResult = displayChart.ChartInputSchema.safeParse(input);
		expect(chartResult.success).toBe(true);
		if (chartResult.success) {
			expect(chartResult.data).not.toHaveProperty('comparison_mode');
		}
		expect(displayChart.InputSchema.safeParse(input)).toMatchObject({
			success: true,
			data: { comparison_mode: 'percentage' },
		});
	});

	it('retains hide_total in a valid chart config', () => {
		const result = displayChart.InputSchema.safeParse({
			query_id: 'q',
			chart_type: 'line',
			x_axis_key: 'month',
			x_axis_type: 'date',
			series: [{ data_key: 'a' }, { data_key: 'b' }],
			title: 't',
			hide_total: true,
		});
		expect(result.success).toBe(true);
		expect(result.success && result.data.chart_type !== 'table' && result.data.hide_total).toBe(true);
	});

	it('retains Y-axis settings and data labels in a valid chart config', () => {
		const result = displayChart.InputSchema.safeParse({
			query_id: 'q',
			chart_type: 'mixed',
			x_axis_key: 'month',
			x_axis_type: 'date',
			series: [
				{ data_key: 'revenue', y_axis: 'left' },
				{ data_key: 'margin', y_axis: 'right' },
			],
			title: 'Revenue and margin',
			y_axis_min: 0,
			y_axis_max: 1000,
			y_axis_label: 'Revenue',
			y_axis_right_min: -10,
			y_axis_right_max: 100,
			y_axis_right_label: 'Margin',
			show_data_labels: true,
		});
		expect(result).toMatchObject({
			success: true,
			data: {
				y_axis_min: 0,
				y_axis_max: 1000,
				y_axis_label: 'Revenue',
				y_axis_right_min: -10,
				y_axis_right_max: 100,
				y_axis_right_label: 'Margin',
				show_data_labels: true,
			},
		});
	});

	it('rejects a chart config missing chart fields', () => {
		const result = displayChart.InputSchema.safeParse({
			query_id: 'query_1',
			chart_type: 'bar',
		});
		expect(result.success).toBe(false);
	});

	it('accepts a valid table config with conditional formats', () => {
		const result = displayChart.InputSchema.safeParse({
			query_id: 'query_1',
			chart_type: 'table',
			title: 'Sales',
			conditional_formats: {
				sales: { type: 'threshold', operator: '<', value: 10, color: '#ef4444' },
			},
		});
		expect(result.success).toBe(true);
	});

	it('rejects an unknown rule type', () => {
		const result = displayChart.InputSchema.safeParse({
			query_id: 'query_1',
			chart_type: 'table',
			conditional_formats: { sales: { type: 'formula', expr: 'x > 1' } },
		});
		expect(result.success).toBe(false);
	});
});
