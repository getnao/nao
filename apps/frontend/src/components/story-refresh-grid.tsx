import { useMemo, useState } from 'react';
import type { StoryMonitoring, StoryRefreshRun, StoryRefreshStep } from '@nao/backend/story-monitoring';

import { formatDuration, formatTokens, formatUsd } from '@/lib/monitoring-format';
import { cn } from '@/lib/utils';

type Refresh = StoryMonitoring['refresh'];
type RunStatus = 'ok' | 'failed' | 'missed' | 'running';

interface Run extends Omit<StoryRefreshRun, 'status'> {
	status: RunStatus;
}

interface Cell {
	key: string;
	start: Date;
	end: number;
	runs: Run[];
	isFuture: boolean;
	isNext?: boolean;
}

interface GridLayout {
	columnLabels: string[];
	rowLabel: (start: Date, rowIndex: number) => string;
	buildRows: (runs: Run[], now: Date) => Cell[][];
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const FIVE_MINUTES = 5 * MINUTE;
const LATEST_RUNS = 72;

const STATUS_BY_ACTIVITY: Record<StoryRefreshRun['status'], RunStatus> = {
	completed: 'ok',
	failed: 'failed',
	cancelled: 'failed',
	running: 'running',
	missed: 'missed',
};

/** One square is one run; the window shrinks as the schedule gets denser, so the grid stays around 300 squares. */
const LAYOUTS: Record<'dense' | 'hourly', GridLayout> = {
	dense: {
		columnLabels: Array.from({ length: 12 }, (_, slot) =>
			slot % 3 === 0 ? `:${String(slot * 5).padStart(2, '0')}` : '',
		),
		rowLabel: (start, rowIndex) =>
			rowIndex === 0 || start.getHours() === 0 ? `${dayLabel(start)} ${hourLabel(start)}` : hourLabel(start),
		buildRows: (runs, now) => {
			const firstHour = new Date(now);
			firstHour.setMinutes(0, 0, 0);
			firstHour.setHours(firstHour.getHours() - 23);
			return Array.from({ length: 24 }, (_hour, hourIndex) =>
				Array.from({ length: 12 }, (_slot, slot) =>
					makeCell(
						new Date(firstHour.getTime() + hourIndex * HOUR + slot * FIVE_MINUTES),
						FIVE_MINUTES,
						runs,
						now,
					),
				),
			);
		},
	},
	hourly: {
		columnLabels: Array.from({ length: 24 }, (_, hour) => (hour % 6 === 0 ? String(hour) : '')),
		rowLabel: (start) => dayLabel(start),
		buildRows: (runs, now) => {
			const firstDay = startOfDay(new Date(now.getTime() - 13 * DAY));
			return Array.from({ length: 14 }, (_day, dayIndex) =>
				Array.from({ length: 24 }, (_hour, hour) => {
					const start = new Date(firstDay);
					start.setDate(start.getDate() + dayIndex);
					start.setHours(hour);
					return makeCell(start, HOUR, runs, now);
				}),
			);
		},
	},
};

/** Run history of a story: a grid of squares for dense schedules, one bar per run for sparse ones. */
export function StoryRefreshGrid({ refresh }: { refresh: Refresh }) {
	const runs = useMemo(() => refresh.runs.map(toRun), [refresh.runs]);
	const subtitle = [
		refresh.scheduleDescription ?? (refresh.cron ? refresh.cron : 'manual refreshes only'),
		`${runs.filter((run) => run.status !== 'missed').length} runs`,
		describeWindow(refresh.windowStart),
	].join(' · ');

	if (runs.length === 0) {
		return (
			<section className='flex flex-col gap-3 rounded-xl border p-4'>
				<RunHistoryHeader subtitle={subtitle} />
				<p className='py-6 text-center text-xs text-muted-foreground'>No refresh in this window yet.</p>
			</section>
		);
	}
	if (refresh.runsPerDay > 4) {
		return (
			<StoryRefreshSquares
				runs={runs}
				nextAt={refresh.nextAt}
				subtitle={subtitle}
				layout={LAYOUTS[refresh.runsPerDay > 24 ? 'dense' : 'hourly']}
			/>
		);
	}
	return (
		<StoryRefreshStrip
			runs={runs}
			nextAt={refresh.nextAt}
			subtitle={subtitle}
			labelsMondays={refresh.runsPerDay <= 1.5}
		/>
	);
}

/** Sparse schedules: one duration bar per run; the steps of a run show in its detail. */
function StoryRefreshStrip({
	runs,
	nextAt,
	subtitle,
	labelsMondays,
}: {
	runs: Run[];
	nextAt: Date | null;
	subtitle: string;
	labelsMondays: boolean;
}) {
	const [selectedIndex, setSelectedIndex] = useState(latestFailureIndex(runs));
	const maxDuration = Math.max(...runs.map((run) => run.durationMs ?? 0), 1);
	const selected = runs[Math.min(selectedIndex, runs.length - 1)];

	return (
		<section className='flex flex-col gap-3 rounded-xl border p-3'>
			<RunHistoryHeader subtitle={subtitle} />
			<div className='grid grid-cols-1 gap-y-px'>
				<TreeColumns>
					{runs.map((run, index) => (
						<button
							key={run.id}
							type='button'
							onClick={() => setSelectedIndex(index)}
							title={`${formatShort(run.startedAt)} · ${run.status}${run.trigger === 'manual' ? ' · manual' : ''}`}
							className={cn(
								'flex h-12 items-end rounded-[2px]',
								index === selectedIndex && 'outline outline-2 outline-offset-1 outline-foreground',
							)}
						>
							<RunBar run={run} maxDuration={maxDuration} minPercent={10} />
						</button>
					))}
					{nextAt && <NextBar className='h-12' />}
				</TreeColumns>
				<TreeColumns>
					{runs.map((run, index) => {
						const tick = stripTick(runs, index, labelsMondays);
						return (
							<span key={run.id} className='relative h-5'>
								{run.trigger === 'manual' && (
									<ManualMark className='absolute top-0 left-1/2 -translate-x-1/2' />
								)}
								{tick && (
									<span className='absolute top-1.5 left-0 whitespace-nowrap text-[9px] text-muted-foreground tabular-nums'>
										{tick}
									</span>
								)}
							</span>
						);
					})}
					{nextAt && <span />}
				</TreeColumns>
			</div>
			<RunStepsDetail run={selected} />
		</section>
	);
}

function StoryRefreshSquares({
	runs,
	nextAt,
	subtitle,
	layout,
}: {
	runs: Run[];
	nextAt: Date | null;
	subtitle: string;
	layout: GridLayout;
}) {
	const rows = useMemo(() => markNextRun(layout.buildRows(runs, new Date()), nextAt), [runs, layout, nextAt]);
	const defaultCell = rows
		.flat()
		.filter((cell) => cell.runs.some((run) => run.status === 'failed'))
		.sort((left, right) => right.start.getTime() - left.start.getTime())[0];
	const [selectedKey, setSelectedKey] = useState<string | undefined>(defaultCell?.key);
	const selected = rows.flat().find((cell) => cell.key === selectedKey);

	return (
		<section className='flex flex-col gap-4 rounded-xl border p-4'>
			<RunHistoryHeader subtitle={subtitle} />
			<LatestRunsStrip runs={runs.slice(-LATEST_RUNS)} nextAt={nextAt} />
			<div className='flex flex-wrap gap-6'>
				<div className='flex flex-col gap-[3px]'>
					<div className='flex items-center gap-[3px]'>
						<span className='w-16 shrink-0' />
						{layout.columnLabels.map((label, index) => (
							<span
								key={index}
								className='w-3.5 shrink-0 text-center text-[9px] text-muted-foreground tabular-nums'
							>
								{label}
							</span>
						))}
					</div>
					{rows.map((row, rowIndex) => (
						<div key={row[0].key} className='flex items-center gap-[3px]'>
							<span className='w-16 shrink-0 text-[10px] text-muted-foreground tabular-nums'>
								{layout.rowLabel(row[0].start, rowIndex)}
							</span>
							{row.map((cell) => (
								<GridCell
									key={cell.key}
									cell={cell}
									isSelected={cell.key === selectedKey}
									onSelect={() => setSelectedKey(cell.key)}
								/>
							))}
						</div>
					))}
				</div>
				<div className='min-w-56 flex-1'>
					{selected?.runs.length === 1 ? (
						<RunStepsDetail run={selected.runs[0]} />
					) : (
						<CellDetail cell={selected} />
					)}
				</div>
			</div>
		</section>
	);
}

function RunHistoryHeader({ subtitle }: { subtitle: string }) {
	return (
		<header className='flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2'>
			<h3 className='text-sm font-semibold'>
				Run history
				<span className='ml-2 text-xs font-normal text-muted-foreground'>{subtitle}</span>
			</h3>
			<Legend />
		</header>
	);
}

function LatestRunsStrip({ runs, nextAt }: { runs: Run[]; nextAt: Date | null }) {
	const maxDuration = Math.max(...runs.map((run) => run.durationMs ?? 0), 1);
	return (
		<div className='flex flex-col gap-1'>
			<span className='text-[11px] text-muted-foreground'>Last {runs.length} runs · bar height is duration</span>
			<div className='flex h-12 items-end gap-[2px]'>
				{runs.map((run) => (
					<span
						key={run.id}
						title={`${formatShort(run.startedAt)} · ${run.status}`}
						className='relative flex h-full flex-1 flex-col justify-end gap-[2px]'
					>
						<RunBar run={run} maxDuration={maxDuration} minPercent={8} />
						<span className='mx-auto flex h-1.5 items-start'>
							{run.trigger === 'manual' && <ManualMark />}
						</span>
					</span>
				))}
				{nextAt && (
					<div className='flex h-full flex-1 flex-col justify-end gap-[2px]'>
						<NextBar className='h-full' />
						<span className='mx-auto size-1' />
					</div>
				)}
			</div>
			<div className='flex justify-between text-[10px] text-muted-foreground tabular-nums'>
				<span>{formatShort(runs[0].startedAt)}</span>
				<span>
					last {formatShort(runs[runs.length - 1].startedAt)}
					{nextAt && <span className='text-primary'> · next {formatShort(nextAt)}</span>}
				</span>
			</div>
		</div>
	);
}

function RunBar({ run, maxDuration, minPercent }: { run: Run; maxDuration: number; minPercent: number }) {
	const height =
		run.status === 'missed' || run.status === 'running'
			? '100%'
			: `${Math.max(minPercent, ((run.durationMs ?? 0) / maxDuration) * 100)}%`;
	return <span className={cn('w-full rounded-[2px]', BAR_CLASSES[run.status])} style={{ height }} />;
}

function NextBar({ className }: { className: string }) {
	return (
		<span className={cn('flex items-end', className)}>
			<span className='h-1/2 w-full rounded-[2px] border border-dashed border-primary' />
		</span>
	);
}

/** A small caret under a run's column marks a refresh someone triggered by hand. */
function ManualMark({ className }: { className?: string }) {
	return (
		<span
			aria-label='Manual refresh'
			className={cn(
				'block size-0 border-x-[3px] border-b-[4px] border-x-transparent border-b-foreground',
				className,
			)}
		/>
	);
}

function TreeColumns({ children }: { children: React.ReactNode }) {
	return <div className='grid grid-flow-col auto-cols-fr gap-px'>{children}</div>;
}

/** One line per step; only the first failed step adds its error under it. */
function RunStepsDetail({ run }: { run: Run }) {
	const failedStep = run.steps.find((step) => step.status === 'failed');
	const error = failedStep?.error ?? (run.status === 'failed' ? run.error : null);
	return (
		<div className='flex flex-col gap-1.5 rounded-lg bg-muted/40 px-3 py-2 text-xs'>
			<span>
				<span className='font-medium'>{formatShort(run.startedAt)}</span> <RunFacts run={run} />
			</span>
			{run.steps.length > 0 && (
				<ul className='flex flex-wrap gap-x-4 gap-y-1'>
					{run.steps.map((step) => (
						<li key={step.id} className='flex items-center gap-1.5'>
							<span
								className={cn(
									'size-2 shrink-0 rounded-[1px]',
									step.status === 'failed' ? 'bg-destructive' : BAR_CLASSES.ok,
								)}
							/>
							<span className={cn(step.kind === 'query' && 'font-mono text-[11px]')}>
								{step.kind === 'narrative' ? 'Narrative rewrite' : step.id}
							</span>
							<span className='text-muted-foreground'>{describeStep(step)}</span>
						</li>
					))}
				</ul>
			)}
			{error && (
				<code className='rounded-md bg-destructive/10 px-2 py-1 whitespace-pre-wrap text-destructive'>
					{error}
				</code>
			)}
		</div>
	);
}

function CellDetail({ cell }: { cell?: Cell }) {
	if (!cell || cell.runs.length === 0) {
		return null;
	}
	const failed = cell.runs.filter((run) => run.status === 'failed');
	const missed = cell.runs.filter((run) => run.status === 'missed');
	const durations = cell.runs
		.flatMap((run) => (run.durationMs === null ? [] : [run.durationMs]))
		.sort((a, b) => a - b);
	const median = durations[Math.floor(durations.length / 2)];
	const cost = cell.runs.reduce((total, run) => total + run.costUsd, 0);

	return (
		<div className='flex min-w-56 flex-1 flex-col gap-3 rounded-lg bg-muted/40 p-3 text-xs'>
			<div className='flex flex-col gap-0.5'>
				<span className='text-sm font-medium'>{formatShort(cell.start)}</span>
				<span className='text-muted-foreground'>
					{cell.runs.length} runs
					{failed.length > 0 && <span className='text-destructive'> · {failed.length} failed</span>}
					{missed.length > 0 && <span> · {missed.length} missed</span>}
					{median !== undefined && <> · median {formatDuration(median)}</>} · {formatUsd(cost)}
				</span>
			</div>
			<div className='flex flex-wrap gap-[3px]'>
				{cell.runs.map((run) => (
					<span
						key={run.id}
						title={`${formatShort(run.startedAt)} · ${run.status}`}
						className={cn('size-2.5 rounded-full', CELL_CLASSES[run.status])}
					/>
				))}
			</div>
			{failed[0]?.error && (
				<code className='rounded-md bg-destructive/10 px-2 py-1.5 whitespace-pre-wrap text-destructive'>
					{failed[0].error}
				</code>
			)}
		</div>
	);
}

function RunFacts({ run }: { run: Run }) {
	const queries = run.steps.filter((step) => step.kind === 'query').length;
	const facts = [
		run.trigger === 'manual' ? ['manual', run.actorName].filter(Boolean).join(' · ') : 'scheduled',
		run.status === 'missed'
			? 'did not start'
			: run.status === 'running'
				? 'running'
				: formatDuration(run.durationMs),
		queries > 0 ? `${queries} ${queries === 1 ? 'query' : 'queries'}` : null,
		run.tokens > 0 ? `${formatTokens(run.tokens)} tokens` : null,
		run.costUsd > 0 ? formatUsd(run.costUsd) : null,
	].filter(Boolean);
	return (
		<span className='text-muted-foreground'>
			<span className={cn(run.status === 'failed' && 'text-destructive')}>{run.status}</span> ·{' '}
			{facts.join(' · ')}
		</span>
	);
}

function Legend() {
	const items: [CellStatus, string][] = [
		['ok', 'OK'],
		['partial', 'some failed'],
		['failed', 'failed'],
		['missed', 'missed'],
		['next', 'next'],
	];
	return (
		<div className='flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground'>
			{items.map(([status, label]) => (
				<span key={status} className='flex items-center gap-1'>
					<span className={cn('size-2.5 rounded-[2px]', CELL_CLASSES[status])} />
					{label}
				</span>
			))}
			<span className='flex items-center gap-1'>
				<ManualMark />
				manual refresh
			</span>
		</div>
	);
}

function GridCell({ cell, isSelected, onSelect }: { cell: Cell; isSelected: boolean; onSelect: () => void }) {
	const failed = cell.runs.filter((run) => run.status === 'failed').length;
	return (
		<button
			type='button'
			onClick={onSelect}
			title={`${formatShort(cell.start)} · ${cell.runs.length} runs${failed ? ` · ${failed} failed` : ''}`}
			className={cn(
				'size-3.5 shrink-0 rounded-[3px] transition-transform hover:scale-125',
				CELL_CLASSES[summarize(cell)],
				isSelected && 'ring-2 ring-foreground ring-offset-1 ring-offset-background',
			)}
		/>
	);
}

type CellStatus = RunStatus | 'partial' | 'empty' | 'future' | 'next';

const CELL_CLASSES: Record<CellStatus, string> = {
	ok: 'bg-emerald-500 dark:bg-emerald-500/80',
	partial: 'bg-amber-400 dark:bg-amber-500/80',
	failed: 'bg-destructive',
	missed: 'border border-dashed border-muted-foreground/60 bg-transparent',
	running: 'bg-primary animate-pulse',
	empty: 'bg-muted',
	future: 'bg-muted/40',
	next: 'border border-dashed border-primary bg-primary/10',
};

const BAR_CLASSES: Record<RunStatus, string> = {
	ok: 'bg-emerald-500 dark:bg-emerald-500/80',
	failed: 'bg-destructive',
	missed: 'border border-dashed border-muted-foreground/60',
	running: 'bg-primary animate-pulse',
};

function summarize(cell: Cell): CellStatus {
	if (cell.isNext) {
		return 'next';
	}
	if (cell.isFuture) {
		return 'future';
	}
	if (cell.runs.length === 0) {
		return 'empty';
	}
	if (cell.runs.some((run) => run.status === 'running')) {
		return 'running';
	}
	const failed = cell.runs.filter((run) => run.status === 'failed').length;
	const missed = cell.runs.filter((run) => run.status === 'missed').length;
	if (missed === cell.runs.length) {
		return 'missed';
	}
	if (failed === 0) {
		return 'ok';
	}
	return failed === cell.runs.length ? 'failed' : 'partial';
}

function toRun(run: StoryRefreshRun): Run {
	return { ...run, status: STATUS_BY_ACTIVITY[run.status] };
}

function describeStep(step: StoryRefreshStep): string {
	const duration = formatDuration(step.durationMs);
	if (step.status === 'failed') {
		return `failed after ${duration}`;
	}
	return step.rows === undefined ? duration : `${duration} · ${step.rows} rows`;
}

function latestFailureIndex(runs: Run[]): number {
	const index = runs.map((run) => run.status).lastIndexOf('failed');
	return index >= 0 ? index : runs.length - 1;
}

/** Date under the first run of every Monday (daily schedules) or of every other day. */
function stripTick(runs: Run[], index: number, labelsMondays: boolean): string | null {
	const run = runs[index];
	const previous = runs[index - 1];
	const isNewDay = !previous || previous.startedAt.getDate() !== run.startedAt.getDate();
	if (!isNewDay || run.trigger === 'manual') {
		return null;
	}
	const shouldLabel = labelsMondays ? run.startedAt.getDay() === 1 : run.startedAt.getDate() % 2 === 0;
	return shouldLabel ? formatDay(run.startedAt) : null;
}

function describeWindow(windowStart: Date): string {
	const days = Math.round((Date.now() - windowStart.getTime()) / DAY);
	if (days <= 1) {
		return 'last 24 hours';
	}
	return days % 7 === 0 && days > 14 ? `last ${days / 7} weeks` : `last ${days} days`;
}

function markNextRun(rows: Cell[][], nextAt: Date | null): Cell[][] {
	if (!nextAt) {
		return rows;
	}
	const time = nextAt.getTime();
	return rows.map((row) =>
		row.map((cell) => (time >= cell.start.getTime() && time < cell.end ? { ...cell, isNext: true } : cell)),
	);
}

function makeCell(start: Date, length: number, runs: Run[], now: Date): Cell {
	const end = start.getTime() + length;
	return {
		key: start.toISOString(),
		start,
		end,
		runs: runs.filter((run) => run.startedAt.getTime() >= start.getTime() && run.startedAt.getTime() < end),
		isFuture: start.getTime() > now.getTime(),
	};
}

function startOfDay(date: Date): Date {
	const day = new Date(date);
	day.setHours(0, 0, 0, 0);
	return day;
}

const dayFormatter = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const weekdayFormatter = new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric' });
const shortFormatter = new Intl.DateTimeFormat('en-US', {
	month: 'short',
	day: 'numeric',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23',
});

function hourLabel(date: Date) {
	return `${String(date.getHours()).padStart(2, '0')}:00`;
}

function dayLabel(date: Date) {
	return weekdayFormatter.format(date);
}

function formatDay(date: Date) {
	return dayFormatter.format(date);
}

function formatShort(date: Date) {
	return shortFormatter.format(date);
}
