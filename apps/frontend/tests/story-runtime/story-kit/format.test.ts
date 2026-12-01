import { afterEach, describe, expect, it } from 'vitest';

import { formatNumber, setStoryNumberLocale } from '@/story-runtime/story-kit/format';

const normalizeSpaces = (text: string) => text.replace(/\s/g, ' ');

describe('story-kit formatNumber', () => {
	afterEach(() => {
		setStoryNumberLocale(undefined);
	});

	it.each([
		{ locale: 'en-US', options: {}, value: 1234567.891, expected: '1,234,567.891' },
		{ locale: 'fr-FR', options: {}, value: 1234567.891, expected: '1 234 567,891' },
		{ locale: 'de-DE', options: {}, value: 1234567.891, expected: '1.234.567,891' },
		{ locale: 'fr-FR', options: { format: 'compact' as const }, value: 1500000, expected: '1,5M' },
		{ locale: 'fr-FR', options: { format: 'percent' as const }, value: 0.256, expected: '25,6%' },
		{
			locale: 'fr-FR',
			options: { format: 'currency' as const, currency: 'EUR' },
			value: 1234.5,
			expected: '€1 235',
		},
	])('formats $value as $expected in $locale with $options', ({ locale, options, value, expected }) => {
		setStoryNumberLocale(locale);

		expect(normalizeSpaces(formatNumber(value, options))).toBe(expected);
	});

	it('keeps non-numeric values untouched', () => {
		setStoryNumberLocale('fr-FR');

		expect(formatNumber('n/a')).toBe('n/a');
		expect(formatNumber(null)).toBe('—');
	});
});
