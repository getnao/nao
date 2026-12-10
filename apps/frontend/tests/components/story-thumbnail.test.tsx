import { describe, expect, it, vi } from 'vitest';

import { getKpiPreviewValues } from '@/components/story-thumbnail';

vi.mock('@/hooks/use-number-locale', () => ({
	useNumberLocale: () => 'en-US',
}));

const QUERY_DATA = {
	q1: { data: [{ revenue: 1234567.89, label: 'n/a' }], columns: ['revenue', 'label'] },
};
const normalizeSpaces = (text: string) => text.replace(/\s/g, ' ');

describe('getKpiPreviewValues', () => {
	it.each([
		{ numberLocale: undefined, expected: '1.2M' },
		{ numberLocale: 'en-US', expected: '1.2M' },
		{ numberLocale: 'fr-FR', expected: '1,2M' },
	])('formats the latest KPI value for $numberLocale', ({ numberLocale, expected }) => {
		const values = getKpiPreviewValues({
			queryData: QUERY_DATA,
			queryId: 'q1',
			series: [{ dataKey: 'revenue' }],
			numberLocale,
		});

		expect(values).toEqual([{ label: 'revenue', value: expected }]);
	});

	it('applies the locale to a d3 value format', () => {
		const values = getKpiPreviewValues({
			queryData: QUERY_DATA,
			queryId: 'q1',
			series: [{ dataKey: 'revenue', valueFormat: { d3_format: ',.2f' } }],
			numberLocale: 'fr-FR',
		});

		expect(normalizeSpaces(values?.[0].value ?? '')).toBe('1 234 567,89');
	});

	it('returns null without data for the query', () => {
		expect(getKpiPreviewValues({ queryData: {}, queryId: 'q1', series: [{ dataKey: 'revenue' }] })).toBeNull();
	});
});
