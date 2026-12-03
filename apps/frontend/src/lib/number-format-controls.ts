import type { displayChart } from '@nao/shared/tools';

export type NumberStyle = 'automatic' | 'number' | 'compact';

export interface NumberFormatControls {
	style: NumberStyle;
	digits: number;
	thousandsSeparator: boolean;
	trimTrailingZeros: boolean;
}

export interface NumberFormatPreset {
	label: string;
	valueFormat: displayChart.ValueFormat;
}

export const NUMBER_FORMAT_PRESETS: NumberFormatPreset[] = [
	{ label: '1,234', valueFormat: { d3_format: ',.0f' } },
	{ label: '1,234.56', valueFormat: { d3_format: ',.2f' } },
	{ label: '1.2M', valueFormat: { d3_format: '.2s' } },
	{ label: '$1,234', valueFormat: { d3_format: ',.0f', prefix: '$' } },
	{ label: '$1.2M', valueFormat: { d3_format: '.2s', prefix: '$' } },
	{ label: '12.5%', valueFormat: { d3_format: '.1f', suffix: '%' } },
];

export const MAX_FORMAT_DIGITS = 6;

const AUTOMATIC_CONTROLS: NumberFormatControls = {
	style: 'automatic',
	digits: 0,
	thousandsSeparator: true,
	trimTrailingZeros: false,
};
const FIXED_FORMAT = /^(,)?(?:\.(\d+))?f$/;
const COMPACT_FORMAT = /^(?:\.(\d+))?(~)?s$/;
const DEFAULT_D3_PRECISION = 6;

/** Reads a d3 specifier into the editor controls, or null when the controls cannot express it. */
export function parseNumberFormat(d3Format: string | undefined): NumberFormatControls | null {
	if (!d3Format) {
		return AUTOMATIC_CONTROLS;
	}
	const fixed = FIXED_FORMAT.exec(d3Format);
	if (fixed) {
		return {
			style: 'number',
			digits: Number(fixed[2] ?? DEFAULT_D3_PRECISION),
			thousandsSeparator: Boolean(fixed[1]),
			trimTrailingZeros: false,
		};
	}
	const compact = COMPACT_FORMAT.exec(d3Format);
	if (compact) {
		return {
			style: 'compact',
			digits: Number(compact[1] ?? DEFAULT_D3_PRECISION),
			thousandsSeparator: true,
			trimTrailingZeros: Boolean(compact[2]),
		};
	}
	return null;
}

export function toD3Format(controls: NumberFormatControls): string | undefined {
	if (controls.style === 'automatic') {
		return undefined;
	}
	if (controls.style === 'compact') {
		return `.${Math.max(1, controls.digits)}${controls.trimTrailingZeros ? '~' : ''}s`;
	}
	return `${controls.thousandsSeparator ? ',' : ''}.${controls.digits}f`;
}

export function controlsForStyle(style: NumberStyle, previous: NumberFormatControls): NumberFormatControls {
	if (style === 'compact') {
		return { ...previous, style, digits: Math.max(1, previous.style === 'compact' ? previous.digits : 2) };
	}
	if (style === 'number') {
		return { ...previous, style, digits: previous.style === 'number' ? previous.digits : 0 };
	}
	return AUTOMATIC_CONTROLS;
}

/**
 * Moves a leading "$" out of a custom specifier into the prefix, or returns null when the rest
 * still needs d3 (a percent, exponent or other type) and converting would change the values shown.
 */
export function convertCustomFormat(valueFormat: displayChart.ValueFormat): displayChart.ValueFormat | null {
	const specifier = valueFormat.d3_format ?? '';
	if (!specifier.startsWith('$')) {
		return null;
	}
	const controls = parseNumberFormat(specifier.slice(1));
	if (!controls) {
		return null;
	}
	return { ...valueFormat, d3_format: toD3Format(controls), prefix: `${valueFormat.prefix ?? ''}$` };
}

export function isSameValueFormat(left?: displayChart.ValueFormat, right?: displayChart.ValueFormat): boolean {
	return (
		(left?.d3_format ?? '') === (right?.d3_format ?? '') &&
		(left?.prefix ?? '') === (right?.prefix ?? '') &&
		(left?.suffix ?? '') === (right?.suffix ?? '') &&
		(left?.compact ?? 'financial') === (right?.compact ?? 'financial')
	);
}
