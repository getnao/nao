import { chartSeriesCssVars } from '@nao/shared/story-theme';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';

import { trpc } from '@/main';

const STYLE_ID = 'nao-chart-series-palette';

export function ChartSeriesPalette() {
	const { data } = useQuery(trpc.storyTheme.getActive.queryOptions());
	const lightSeries = data?.theme?.light.charts.series;
	const darkSeries = data?.theme?.dark.charts.series;
	const paletteKey = lightSeries && darkSeries ? `${lightSeries.join()}|${darkSeries.join()}` : '';

	useEffect(() => {
		if (!lightSeries || !darkSeries) {
			removeChartSeriesPalette();
			return;
		}
		injectChartSeriesPalette(lightSeries, darkSeries);
		return removeChartSeriesPalette;
	}, [paletteKey, lightSeries, darkSeries]);

	return null;
}

function injectChartSeriesPalette(lightSeries: string[], darkSeries: string[]) {
	removeChartSeriesPalette();
	const style = document.createElement('style');
	style.id = STYLE_ID;
	style.textContent =
		toCssBlock(':root', chartSeriesCssVars(lightSeries)) +
		'\n' +
		toCssBlock('.dark', chartSeriesCssVars(darkSeries));
	document.head.appendChild(style);
}

function removeChartSeriesPalette() {
	document.getElementById(STYLE_ID)?.remove();
}

function toCssBlock(selector: string, vars: Record<string, string>): string {
	const body = Object.entries(vars)
		.map(([name, value]) => `  ${name}: ${value};`)
		.join('\n');
	return `${selector} {\n${body}\n}`;
}
