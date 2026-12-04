import { formatLocale, type FormatLocaleObject, formatSpecifier } from 'd3-format';

import type { ValueFormat } from './tools/display-chart';

export const DEFAULT_CHART_NUMBER_LOCALE = 'en-US';

const d3LocaleCache = new Map<string, FormatLocaleObject>();

const COMPACT_UNITS = [
	{ value: 1_000_000_000_000, suffix: 'T' },
	{ value: 1_000_000_000, suffix: 'B' },
	{ value: 1_000_000, suffix: 'M' },
	{ value: 1_000, suffix: 'K' },
] as const;

export function formatCompactNumber(value: number, locale = DEFAULT_CHART_NUMBER_LOCALE): string {
	const abs = Math.abs(value);
	if (abs >= 10_000) {
		return formatCompactUnit(value, 1, locale);
	}
	return value.toLocaleString(locale);
}

/** Swaps the `.` of a plain JS number string for the locale's decimal separator. */
export function localizeDecimal(text: string, locale = DEFAULT_CHART_NUMBER_LOCALE): string {
	return text.replace('.', getNumberSeparators(locale).decimal);
}

export function formatCompactUnit(value: number, fractionDigits: number, locale = DEFAULT_CHART_NUMBER_LOCALE): string {
	const abs = Math.abs(value);
	let unitIndex = COMPACT_UNITS.findIndex((unit) => abs >= unit.value);
	if (unitIndex === -1) {
		return localizeDecimal(String(Number(value.toFixed(fractionDigits))), locale);
	}

	let unit = COMPACT_UNITS[unitIndex];
	let scaledValue = Number((value / unit.value).toFixed(fractionDigits));
	if (Math.abs(scaledValue) >= 1_000 && unitIndex > 0) {
		unitIndex -= 1;
		unit = COMPACT_UNITS[unitIndex];
		scaledValue = Number((value / unit.value).toFixed(fractionDigits));
	}
	return `${localizeDecimal(String(scaledValue), locale)}${unit.suffix}`;
}

export function formatChartValue(
	value: number,
	valueFormat?: ValueFormat,
	opts?: { compact?: boolean; locale?: string },
): string {
	const locale = opts?.locale ?? DEFAULT_CHART_NUMBER_LOCALE;
	const formatted = formatWithD3(value, valueFormat, locale);
	const body = formatted ?? (opts?.compact ? formatCompactNumber(value, locale) : value.toLocaleString(locale));
	return attachValueAffixes(body, valueFormat);
}

export function attachValueAffixes(value: string, valueFormat?: ValueFormat): string {
	const hasNegativeSign = value.startsWith('-') || value.startsWith('−');
	const body = hasNegativeSign ? value.slice(1) : value;
	const sign = hasNegativeSign ? '-' : '';
	return `${sign}${valueFormat?.prefix ?? ''}${body}${valueFormat?.suffix ?? ''}`;
}

export function getChartLevelValueFormat(
	series: { is_total?: boolean; value_format?: ValueFormat }[],
): ValueFormat | undefined {
	const formats = series.filter((item) => !item.is_total).map((item) => item.value_format);
	const firstFormat = formats[0];
	const allShareFormat = formats.every(
		(format) =>
			format?.d3_format === firstFormat?.d3_format &&
			format?.compact === firstFormat?.compact &&
			format?.prefix === firstFormat?.prefix &&
			format?.suffix === firstFormat?.suffix,
	);
	return allShareFormat ? firstFormat : undefined;
}

export function niceAxisMax(dataMax: number, tickCount = 5): number {
	if (dataMax <= 0) {
		return 0;
	}
	const roughStep = dataMax / (tickCount - 1);
	const magnitude = 10 ** Math.floor(Math.log10(roughStep));
	const normalized = roughStep / magnitude;
	const niceNormalized =
		normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
	const niceStep = niceNormalized * magnitude;
	return niceStep * Math.ceil(dataMax / niceStep);
}

export function toFiniteNumber(value: unknown): number | null {
	if (typeof value === 'number') {
		return Number.isFinite(value) ? value : null;
	}
	if (typeof value === 'string' && value.trim() !== '') {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : null;
	}
	return null;
}

export function getNumberSeparators(locale: string): { decimal: string; group: string } {
	try {
		const parts = new Intl.NumberFormat(locale).formatToParts(1234567.8);
		return {
			decimal: parts.find((part) => part.type === 'decimal')?.value ?? '.',
			group: parts.find((part) => part.type === 'group')?.value ?? ',',
		};
	} catch {
		return { decimal: '.', group: ',' };
	}
}

function getD3Locale(locale: string): FormatLocaleObject {
	let d3Locale = d3LocaleCache.get(locale);
	if (!d3Locale) {
		const { decimal, group } = getNumberSeparators(locale);
		d3Locale = formatLocale({ decimal, thousands: group, grouping: [3], currency: ['$', ''] });
		d3LocaleCache.set(locale, d3Locale);
	}
	return d3Locale;
}

function formatWithD3(value: number, valueFormat: ValueFormat | undefined, locale: string): string | null {
	if (!valueFormat?.d3_format) {
		return null;
	}
	try {
		const specifier = formatSpecifier(valueFormat.d3_format);
		const formatted = getD3Locale(locale).format(valueFormat.d3_format)(value);
		if (specifier.type !== 's' || valueFormat.compact === 'si') {
			return formatted;
		}
		return formatted.replace(/k$/, 'K').replace(/G$/, 'B');
	} catch {
		return null;
	}
}
