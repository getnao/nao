import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { type ChartConfig, ChartConfigProvider, ChartTooltipContent } from '../src/chart-tooltip';

type TooltipPayload = NonNullable<ComponentProps<typeof ChartTooltipContent>['payload']>;

const SEPARATOR_COLOR = 'var(--background, #ffffff)';

describe('ChartTooltipContent', () => {
	it.each([
		{ case: 'the configured series color', config: { older: { color: '#ddd6fe' } }, expected: '#ddd6fe' },
		{ case: 'the item color without a configured one', config: { older: {} }, expected: SEPARATOR_COLOR },
	])('paints the indicator with $case', ({ config, expected }) => {
		const markup = renderTooltip(config, [
			{ dataKey: 'older', name: 'older', value: 6, color: SEPARATOR_COLOR, payload: { name: 'A', older: 6 } },
		]);

		expect(indicatorColors(markup)).toEqual([expected]);
	});
});

describe('ChartTooltipContent number locale', () => {
	it.each([
		{ numberLocale: undefined, expected: '1,234,567.89' },
		{ numberLocale: 'fr-FR', expected: '1 234 567,89' },
		{ numberLocale: 'de-DE', expected: '1.234.567,89' },
	])('formats values for $numberLocale', ({ numberLocale, expected }) => {
		const markup = renderTooltip(
			{ revenue: { valueFormat: { d3_format: ',.2f' } } },
			[{ dataKey: 'revenue', name: 'revenue', value: 1234567.89, payload: { name: 'A', revenue: 1234567.89 } }],
			numberLocale,
		);

		expect(markup.replace(/\s/g, ' ')).toContain(expected);
	});

	it('localizes a numeric value that arrives as a string', () => {
		const markup = renderTooltip(
			{ revenue: { valueFormat: { d3_format: ',.2f' } } },
			[
				{
					dataKey: 'revenue',
					name: 'revenue',
					value: '1234567.89',
					payload: { name: 'A', revenue: '1234567.89' },
				},
			],
			'fr-FR',
		);

		expect(markup.replace(/\s/g, ' ')).toContain('1 234 567,89');
	});
});

describe('ChartTooltipContent percent shares', () => {
	it('computes shares from numeric strings', () => {
		const markup = renderTooltip(
			{ a: {}, b: {} },
			[
				{ dataKey: 'a', name: 'a', value: '25', payload: { name: 'A', a: '25' } },
				{ dataKey: 'b', name: 'b', value: '75', payload: { name: 'A', b: '75' } },
			],
			undefined,
			true,
		);

		expect(markup).toContain('25%');
		expect(markup).toContain('75%');
	});
});

function renderTooltip(config: ChartConfig, payload: TooltipPayload, numberLocale?: string, percent?: boolean): string {
	return renderToStaticMarkup(
		<ChartConfigProvider config={config}>
			<ChartTooltipContent active payload={payload} label='A' numberLocale={numberLocale} percent={percent} />
		</ChartConfigProvider>,
	);
}

function indicatorColors(markup: string): string[] {
	return [...markup.matchAll(/--color-bg:([^;"]+)/g)].map((match) => match[1].trim());
}
