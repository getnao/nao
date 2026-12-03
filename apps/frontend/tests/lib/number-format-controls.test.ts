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
		[undefined, { style: 'automatic', digits: 0, thousandsSeparator: true }],
		[',.2f', { style: 'number', digits: 2, thousandsSeparator: true }],
		['.0f', { style: 'number', digits: 0, thousandsSeparator: false }],
		[',f', { style: 'number', digits: 6, thousandsSeparator: true }],
		['.2s', { style: 'compact', digits: 2, thousandsSeparator: true }],
		['.3~s', { style: 'compact', digits: 3, thousandsSeparator: true }],
		['s', { style: 'compact', digits: 6, thousandsSeparator: true }],
	])('reads %s into the controls', (d3Format, expected) => {
		expect(parseNumberFormat(d3Format)).toEqual(expected);
	});

	it.each(['$,.0f', '.1%', ',', '.2e'])('refuses %s, which the controls cannot express', (d3Format) => {
		expect(parseNumberFormat(d3Format)).toBeNull();
	});
});

describe('toD3Format', () => {
	it.each<[NumberFormatControls, string | undefined]>([
		[{ style: 'automatic', digits: 2, thousandsSeparator: true }, undefined],
		[{ style: 'number', digits: 2, thousandsSeparator: true }, ',.2f'],
		[{ style: 'number', digits: 0, thousandsSeparator: false }, '.0f'],
		[{ style: 'compact', digits: 2, thousandsSeparator: false }, '.2s'],
		[{ style: 'compact', digits: 0, thousandsSeparator: true }, '.1s'],
	])('writes %o as %s', (controls, expected) => {
		expect(toD3Format(controls)).toBe(expected);
	});
});

describe('controlsForStyle', () => {
	const number: NumberFormatControls = { style: 'number', digits: 0, thousandsSeparator: false };

	it('starts compact at two significant digits, since zero is not a valid precision', () => {
		expect(controlsForStyle('compact', number)).toEqual({ ...number, style: 'compact', digits: 2 });
	});

	it('keeps the separator choice when switching back to number', () => {
		const compact: NumberFormatControls = { style: 'compact', digits: 3, thousandsSeparator: false };
		expect(controlsForStyle('number', compact)).toEqual({ style: 'number', digits: 0, thousandsSeparator: false });
	});
});

describe('convertCustomFormat', () => {
	it.each([
		[{ d3_format: '$,.0f' }, { d3_format: ',.0f', prefix: '$' }],
		[
			{ d3_format: '$,.2f', suffix: ' USD' },
			{ d3_format: ',.2f', prefix: '$', suffix: ' USD' },
		],
		[{ d3_format: '$.2s' }, { d3_format: '.2s', prefix: '$' }],
		[
			{ d3_format: ',.1e', prefix: '€' },
			{ d3_format: ',.1f', prefix: '€' },
		],
	])('converts %o into a format the controls can edit', (valueFormat, expected) => {
		expect(convertCustomFormat(valueFormat)).toEqual(expected);
	});
});

describe('isSameValueFormat', () => {
	it.each([
		[{ d3_format: ',.0f', prefix: '$' }, { d3_format: ',.0f', prefix: '$', compact: 'si' as const }, true],
		[{ d3_format: ',.0f' }, { d3_format: ',.0f', prefix: '' }, true],
		[{ d3_format: ',.0f', prefix: '$' }, { d3_format: ',.0f' }, false],
		[undefined, { d3_format: '.2s' }, false],
	])('compares %o with %o', (left, right, expected) => {
		expect(isSameValueFormat(left, right)).toBe(expected);
	});
});
