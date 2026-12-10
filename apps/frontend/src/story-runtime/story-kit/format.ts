import { DEFAULT_CHART_NUMBER_LOCALE, formatChartValue, toFiniteNumber } from '@nao/shared/chart-values';
import type { displayChart } from '@nao/shared/tools';

let activeNumberLocale = DEFAULT_CHART_NUMBER_LOCALE;

/** Set once by the story host at boot; kept here so the app's own code can import this module without the host. */
export function setStoryNumberLocale(locale: string | undefined): void {
	activeNumberLocale = locale ?? DEFAULT_CHART_NUMBER_LOCALE;
}

export function getStoryNumberLocale(): string {
	return activeNumberLocale;
}

export type ValueFormat = 'number' | 'compact' | 'percent' | 'currency';

export interface FormatOptions {
	format?: ValueFormat;
	currency?: string;
	decimals?: number;
}

/** Also used as a Recharts `formatter`, which passes numerics through as strings when the driver returned them so. */
export function formatNumber(value: unknown, options: FormatOptions = {}): string {
	const number = toFiniteNumber(value);
	if (number === null) {
		return typeof value === 'string' && value !== '' ? value : '—';
	}
	return formatChartValue(number, toChartValueFormat(options), { locale: getStoryNumberLocale() });
}

/** Maps the kit's format shorthand onto the value format classic charts use, so both render numbers alike. */
export function toChartValueFormat({ format, currency = 'USD', decimals }: FormatOptions = {}):
	| displayChart.ValueFormat
	| undefined {
	if (format === undefined && decimals === undefined) {
		return undefined;
	}
	switch (format) {
		case 'compact':
			return { d3_format: '.3~s', compact: 'financial' };
		case 'percent':
			return { d3_format: `.${decimals ?? 1}~%` };
		case 'currency':
			return { d3_format: `,.${decimals ?? 0}f`, prefix: currencySymbol(currency) };
		default:
			return { d3_format: `,.${decimals ?? 2}~f` };
	}
}

function currencySymbol(currency: string): string {
	try {
		const parts = new Intl.NumberFormat(DEFAULT_CHART_NUMBER_LOCALE, { style: 'currency', currency }).formatToParts(
			0,
		);
		return parts.find((part) => part.type === 'currency')?.value ?? `${currency} `;
	} catch {
		return `${currency} `;
	}
}
