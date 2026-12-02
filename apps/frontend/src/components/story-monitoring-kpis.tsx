import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDownRight, ArrowUpRight, Pencil } from 'lucide-react';
import { useState } from 'react';
import type { StoryMonitoring, StoryMonitoringDay } from '@nao/backend/story-monitoring';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatChange, formatDuration, formatInteger, formatTokens, formatUsd } from '@/lib/monitoring-format';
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
				<Bars values={days.map((day) => day.costUsd)} threshold={dailyCostLimitUsd} />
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
				<Line values={durations.map((value) => (value ?? 0) / 1000)} />
			</SparkTile>
			<SparkTile
				label='Refreshes · 14d'
				value={formatInteger(runs)}
				detail={failed > 0 ? `${formatInteger(failed)} failed` : 'none failed'}
				delta={formatChange(runs, sumOf(previousDays, 'refreshes'))}
			>
				<Bars values={days.map((day) => day.refreshes)} failed={days.map((day) => day.failedRefreshes)} />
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
	delta,
	deltaBad,
	footer,
	children,
}: {
	label: string;
	value: string;
	detail: string;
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
			<div className='flex items-baseline gap-2'>
				<span className='text-xl font-semibold tabular-nums'>{value}</span>
				<span className='truncate text-xs text-muted-foreground'>{detail}</span>
			</div>
			<div className='h-8'>{children}</div>
			{footer && <div className='text-[11px] text-muted-foreground'>{footer}</div>}
		</div>
	);
}

export function Bars({ values, failed, threshold }: { values: number[]; failed?: number[]; threshold?: number }) {
	const max = Math.max(...values, threshold ?? 0, Number.EPSILON);
	return (
		<div className='relative flex h-full items-end gap-[2px]'>
			{threshold !== undefined && (
				<span
					className='absolute inset-x-0 border-t border-dashed border-destructive/60'
					style={{ bottom: `${(threshold / max) * 100}%` }}
				/>
			)}
			{values.map((value, index) => {
				const isOver = threshold !== undefined && value > threshold;
				const failedShare = failed && value > 0 ? failed[index] / value : 0;
				return (
					<span key={index} className='flex h-full flex-1 flex-col justify-end'>
						{failedShare > 0 && (
							<span
								className='w-full rounded-t-[1px] bg-destructive'
								style={{ height: `${Math.max(12, failedShare * 100)}%` }}
							/>
						)}
						<span
							className={cn('w-full rounded-[1px]', isOver ? 'bg-destructive/80' : 'bg-chart-1')}
							style={{ height: `${(value / max) * 100}%` }}
						/>
					</span>
				);
			})}
		</div>
	);
}

export function Line({ values }: { values: number[] }) {
	const max = Math.max(...values) + 2;
	const min = Math.min(...values) - 2;
	const points = values
		.map((value, index) => `${(index / (values.length - 1)) * 100},${100 - ((value - min) / (max - min)) * 100}`)
		.join(' ');
	return (
		<svg viewBox='0 0 100 100' preserveAspectRatio='none' className='size-full overflow-visible'>
			<polyline
				points={points}
				fill='none'
				stroke='var(--chart-1)'
				strokeWidth='2'
				vectorEffect='non-scaling-stroke'
			/>
		</svg>
	);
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
