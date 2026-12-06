import { describe, expect, it } from 'vitest';

import { resolveDataKey } from '@nao/shared';
import { resolveCategoryAxisLayout, resolvePieTooltipLabel } from '@/lib/charts.utils';

describe('resolveDataKey', () => {
	it('returns an empty string when the key is undefined (kpi cards have no x-axis)', () => {
		expect(resolveDataKey([{ revenue: 100 }], undefined)).toBe('');
	});
});

describe('resolvePieTooltipLabel', () => {
	it('returns the slice category name from the payload', () => {
		expect(resolvePieTooltipLabel([{ name: 'US' }])).toBe('US');
	});

	it('uses only the first (hovered) slice', () => {
		expect(resolvePieTooltipLabel([{ name: 'FR' }, { name: 'DE' }])).toBe('FR');
	});

	it('coerces non-string names to a string', () => {
		expect(resolvePieTooltipLabel([{ name: 2024 }])).toBe('2024');
	});

	it('returns an empty string instead of "undefined" when the name is missing', () => {
		expect(resolvePieTooltipLabel([{}])).toBe('');
	});

	it('returns an empty string for an empty or missing payload', () => {
		expect(resolvePieTooltipLabel([])).toBe('');
		expect(resolvePieTooltipLabel(undefined)).toBe('');
	});
});

describe('resolveCategoryAxisLayout', () => {
	it.each([
		['labels fit side by side', 600, 6, 8, { compact: false }],
		['the plot is not measured yet', 0, 12, 9, { compact: false }],
		['slanted months all fit', 520, 12, 9, { compact: true, fontSize: 12 }],
		['slanted months shrink but all fit', 260, 12, 9, { compact: true, fontSize: 10 }],
		['dense long labels', 650, 40, 18, { compact: true, fontSize: 9, maxLabelChars: 14, interval: 1 }],
	])('lays out the axis when %s', (_case, axisWidth, categoryCount, longestLabelLength, expected) => {
		expect(resolveCategoryAxisLayout(axisWidth, categoryCount, longestLabelLength)).toEqual(expected);
	});
});
