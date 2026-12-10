import { describe, expect, it } from 'vitest';

import { formatChartValue, formatCompactNumber } from '../src/chart-values';

const normalizeSpaces = (text: string) => text.replace(/\s/g, ' ');

describe('formatCompactNumber', () => {
	describe('billions', () => {
		it('formats 1B exactly', () => expect(formatCompactNumber(1_000_000_000)).toBe('1B'));
		it('formats 1.2B', () => expect(formatCompactNumber(1_234_567_890)).toBe('1.2B'));
		it('formats negative billions', () => expect(formatCompactNumber(-2_500_000_000)).toBe('-2.5B'));
	});

	describe('millions', () => {
		it('formats 1M exactly', () => expect(formatCompactNumber(1_000_000)).toBe('1M'));
		it('formats 12.3M', () => expect(formatCompactNumber(12_345_678)).toBe('12.3M'));
		it('formats 1.5M', () => expect(formatCompactNumber(1_500_000)).toBe('1.5M'));
		it('formats negative millions', () => expect(formatCompactNumber(-3_200_000)).toBe('-3.2M'));
	});

	describe('thousands (>=10K threshold)', () => {
		it('formats 45K', () => expect(formatCompactNumber(45_000)).toBe('45K'));
		it('formats 10K boundary', () => expect(formatCompactNumber(10_000)).toBe('10K'));
		it('formats 99.9K', () => expect(formatCompactNumber(99_900)).toBe('99.9K'));
	});

	describe('below threshold (comma-separated)', () => {
		it('keeps 999 as-is', () => expect(formatCompactNumber(999)).toBe('999'));
		it('keeps 9999 as-is', () => expect(formatCompactNumber(9_999)).toBe('9,999'));
		it('keeps 0 as-is', () => expect(formatCompactNumber(0)).toBe('0'));
	});

	describe('trailing zero removal', () => {
		it('removes .0 suffix: 2B not 2.0B', () => expect(formatCompactNumber(2_000_000_000)).toBe('2B'));
		it('removes .0 suffix: 5M not 5.0M', () => expect(formatCompactNumber(5_000_000)).toBe('5M'));
		it('removes .0 suffix: 20K not 20.0K', () => expect(formatCompactNumber(20_000)).toBe('20K'));
	});

	describe('boundary promotion', () => {
		it('promotes rounded thousands to millions', () => {
			expect(formatCompactNumber(999_999)).toBe('1M');
			expect(formatCompactNumber(999_950)).toBe('1M');
		});
		it('promotes rounded millions to billions', () => {
			expect(formatCompactNumber(999_999_999)).toBe('1B');
			expect(formatCompactNumber(-999_999_999)).toBe('-1B');
		});
		it('promotes rounded billions to trillions', () => expect(formatCompactNumber(999_999_999_999)).toBe('1T'));
		it('keeps values below the rounding cutoff in thousands', () => {
			expect(formatCompactNumber(999_499)).toBe('999.5K');
			expect(formatCompactNumber(999_000)).toBe('999K');
		});
		it('formats plain trillions', () => expect(formatCompactNumber(1_500_000_000_000)).toBe('1.5T'));
	});
});

describe('number locale', () => {
	it.each([
		['en-US', 12_345_678, '12.3M'],
		['fr-FR', 12_345_678, '12,3M'],
		['de-DE', 12_345_678, '12,3M'],
		['fr-FR', 5_000_000, '5M'],
		['fr-FR', 9_999, '9 999'],
		['de-DE', 9_999, '9.999'],
	])('formatCompactNumber in %s formats %d as %s', (locale, value, expected) => {
		expect(normalizeSpaces(formatCompactNumber(value, locale))).toBe(expected);
	});

	it.each([
		['en-US', undefined, 11_218_029.91, '11,218,029.91'],
		['fr-FR', undefined, 11_218_029.91, '11 218 029,91'],
		['de-DE', undefined, 11_218_029.91, '11.218.029,91'],
		['en-US', { d3_format: ',.2f' }, 11_218_029.91, '11,218,029.91'],
		['fr-FR', { d3_format: ',.2f' }, 11_218_029.91, '11 218 029,91'],
		['de-DE', { d3_format: ',.2f' }, 11_218_029.91, '11.218.029,91'],
		['fr-FR', { d3_format: ',' }, 1_234_567, '1 234 567'],
		['fr-FR', { d3_format: '.2s' }, 1_500_000, '1,5M'],
		['fr-FR', { d3_format: ',.1f', prefix: '$' }, 1234.5, '$1 234,5'],
	])('formatChartValue in %s with %j formats %d as %s', (locale, valueFormat, value, expected) => {
		expect(normalizeSpaces(formatChartValue(value, valueFormat, { locale }))).toBe(expected);
	});

	it('defaults to en-US', () => {
		expect(formatChartValue(11_218_029.91, { d3_format: ',.2f' })).toBe('11,218,029.91');
		expect(formatChartValue(1234.5)).toBe('1,234.5');
	});
});
