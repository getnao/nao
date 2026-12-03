import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { EyeOff, Loader2, Plug } from 'lucide-react';
import { useState } from 'react';
import type { StoriesMonitoring as StoriesMonitoringData } from '@nao/backend/story-monitoring';

import type { QuickFilter } from '@/components/monitoring/stories-data-grid';
import { MonitoringCallout } from '@/components/monitoring/monitoring-callout';
import { StoriesDataGrid } from '@/components/monitoring/stories-data-grid';
import { StoriesBulkActions, StoryAdminActions } from '@/components/monitoring/story-admin-actions';
import { Bars, dayTooltips, Line, SparkTile } from '@/components/story-monitoring-kpis';
import { StoryMonitoringDialog } from '@/components/story-monitoring-dialog';
import {
	formatChange,
	formatInteger,
	formatPercent,
	formatPointChange,
	formatUsd,
	shareOf,
} from '@/lib/monitoring-format';
import { trpc } from '@/main';

/** Admin tab: how stories are read, which ones fail, and which cost money for nobody. */
export function StoriesMonitoring() {
	const monitoring = useQuery(trpc.monitoring.getStories.queryOptions());
	const [quickFilters, setQuickFilters] = useState<QuickFilter[]>(
		new URLSearchParams(window.location.search).get('quick') === 'unread' ? ['unread'] : [],
	);
	const [openStoryId, setOpenStoryId] = useState<string | null>(null);

	if (!monitoring.data) {
		return (
			<div className='flex flex-1 items-center justify-center text-sm text-muted-foreground'>
				{monitoring.isError ? 'Could not load the stories.' : <Loader2 className='size-5 animate-spin' />}
			</div>
		);
	}
	const openStory = monitoring.data.stories.find((story) => story.id === openStoryId);
	return (
		<div className='flex min-h-0 flex-1 flex-col overflow-auto xl:overflow-hidden'>
			<div className='flex shrink-0 flex-col gap-3 px-4 py-4 md:px-8 md:py-6'>
				<StoriesKpis monitoring={monitoring.data} />
				<UnreadStoriesCallout monitoring={monitoring.data} onShow={() => setQuickFilters(['unread'])} />
			</div>
			<StoriesDataGrid
				stories={monitoring.data.stories}
				quickFilters={quickFilters}
				onQuickFiltersChange={setQuickFilters}
				onOpenStory={(story) => setOpenStoryId(story.id)}
				renderSelectionActions={(selected, clearSelection) => (
					<StoriesBulkActions stories={selected} onClear={clearSelection} />
				)}
			/>
			<McpHint />
			<StoryMonitoringDialog
				key={openStory?.id}
				open={!!openStory}
				onOpenChange={(open) => !open && setOpenStoryId(null)}
				storyId={openStory?.id}
				storyTitle={openStory?.title}
				headerActions={openStory && <StoryAdminActions story={openStory} />}
			/>
		</div>
	);
}

function StoriesKpis({ monitoring }: { monitoring: StoriesMonitoringData }) {
	const { kpis, daily, stories } = monitoring;
	const successRate = (refreshes: number, failed: number) => (refreshes > 0 ? 1 - failed / refreshes : 1);
	const currentSuccess = successRate(kpis.refreshes.current, kpis.failedRefreshes.current);
	const previousSuccess = successRate(kpis.refreshes.previous, kpis.failedRefreshes.previous);
	const costChange = formatChange(kpis.costUsd.current, kpis.costUsd.previous);
	const dayKeys = daily.map((day) => day.day);
	return (
		<div className='grid grid-cols-2 gap-2 md:grid-cols-4'>
			<SparkTile
				label='Story views · 14d'
				value={formatInteger(kpis.views.current)}
				detail={`${stories.filter((story) => story.views > 0).length} stories read of ${stories.length}`}
				delta={formatChange(kpis.views.current, kpis.views.previous)}
			>
				<Bars
					values={daily.map((day) => day.views)}
					tooltips={dayTooltips(dayKeys, (index) => `${formatInteger(daily[index].views)} views`)}
				/>
			</SparkTile>
			<SparkTile
				label='Readers · 14d'
				value={formatInteger(kpis.readers.current)}
				detail='distinct people'
				delta={formatChange(kpis.readers.current, kpis.readers.previous)}
			>
				<Line
					values={daily.map((day) => day.readers)}
					tooltips={dayTooltips(
						dayKeys,
						(index) =>
							`${formatInteger(daily[index].readers)} ${daily[index].readers === 1 ? 'reader' : 'readers'}`,
					)}
				/>
			</SparkTile>
			<SparkTile
				label='Refresh success'
				value={formatPercent(currentSuccess)}
				detail={`${formatInteger(kpis.failedRefreshes.current)} failed of ${formatInteger(kpis.refreshes.current)}`}
				delta={kpis.refreshes.previous > 0 ? formatPointChange(currentSuccess, previousSuccess) : null}
				deltaBad={currentSuccess < previousSuccess}
			>
				<Line
					values={daily.map((day) => successRate(day.refreshes, day.failedRefreshes) * 100)}
					tooltips={dayTooltips(dayKeys, (index) =>
						daily[index].refreshes === 0
							? 'no refreshes'
							: `${formatPercent(successRate(daily[index].refreshes, daily[index].failedRefreshes))} success`,
					)}
				/>
			</SparkTile>
			<SparkTile
				label='Story LLM cost · 14d'
				value={formatUsd(kpis.costUsd.current)}
				detail={`${stories.filter((story) => story.costPerDay > story.limit).length} stories over their limit`}
				delta={costChange}
				deltaBad={!!costChange && !costChange.startsWith('-')}
			>
				<Bars
					values={daily.map((day) => day.costUsd)}
					tooltips={dayTooltips(dayKeys, (index) => formatUsd(daily[index].costUsd))}
				/>
			</SparkTile>
		</div>
	);
}

/** Admins get the same list and bulk changes as tools of the nao MCP endpoint. */
function McpHint() {
	return (
		<p className='flex items-center gap-1.5 text-xs text-muted-foreground'>
			<Plug className='size-3.5 shrink-0' />
			<span>
				Admins can do this through the nao MCP too: ask your AI client which live stories nobody reads, then to
				archive them.{' '}
				<Link
					to='/settings/project/integrations'
					search={{ tab: 'nao-mcp' }}
					className='underline underline-offset-2 hover:text-foreground'
				>
					Set up nao MCP
				</Link>
			</span>
		</p>
	);
}

/** Live stories nobody opened in 14 days still refresh, and still cost. */
function UnreadStoriesCallout({ monitoring, onShow }: { monitoring: StoriesMonitoringData; onShow: () => void }) {
	const unread = monitoring.stories.filter((story) => story.status === 'live' && story.views === 0);
	if (unread.length === 0) {
		return null;
	}
	const cost = unread.reduce((total, story) => total + story.dailyCost.reduce((sum, value) => sum + value, 0), 0);
	const refreshes = unread.reduce((total, story) => total + story.refreshes, 0);
	return (
		<MonitoringCallout
			tone='warning'
			icon={EyeOff}
			title={`${unread.length} live ${unread.length === 1 ? 'story' : 'stories'} refreshed ${formatInteger(refreshes)} times with no reader`}
			detail={`${formatUsd(cost)} in 14 days, ${formatPercent(shareOf(cost, monitoring.kpis.costUsd.current))} of story LLM cost`}
			onShow={onShow}
		/>
	);
}
