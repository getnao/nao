import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDownRight, ArrowUpRight, Pencil } from 'lucide-react';
import { Fragment, useState } from 'react';
import type { StoryMonitoring, StoryMonitoringDay } from '@nao/backend/story-monitoring';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SimpleTooltip, TooltipProvider } from '@/components/ui/tooltip';
import {
	formatBucketLabel,
	formatChange,
	formatDuration,
	formatInteger,
	formatTokens,
	formatUsd,
} from '@/lib/monitoring-format';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

/** Each tile carries its own 14-day trend, so a jump in cost or refreshes shows without a chart. */
export function StoryMonitoringKpis({ storyId, monitoring }: { storyId: string; monitoring: StoryMonitoring }) {
	const { days, previousDays, dailyCostLimitUsd } = monitoring;
	const cost = sumOf(days, 'costUsd');
	const runs = sumOf(days, 'refreshes');
	const failed = sumOf(days, 'failedRefreshes');
	const durations = days.map((day) => day.durationP50Ms);
	const duration = medianOf(durations);
	const previousDuration = medianOf(previousDays.map((day) => day.durationP50Ms));
	const costChange = formatChange(cost, sumOf(previousDays, 'costUsd'));
	const dayKeys = days.map((day) => day.day);
	return (
		<div className='grid grid-cols-3 gap-2'>
			<SparkTile
				label='LLM cost · 14d'
				value={formatUsd(cost)}
				detail={`${formatTokens(sumOf(days, 'tokens'))} tokens`}
				delta={costChange}
				deltaBad={!!costChange && !costChange.startsWith('-')}
				footer={<CostLimitEditor storyId={storyId} limitUsd={dailyCostLimitUsd} />}
			>
				<Bars
					values={days.map((day) => day.costUsd)}
					threshold={dailyCostLimitUsd}
					tooltips={dayTooltips(dayKeys, (index) => formatUsd(days[index].costUsd))}
				/>
			</SparkTile>
			<SparkTile
				label='Median duration'
				value={formatDuration(duration)}
				detail='per run'
				delta={
					duration !== null && previousDuration !== null
						? formatSecondsChange(duration - previousDuration)
						: null
				}
			>
				<Line
					values={durations.map((value) => (value ?? 0) / 1000)}
					tooltips={dayTooltips(dayKeys, (index) =>
						durations[index] === null ? 'no refreshes' : `${formatDuration(durations[index])} per run`,
					)}
				/>
			</SparkTile>
			<SparkTile
				label='Refreshes · 14d'
				value={formatInteger(runs)}
				detail={failed > 0 ? `${formatInteger(failed)} failed` : 'none failed'}
				delta={formatChange(runs, sumOf(previousDays, 'refreshes'))}
			>
				<Bars
					values={days.map((day) => day.refreshes)}
					failed={days.map((day) => day.failedRefreshes)}
					tooltips={dayTooltips(dayKeys, (index) => describeRefreshes(days[index]))}
				/>
			</SparkTile>
		</div>
	);
}

/** The daily cost that sends the owner an alert; empty goes back to the default. */
function CostLimitEditor({ storyId, limitUsd }: { storyId: string; limitUsd: number }) {
	const queryClient = useQueryClient();
	const setLimit = useMutation(
		trpc.monitoring.setStoryCostLimit.mutationOptions({
			onSuccess: () =>
				queryClient.invalidateQueries({ queryKey: trpc.monitoring.getStory.queryKey({ storyId }) }),
		}),
	);
	return (
		<CostLimitPopover
			title='Alert me when this story costs more than'
			limitUsd={limitUsd}
			onSave={(nextLimitUsd) => setLimit.mutateAsync({ storyId, limitUsd: nextLimitUsd })}
		>
			<button type='button' className='flex items-center gap-1 hover:text-foreground'>
				<span className='w-3 border-t border-dashed border-destructive/60' />
				alert at {formatUsd(limitUsd)}/day
				<Pencil className='size-2.5' />
			</button>
		</CostLimitPopover>
	);
}

/** Closes once the limit is saved; `children` is the button that opens it. */
export function CostLimitPopover({
	title,
	limitUsd,
	onSave,
	children,
}: {
	title: string;
	limitUsd?: number;
	onSave: (limitUsd: number | null) => Promise<unknown>;
	children: ReactNode;
}) {
	const initialDraft = limitUsd === undefined ? '' : String(limitUsd);
	const [isOpen, setIsOpen] = useState(false);
	const [isSaving, setIsSaving] = useState(false);
	const [draft, setDraft] = useState(initialDraft);
	const parsed = draft.trim() === '' ? null : Number(draft);
	const isValid = parsed === null || (Number.isFinite(parsed) && parsed > 0);
	const save = async () => {
		setIsSaving(true);
		const isSaved = await onSave(parsed).then(
			() => true,
			() => false,
		);
		setIsSaving(false);
		setIsOpen(!isSaved);
	};
	return (
		<Popover
			open={isOpen}
			onOpenChange={(open) => {
				setIsOpen(open);
				setDraft(initialDraft);
			}}
		>
			<PopoverTrigger asChild>{children}</PopoverTrigger>
			<PopoverContent align='start' className='flex w-60 flex-col gap-2 text-xs'>
				<span className='font-medium'>{title}</span>
				<form
					className='flex items-center gap-2'
					onSubmit={(event) => {
						event.preventDefault();
						if (isValid) {
							void save();
						}
					}}
				>
					<span className='text-muted-foreground'>$</span>
					<Input
						type='number'
						min='0.01'
						step='0.01'
						value={draft}
						onChange={(event) => setDraft(event.target.value)}
						className='h-8'
						autoFocus
					/>
					<span className='shrink-0 text-muted-foreground'>/ day</span>
					<Button type='submit' size='sm' disabled={!isValid || isSaving}>
						Save
					</Button>
				</form>
				<span className='text-muted-foreground'>Leave empty for the default limit.</span>
			</PopoverContent>
		</Popover>
	);
}

export function SparkTile({
	label,
	value,
	detail,
	secondary,
	delta,
	deltaBad,
	footer,
	children,
}: {
	label: string;
	value: string;
	detail: ReactNode;
	secondary?: { value: string; detail: ReactNode };
	delta: string | null;
	deltaBad?: boolean;
	footer?: ReactNode;
	children: ReactNode;
}) {
	const DeltaIcon = delta?.startsWith('-') ? ArrowDownRight : ArrowUpRight;
	return (
		<div className='flex min-w-0 flex-col gap-2 rounded-xl border p-3'>
			<div className='flex items-center justify-between gap-2 text-xs text-muted-foreground'>
				<span className='truncate'>{label}</span>
				{delta && (
					<span className={cn('flex items-center gap-0.5 tabular-nums', deltaBad && 'text-destructive')}>
						<DeltaIcon className='size-3' />
						{delta}
					</span>
				)}
			</div>
			<div className='flex min-w-0 items-baseline gap-4'>
				<TileFigure value={value} detail={detail} />
				{secondary && (
					<>
						<span className='text-muted-foreground'>·</span>{' '}
						<TileFigure value={secondary.value} detail={secondary.detail} />
					</>
				)}
			</div>
			<div className='h-8'>{children}</div>
			{footer && <div className='text-[11px] text-muted-foreground'>{footer}</div>}
		</div>
	);
}

function TileFigure({ value, detail }: { value: string; detail: ReactNode }) {
	return (
		<div className='flex min-w-0 items-baseline gap-2'>
			<span className='text-xl font-semibold tabular-nums'>{value}</span>
			<span className='truncate text-xs text-muted-foreground'>{detail}</span>
		</div>
	);
}

/** One bar per day; empty days keep a faint mark so the strip reads as a timeline, and a tiny value still shows a bar. */
export function Bars({
	values,
	failed,
	threshold,
	tooltips,
}: {
	values: number[];
	failed?: number[];
	threshold?: number;
	tooltips?: string[];
}) {
	const max = Math.max(...values, threshold ?? 0, Number.EPSILON);
	return (
		<ChartTooltips>
			<div className='relative flex h-full items-end'>
				{threshold !== undefined && (
					<span
						className='absolute inset-x-0 border-t border-dashed border-destructive/60'
						style={{ bottom: `${(threshold / max) * 100}%` }}
					/>
				)}
				{values.map((value, index) => {
					const isOver = threshold !== undefined && value > threshold;
					const failedShare = failed && value > 0 ? failed[index] / value : 0;
					const bar = (
						<span
							className={cn(
								'flex h-full flex-1 justify-center rounded-[2px] px-0.5',
								tooltips?.[index] && 'hover:bg-muted',
							)}
						>
							<span className='flex h-full w-full max-w-3 flex-col justify-end'>
								{failedShare > 0 && (
									<span
										className='w-full rounded-t-[1px] bg-destructive'
										style={{ height: `${Math.max(12, failedShare * 100)}%` }}
									/>
								)}
								{value > 0 ? (
									<span
										className={cn(
											'w-full rounded-[1px]',
											isOver ? 'bg-destructive/80' : 'bg-chart-1',
										)}
										style={{ height: `${Math.max(12, (value / max) * 100)}%` }}
									/>
								) : (
									<span className='h-0.5 w-full rounded-[1px] bg-muted-foreground/20' />
								)}
							</span>
						</span>
					);
					return tooltips?.[index] ? (
						<SimpleTooltip key={index} content={tooltips[index]}>
							{bar}
						</SimpleTooltip>
					) : (
						<Fragment key={index}>{bar}</Fragment>
					);
				})}
			</div>
		</ChartTooltips>
	);
}

/** "Nov 29 · 3 refreshes" for each day of a bar strip. */
export function dayTooltips(days: string[], describe: (index: number) => string): string[] {
	return days.map((day, index) => `${formatBucketLabel(day, '7d')} · ${describe(index)}`);
}

/** Each point sits in the middle of its day's slot, so hovering the slot marks the point of that day. */
export function Line({ values, tooltips }: { values: number[]; tooltips?: string[] }) {
	const max = Math.max(...values) + 2;
	const min = Math.min(...values) - 2;
	const heights = values.map((value) => 100 - ((value - min) / (max - min)) * 100);
	const points = heights.map((height, index) => `${((index + 0.5) / values.length) * 100},${height}`).join(' ');
	return (
		<div className='relative h-full'>
			<svg viewBox='0 0 100 100' preserveAspectRatio='none' className='size-full overflow-visible'>
				<polyline
					points={points}
					fill='none'
					stroke='var(--chart-1)'
					strokeWidth='2'
					vectorEffect='non-scaling-stroke'
				/>
			</svg>
			{tooltips && (
				<ChartTooltips>
					<div className='absolute inset-0 flex'>
						{tooltips.map((tooltip, index) => (
							<SimpleTooltip key={index} content={tooltip}>
								<span className='group relative h-full flex-1'>
									<span
										className='absolute left-1/2 size-2 -translate-1/2 rounded-full bg-chart-1 opacity-0 ring-2 ring-background group-hover:opacity-100'
										style={{ top: `${heights[index]}%` }}
									/>
								</span>
							</SimpleTooltip>
						))}
					</div>
				</ChartTooltips>
			)}
		</div>
	);
}

/** Days sit a few pixels apart, so a day's tooltip must close as soon as the cursor leaves it, even toward the tooltip. */
function ChartTooltips({ children }: { children: ReactNode }) {
	return (
		<TooltipProvider delayDuration={0} disableHoverableContent>
			{children}
		</TooltipProvider>
	);
}

function describeRefreshes(day: StoryMonitoringDay): string {
	const runs = `${day.refreshes} ${day.refreshes === 1 ? 'refresh' : 'refreshes'}`;
	return day.failedRefreshes > 0 ? `${runs}, ${day.failedRefreshes} failed` : runs;
}

function sumOf(days: StoryMonitoringDay[], key: 'costUsd' | 'tokens' | 'refreshes' | 'failedRefreshes'): number {
	return days.reduce((total, day) => total + day[key], 0);
}

function medianOf(values: (number | null)[]): number | null {
	const known = values.filter((value): value is number => value !== null).sort((a, b) => a - b);
	return known.length > 0 ? known[Math.floor(known.length / 2)] : null;
}

function formatSecondsChange(milliseconds: number): string {
	const seconds = Math.round(milliseconds / 1000);
	return `${seconds >= 0 ? '+' : ''}${seconds}s`;
}
