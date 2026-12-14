import { describe, expect, it, vi } from 'vitest';
import type { ParsedFilterBlock } from '@nao/shared/story-segments';

import { applyStoryFilterSelection, listUnfilterableCharts } from '@/hooks/use-story-filters';

vi.mock('@/main', () => ({ trpc: {} }));

const FILTERS: ParsedFilterBlock[] = [
	{ id: 'country', label: 'Country', filterType: 'select' },
	{ id: 'city', label: 'City', filterType: 'multi_select', dependsOn: 'country' },
	{ id: 'district', label: 'District', filterType: 'select', dependsOn: 'city' },
	{ id: 'channel', label: 'Channel', filterType: 'select' },
];

describe('applyStoryFilterSelection', () => {
	it('clears the filters cascading from a changed parent in the same update', () => {
		const selections = { country: 'FR', city: ['Paris'], district: '75001', channel: 'web' };

		expect(applyStoryFilterSelection(selections, 'country', 'DE', FILTERS)).toEqual({
			country: 'DE',
			channel: 'web',
		});
	});

	it('keeps dependent selections when the parent value does not change', () => {
		const selections = { country: 'FR', city: ['Paris'] };

		expect(applyStoryFilterSelection(selections, 'country', 'FR', FILTERS)).toEqual(selections);
	});

	it('removes an emptied selection and its dependents', () => {
		const selections = { country: 'FR', city: ['Paris'], district: '75001' };

		expect(applyStoryFilterSelection(selections, 'city', [], FILTERS)).toEqual({ country: 'FR' });
	});
});

describe('listUnfilterableCharts', () => {
	it('names the charts, tables and maps of the story, grids included, whose query a filter does not target', () => {
		const code = [
			`<chart query_id="q_revenue" chart_type="line" x_axis_key="month" title="Revenue by month" series='[{"data_key":"revenue"}]' />`,
			'<grid cols="2">',
			`<chart query_id="q_sales" chart_type="kpi_card" series='[{"data_key":"sales","label":"Unique sales"}]' />`,
			'<table query_id="q_orders" title="Orders" />',
			'</grid>',
		].join('\n');

		const filterTargets = {
			q_revenue: ['country', 'channel'],
			q_sales: ['channel'],
			q_orders: ['country', 'channel'],
		};

		expect(listUnfilterableCharts(code, [FILTERS[0], FILTERS[3]], filterTargets)).toEqual({
			country: { titles: ['Unique sales'], chartCount: 3 },
		});
	});
});
