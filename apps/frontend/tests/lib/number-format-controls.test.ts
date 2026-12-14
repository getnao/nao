import { describe, expect, it } from 'vitest';

import type { NumberFormatControls } from '@/lib/number-format-controls';
import {
	controlsForStyle,
	convertCustomFormat,
	isSameValueFormat,
	parseNumberFormat,
	toD3Format,
} from '@/lib/number-format-controls';

describe('parseNumberFormat', () => {
	it.each([
		[undefined, { style: 'automatic', digits: 0, thousandsSeparator: true, trimTrailingZeros: false }],
		[',.2f', { style: 'number', digits: 2, thousandsSeparator: true, trimTrailingZeros: false }],
		['.0f', { style: 'number', digits: 0, thousandsSeparator: false, trimTrailingZeros: false }],
		[',f', { style: 'number', digits: 6, thousandsSeparator: true, trimTrailingZeros: false }],
		['.2s', { style: 'compact', digits: 2, thousandsSeparator: true, trimTrailingZeros: false }],
		['.3~s', { style: 'compact', digits: 3, thousandsSeparator: true, trimTrailingZeros: true }],
		['s', { style: 'compact', digits: 6, thousandsSeparator: true, trimTrailingZeros: false }],
	])('reads %s into the controls', (d3Format, expected) => {
		expect(parseNumberFormat(d3Format)).toEqual(expected);
	});

	it.each(['$,.0f', '.1%', '.1~%', ',', '.2e'])('refuses %s, which the controls cannot express', (d3Format) => {
		expect(parseNumberFormat(d3Format)).toBeNull();
	});
});

describe('toD3Format', () => {
	const controls: NumberFormatControls = {
		style: 'number',
		digits: 2,
		thousandsSeparator: true,
		trimTrailingZeros: false,
	};

	it.each<[Partial<NumberFormatControls>, string | undefined]>([
		[{ style: 'automatic' }, undefined],
		[{}, ',.2f'],
		[{ digits: 0, thousandsSeparator: false }, '.0f'],
		[{ style: 'compact', thousandsSeparator: false }, '.2s'],
		[{ style: 'compact', digits: 0 }, '.1s'],
		[{ style: 'compact', digits: 4, trimTrailingZeros: true }, '.4~s'],
	])('writes %o as %s', (overrides, expected) => {
		expect(toD3Format({ ...controls, ...overrides })).toBe(expected);
	});
});

describe('controlsForStyle', () => {
	const number: NumberFormatControls = {
		style: 'number',
		digits: 0,
		thousandsSeparator: false,
		trimTrailingZeros: false,
	};

	it('starts compact at two significant digits, since zero is not a valid precision', () => {
		expect(controlsForStyle('compact', number)).toEqual({ ...number, style: 'compact', digits: 2 });
	});

	it('keeps the separator choice when switching back to number', () => {
		expect(controlsForStyle('number', { ...number, style: 'compact', digits: 3 })).toEqual(number);
	});
});

describe('convertCustomFormat', () => {
	it.each([
		[{ d3_format: '$,.0f' }, { d3_format: ',.0f', prefix: '$' }],
		[
			{ d3_format: '$,.2f', suffix: ' USD' },
			{ d3_format: ',.2f', prefix: '$', suffix: ' USD' },
		],
		[{ d3_format: '$.3~s' }, { d3_format: '.3~s', prefix: '$' }],
		[
			{ d3_format: '$,.2f', prefix: 'USD ' },
			{ d3_format: ',.2f', prefix: 'USD $' },
		],
	])('moves the currency of %o into the prefix', (valueFormat, expected) => {
		expect(convertCustomFormat(valueFormat)).toEqual(expected);
	});

	it.each(['.1~%', '$.1%', ',.1e', '$,d'])('refuses %s, whose values would change', (d3Format) => {
		expect(convertCustomFormat({ d3_format: d3Format })).toBeNull();
	});
});

describe('isSameValueFormat', () => {
	it.each([
		[{ d3_format: '.2s', prefix: '$' }, { d3_format: '.2s', prefix: '$', compact: 'financial' as const }, true],
		[{ d3_format: '.2s' }, { d3_format: '.2s', compact: 'si' as const }, false],
		[{ d3_format: ',.0f' }, { d3_format: ',.0f', prefix: '' }, true],
		[{ d3_format: ',.0f', prefix: '$' }, { d3_format: ',.0f' }, false],
		[undefined, { d3_format: '.2s' }, false],
	])('compares %o with %o', (left, right, expected) => {
		expect(isSameValueFormat(left, right)).toBe(expected);
	});
});
