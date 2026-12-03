import type { displayChart } from '@nao/shared/tools';

export type NumberStyle = 'automatic' | 'number' | 'compact';

export interface NumberFormatControls {
	style: NumberStyle;
	digits: number;
	thousandsSeparator: boolean;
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

const AUTOMATIC_CONTROLS: NumberFormatControls = { style: 'automatic', digits: 0, thousandsSeparator: true };
const FIXED_FORMAT = /^(,)?(?:\.(\d+))?f$/;
const COMPACT_FORMAT = /^(?:\.(\d+))?~?s$/;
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
		};
	}
	const compact = COMPACT_FORMAT.exec(d3Format);
	if (compact) {
		return { style: 'compact', digits: Number(compact[1] ?? DEFAULT_D3_PRECISION), thousandsSeparator: true };
	}
	return null;
}

export function toD3Format(controls: NumberFormatControls): string | undefined {
	if (controls.style === 'automatic') {
		return undefined;
	}
	if (controls.style === 'compact') {
		return `.${Math.max(1, controls.digits)}s`;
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
 * Moves what the controls can express out of a custom specifier: a leading "$" becomes the
 * prefix and the rest falls back to a plain number with the same decimals.
 */
export function convertCustomFormat(valueFormat: displayChart.ValueFormat): displayChart.ValueFormat {
	const specifier = valueFormat.d3_format ?? '';
	const currencyPrefix = specifier.startsWith('$') ? '$' : undefined;
	const body = currencyPrefix ? specifier.slice(1) : specifier;
	const controls = parseNumberFormat(body) ?? {
		style: 'number',
		digits: Number(/\.(\d+)/.exec(body)?.[1] ?? 0),
		thousandsSeparator: body.includes(','),
	};
	return {
		...valueFormat,
		d3_format: toD3Format(controls),
		prefix: valueFormat.prefix ?? currencyPrefix,
	};
}

export function isSameValueFormat(left?: displayChart.ValueFormat, right?: displayChart.ValueFormat): boolean {
	return (
		(left?.d3_format ?? '') === (right?.d3_format ?? '') &&
		(left?.prefix ?? '') === (right?.prefix ?? '') &&
		(left?.suffix ?? '') === (right?.suffix ?? '')
	);
}
