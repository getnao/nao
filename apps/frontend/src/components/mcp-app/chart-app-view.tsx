import { countPlottedRows } from '@nao/shared/chart-series';
import { DEFAULT_CHAT_CHART_HEIGHT, isBuiltinChartType, usesDefaultChartAspect } from '@nao/shared/chart-types';
import { memo, useMemo } from 'react';

import { McpAppHeader } from './mcp-app-header';
import { OpenInNaoButton } from './open-in-nao-button';
import type { displayChart } from '@nao/shared/tools';
import type { ReactNode } from 'react';
import type { McpChartEmbedStoredConfig } from '@nao/shared';
import type { StoryThemePair } from '@nao/shared/story-theme';
import { sortByDateKey } from '@/lib/charts.utils';
import { ChartDisplay } from '@/components/tool-calls/display-chart';
import { StoryThemeProvider, useStoryThemeForCurrentMode } from '@/components/story-theme-provider';

interface ChartAppViewProps {
	config: McpChartEmbedStoredConfig;
	data: Record<string, unknown>[];
	theme?: StoryThemePair | null;
	naoUrl?: string;
}

export const ChartAppView = memo(function ChartAppView({ config, data, theme, naoUrl }: ChartAppViewProps) {
	const storyTheme = useStoryThemeForCurrentMode(theme);
	const chartData = useMemo(
		() => (config.xAxisType === 'date' ? sortByDateKey(data, config.xAxisKey) : data),
		[data, config.xAxisKey, config.xAxisType],
	);

	const series = useMemo(
		(): displayChart.SeriesConfig[] =>
			config.series.map((s, i) => ({
				data_key: s.data_key,
				color: s.color ?? `var(--chart-${(i % 5) + 1})`,
				label: s.label,
				is_total: s.is_total,
				series_type: s.series_type,
				y_axis: s.y_axis,
			})),
		[config.series],
	);

	const xAxisType = config.xAxisType === 'number' ? 'number' : ('category' as const);

	let body: ReactNode;
	if (!chartData.length) {
		body = (
			<div className='flex min-h-[10rem] items-center justify-center px-4 py-10 text-center text-sm text-muted-foreground'>
				Chart data unavailable.
			</div>
		);
	} else if (series.length === 0) {
		body = (
			<div className='flex min-h-[10rem] items-center justify-center px-4 py-10 text-center text-sm text-muted-foreground'>
				No series configured for this chart.
			</div>
		);
	} else if (!isBuiltinChartType(config.chartType)) {
		body = (
			<div className='flex min-h-[10rem] items-center justify-center px-4 py-10 text-center text-sm text-muted-foreground'>
				Custom charts are available in web chats only.
			</div>
		);
	} else {
		const rowCount = countPlottedRows(chartData, config.xAxisKey, config.breakdownKey);
		const usesAspectRatio = usesDefaultChartAspect({
			chartType: config.chartType,
			rowCount,
			requestedHeight: config.height,
			defaultHeight: DEFAULT_CHAT_CHART_HEIGHT,
		});
		body = (
			<div className={`min-h-[14rem] w-full ${usesAspectRatio ? 'aspect-3/2' : ''}`}>
				<ChartDisplay
					data={chartData}
					chartType={config.chartType}
					xAxisKey={config.xAxisKey}
					xAxisType={xAxisType}
					xAxisLabel={config.xAxisLabel}
					series={series}
					title={config.title}
					yAxisMin={config.yAxisMin}
					yAxisMax={config.yAxisMax}
					yAxisLabel={config.yAxisLabel}
					yAxisRightMin={config.yAxisRightMin}
					yAxisRightMax={config.yAxisRightMax}
					yAxisRightLabel={config.yAxisRightLabel}
					showLegend={config.showLegend}
					breakdownKey={config.breakdownKey}
					breakdownLimit={config.breakdownLimit}
					height={config.height}
					defaultHeight={DEFAULT_CHAT_CHART_HEIGHT}
				/>
			</div>
		);
	}

	return (
		<div className='flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden bg-background text-foreground'>
			<McpAppHeader title={config.title}>{naoUrl ? <OpenInNaoButton url={naoUrl} /> : null}</McpAppHeader>
			<StoryThemeProvider
				theme={storyTheme}
				className='flex min-h-0 flex-1 flex-col overflow-auto bg-background text-foreground'
			>
				<div className='mx-auto flex w-full min-w-0 max-w-5xl flex-col p-4 md:p-8'>{body}</div>
			</StoryThemeProvider>
		</div>
	);
});
