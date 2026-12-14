import { Eye, FileDown, GitFork, Star, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AUDIENCE_EVENT_TYPES } from '@nao/backend/asset-audience';
import type { AssetAudience, AudienceActivity, AudienceEventType } from '@nao/backend/asset-audience';
import type { AnalyticsAssetType } from '@nao/shared/types';

import { FilterMenu, FilterMenuSection, toggleFilterValue } from '@/components/filter-menu';
import { Bars, dayTooltips, SparkTile } from '@/components/story-monitoring-kpis';
import { Avatar } from '@/components/ui/avatar';
import { formatChange, formatInteger } from '@/lib/monitoring-format';
import { getTimeAgo } from '@/lib/time-ago';
import { cn } from '@/lib/utils';

const ANONYMOUS = 'Anonymous';

const TYPE_LABELS: Record<AudienceEventType, string> = {
	page_view: 'Views',
	download: 'Downloads',
	fork: 'Forks',
	favorite: 'Favorites',
	feedback: 'Feedback',
};

/** The 14-day figures of who reads the asset, then one list of what each person did. */
export function AssetAudienceView({ assetType, audience }: { assetType: AnalyticsAssetType; audience: AssetAudience }) {
	return (
		<div className='flex flex-col gap-4'>
			{assetType === 'story' ? (
				<StoryAudienceTiles audience={audience} />
			) : (
				<ChatAudienceTiles audience={audience} />
			)}
			<AudienceActivityList activity={audience.activity} />
		</div>
	);
}

function StoryAudienceTiles({ audience }: { audience: AssetAudience }) {
	const { totals, days, daily, activity } = audience;
	const favorites = activity.filter(isFavorited).length;
	const raters = activity.filter((row) => row.type === 'feedback');
	const negative = raters.filter((row) => row.vote === 'down').length;
	return (
		<div className='grid grid-cols-2 gap-2'>
			<ViewsTile audience={audience} />
			<DownloadsTile audience={audience} />
			<SparkTile
				label='Forks and favorites'
				value={formatInteger(totals.fork.current + favorites)}
				detail={countLabel(
					countPeople(activity, (row) => row.type === 'fork' || isFavorited(row)),
					'person',
					'people',
				)}
				delta={null}
			>
				<Bars
					values={daily.fork.map((forks, index) => forks + daily.favorite[index])}
					tooltips={dayTooltips(
						days,
						(index) =>
							`${countLabel(daily.fork[index], 'fork')}, ${countLabel(daily.favorite[index], 'favorite')}`,
					)}
				/>
			</SparkTile>
			<SparkTile
				label='Feedback · 14d'
				value={formatInteger(raters.length - negative)}
				detail='positive'
				secondary={{ value: formatInteger(negative), detail: 'negative' }}
				delta={null}
			>
				<Bars
					values={daily.feedback}
					tooltips={dayTooltips(days, (index) => countLabel(daily.feedback[index], 'feedback', 'feedback'))}
				/>
			</SparkTile>
		</div>
	);
}

function ChatAudienceTiles({ audience }: { audience: AssetAudience }) {
	const { totals, days, daily, activity } = audience;
	return (
		<div className='grid grid-cols-3 gap-2'>
			<ViewsTile audience={audience} />
			<DownloadsTile audience={audience} />
			<SparkTile
				label='Forks · 14d'
				value={formatInteger(totals.fork.current)}
				detail={countLabel(
					countPeople(activity, (row) => row.type === 'fork'),
					'person',
					'people',
				)}
				delta={formatChange(totals.fork.current, totals.fork.previous)}
			>
				<Bars
					values={daily.fork}
					tooltips={dayTooltips(days, (index) => countLabel(daily.fork[index], 'fork'))}
				/>
			</SparkTile>
		</div>
	);
}

function ViewsTile({ audience }: { audience: AssetAudience }) {
	const { page_view: views } = audience.totals;
	const { page_view } = audience.daily;
	return (
		<SparkTile
			label='Views · 14d'
			value={formatInteger(views.current)}
			detail={countLabel(
				countPeople(audience.activity, (row) => row.type === 'page_view'),
				'reader',
			)}
			delta={formatChange(views.current, views.previous)}
		>
			<Bars
				values={page_view}
				tooltips={dayTooltips(audience.days, (index) => countLabel(page_view[index], 'view'))}
			/>
		</SparkTile>
	);
}

function DownloadsTile({ audience }: { audience: AssetAudience }) {
	const { download: downloads } = audience.totals;
	const { download } = audience.daily;
	return (
		<SparkTile
			label='Downloads · 14d'
			value={formatInteger(downloads.current)}
			detail={countLabel(
				countPeople(audience.activity, (row) => row.type === 'download'),
				'person',
				'people',
			)}
			delta={formatChange(downloads.current, downloads.previous)}
		>
			<Bars
				values={download}
				tooltips={dayTooltips(audience.days, (index) => countLabel(download[index], 'download'))}
			/>
		</SparkTile>
	);
}

function AudienceActivityList({ activity }: { activity: AudienceActivity[] }) {
	const [types, setTypes] = useState<AudienceEventType[]>([]);
	const [people, setPeople] = useState<string[]>([]);
	const typeCounts = useMemo(() => sumCountsBy(activity, (row) => row.type), [activity]);
	const personCounts = useMemo(() => sumCountsBy(activity, personOf), [activity]);
	const shown = activity.filter(
		(row) =>
			(types.length === 0 || types.includes(row.type)) && (people.length === 0 || people.includes(personOf(row))),
	);

	return (
		<section className='flex flex-col gap-1'>
			<div className='flex items-center justify-between'>
				<h3 className='text-sm font-medium'>Activity</h3>
				<FilterMenu
					hasActiveFilters={types.length > 0 || people.length > 0}
					onClear={() => {
						setTypes([]);
						setPeople([]);
					}}
				>
					<FilterMenuSection
						label='Type'
						options={AUDIENCE_EVENT_TYPES.filter((type) => typeCounts.has(type)).map((type) => ({
							key: type,
							label: TYPE_LABELS[type],
							count: typeCounts.get(type),
						}))}
						selected={types}
						onToggle={(type) => setTypes(toggleFilterValue(types, type))}
					/>
					<FilterMenuSection
						separated
						label='People'
						options={[...personCounts]
							.sort(([left], [right]) => left.localeCompare(right))
							.map(([person, count]) => ({ key: person, label: person, count }))}
						selected={people}
						onToggle={(person) => setPeople(toggleFilterValue(people, person))}
					/>
				</FilterMenu>
			</div>
			{shown.length === 0 ? (
				<p className='py-6 text-center text-xs text-muted-foreground'>
					{activity.length === 0 ? 'No activity in the last 14 days.' : 'No activity matches these filters.'}
				</p>
			) : (
				<ul className='divide-y divide-border'>
					{shown.map((row, index) => (
						<ActivityRow key={`${row.type}:${personOf(row)}:${index}`} row={row} />
					))}
				</ul>
			)}
		</section>
	);
}

function ActivityRow({ row }: { row: AudienceActivity }) {
	return (
		<li className='flex flex-col gap-1 py-2 text-xs'>
			<div className='flex items-center gap-2'>
				<Avatar username={personOf(row)} size='sm' className='shrink-0 text-[10px]' />
				<ActivityIcon row={row} />
				<span className='truncate font-medium'>{personOf(row)}</span>
				<span className='min-w-0 flex-1 truncate text-muted-foreground'>{describeActivity(row)}</span>
				<span className='shrink-0 text-muted-foreground'>{getTimeAgo(row.lastAt.getTime()).humanReadable}</span>
			</div>
			{row.explanation && (
				<p className='ml-8 whitespace-pre-wrap break-words text-muted-foreground'>{row.explanation}</p>
			)}
		</li>
	);
}

function ActivityIcon({ row }: { row: AudienceActivity }) {
	const className = 'size-3.5 shrink-0 text-muted-foreground';
	switch (row.type) {
		case 'page_view':
			return <Eye className={className} />;
		case 'download':
			return <FileDown className={className} />;
		case 'fork':
			return <GitFork className={className} />;
		case 'favorite':
			return <Star className={cn(className, row.favorited && 'fill-current')} />;
		case 'feedback':
			return row.vote === 'down' ? (
				<ThumbsDown className={cn(className, 'text-destructive')} />
			) : (
				<ThumbsUp className={className} />
			);
	}
}

function describeActivity(row: AudienceActivity): string {
	switch (row.type) {
		case 'page_view':
			if (row.durationMs != null && row.durationMs > 0) {
				return `viewed for ${formatViewDuration(row.durationMs)}`;
			}
			return row.count === 1 ? 'viewed' : `viewed ${row.count} times`;
		case 'download':
			return row.count === 1 ? 'downloaded' : `downloaded ${row.count} times`;
		case 'fork':
			return row.count === 1 ? 'forked' : `forked ${row.count} times`;
		case 'favorite':
			return row.favorited ? 'added to favorites' : 'removed from favorites';
		case 'feedback':
			return row.vote === 'down' ? 'negative feedback' : 'positive feedback';
	}
}

function personOf(row: AudienceActivity): string {
	return row.actorName ?? ANONYMOUS;
}

/** Logged-in people, counted by account, so two readers with the same name still count as two. */
function countPeople(activity: AudienceActivity[], matches: (row: AudienceActivity) => boolean): number {
	const ids = activity.filter((row) => row.actorUserId !== null && matches(row)).map((row) => row.actorUserId);
	return new Set(ids).size;
}

function isFavorited(row: AudienceActivity): boolean {
	return row.type === 'favorite' && row.favorited === true;
}

function sumCountsBy<TKey>(activity: AudienceActivity[], keyOf: (row: AudienceActivity) => TKey): Map<TKey, number> {
	const counts = new Map<TKey, number>();
	for (const row of activity) {
		counts.set(keyOf(row), (counts.get(keyOf(row)) ?? 0) + countOf(row));
	}
	return counts;
}

/** A favorite or a feedback row holds the person's latest vote, so it counts once however often they changed it. */
function countOf(row: AudienceActivity): number {
	return row.type === 'favorite' || row.type === 'feedback' ? 1 : row.count;
}

function countLabel(count: number, singular: string, plural = `${singular}s`): string {
	return `${formatInteger(count)} ${count === 1 ? singular : plural}`;
}

function formatViewDuration(ms: number): string {
	const totalSeconds = Math.floor(ms / 1_000);
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	if (minutes === 0) {
		return `${seconds}s`;
	}
	if (seconds === 0) {
		return `${minutes}m`;
	}
	return `${minutes}m ${seconds}s`;
}
