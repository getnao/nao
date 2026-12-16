import { describe, expect, it } from 'vitest';

import { formatChartValue } from '../src/chart-values';

describe('formatChartValue', () => {
	it.each([
		[0.0036, '0.0036'],
		[-0.0015, '-0.0015'],
		[0.00000042, '4.2E-7'],
		[0, '0'],
		[1234.5, '1,234.5'],
	])('formats %s without losing small nonzero values', (value, expected) => {
		expect(formatChartValue(value)).toBe(expected);
		expect(formatChartValue(value, undefined, { compact: true })).toBe(expected);
	});

	it('honors an explicitly configured format', () => {
		expect(formatChartValue(0.0036, { d3_format: '.2f' })).toBe('0.00');
	});
});
