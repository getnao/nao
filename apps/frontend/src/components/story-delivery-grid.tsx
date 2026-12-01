import { Bell, Mail, MessageSquare, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import type { StoryDeliveryRun, StoryMonitoring } from '@nao/backend/story-monitoring';
import type { NotificationChannel } from '@nao/shared/types';
import type { LucideIcon } from 'lucide-react';

import { cn } from '@/lib/utils';

type Delivery = NonNullable<StoryMonitoring['delivery']>;
type StepStatus = 'ok' | 'partial' | 'failed' | 'skipped';
type StepId = 'refresh' | NotificationChannel;

interface DeliveryStep {
	status: StepStatus;
	detail: string;
	error?: string;
}

const CHANNELS: Record<NotificationChannel, { label: string; Icon: LucideIcon }> = {
	in_app: { label: 'Inbox', Icon: Bell },
	email: { label: 'Email', Icon: Mail },
	slack: { label: 'Slack', Icon: MessageSquare },
};

const STATUS_CLASSES: Record<StepStatus, string> = {
	ok: 'bg-emerald-500 dark:bg-emerald-500/80',
	partial: 'bg-amber-400 dark:bg-amber-500/80',
	failed: 'bg-destructive',
	skipped: 'bg-muted-foreground/20',
};

const STATUS_LABELS: Record<StepStatus, string> = {
	ok: 'sent',
	partial: 'partly sent',
	failed: 'failed',
	skipped: 'not sent',
};

const RUN_STATUSES: Record<StoryDeliveryRun['status'], StepStatus> = {
	completed: 'ok',
	partial: 'partial',
	failed: 'failed',
	cancelled: 'skipped',
	running: 'skipped',
};

const NEXT_CLASSES = 'border border-dashed border-primary bg-primary/10';

/** Airflow-like grid for deliveries: one column per send, one row per step (the refresh before it, then each channel). */
export function StoryDeliveryGrid({ delivery }: { delivery: StoryMonitoring['delivery'] }) {
	if (!delivery || delivery.runs.length === 0) {
		return (
			<section className='flex h-48 flex-col items-center justify-center gap-1 rounded-xl border border-dashed text-sm text-muted-foreground'>
				<span className='font-medium text-foreground'>
					{delivery?.enabled ? 'Nothing delivered yet' : 'No scheduled delivery'}
				</span>
				<span>
					{delivery?.enabled
						? 'Each send shows here with what every channel reached.'
						: 'Set one up from the Live story settings to send it by email or Slack.'}
				</span>
			</section>
		);
	}
	return <DeliveryHistory delivery={delivery} />;
}

function DeliveryHistory({ delivery }: { delivery: Delivery }) {
	const runs = delivery.runs;
	const steps: StepId[] = ['refresh', ...channelsOf(delivery)];
	const latestProblem = [...runs].reverse().find((run) => run.status !== 'completed');
	const [selectedIndex, setSelectedIndex] = useState(latestProblem ? runs.indexOf(latestProblem) : runs.length - 1);
	const selected = runs[selectedIndex];
	const maxRecipients = Math.max(...runs.map((run) => run.recipients), 1);
	const nextAt = delivery.enabled ? delivery.nextAt : null;

	return (
		<section className='flex flex-col gap-4 rounded-xl border p-4'>
			<header className='flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2'>
				<h3 className='text-sm font-semibold'>
					Delivery history
					<span className='ml-2 text-xs font-normal text-muted-foreground'>
						{[
							delivery.scheduleDescription ?? (delivery.cron ? delivery.cron : 'after each refresh'),
							delivery.channels.map((channel) => CHANNELS[channel].label).join(' + '),
							`last ${runs.length} sends`,
						].join(' · ')}
					</span>
				</h3>
				<div className='flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground'>
					{(Object.keys(STATUS_LABELS) as StepStatus[]).map((status) => (
						<span key={status} className='flex items-center gap-1'>
							<span className={cn('size-2.5 rounded-[2px]', STATUS_CLASSES[status])} />
							{STATUS_LABELS[status]}
						</span>
					))}
					{nextAt && (
						<span className='flex items-center gap-1'>
							<span className={cn('size-2.5 rounded-[2px]', NEXT_CLASSES)} />
							next
						</span>
					)}
				</div>
			</header>

			<div className='grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-[3px]'>
				<span className='self-end pb-1 text-[11px] text-muted-foreground'>Recipients</span>
				<Columns>
					{runs.map((run, index) => (
						<button
							key={run.id}
							type='button'
							onClick={() => setSelectedIndex(index)}
							title={`${run.recipients} recipients · ${STATUS_LABELS[RUN_STATUSES[run.status]]}`}
							className='flex h-12 items-end'
						>
							<span
								className={cn('w-full rounded-[3px]', STATUS_CLASSES[RUN_STATUSES[run.status]])}
								style={{ height: `${Math.max(8, (run.recipients / maxRecipients) * 100)}%` }}
							/>
						</button>
					))}
					{nextAt && (
						<span className='flex h-12 items-end'>
							<span className={cn('h-1/3 w-full rounded-[3px]', NEXT_CLASSES)} />
						</span>
					)}
				</Columns>

				{steps.map((stepId) => {
					const { label, Icon } =
						stepId === 'refresh' ? { label: 'Refresh', Icon: RefreshCw } : CHANNELS[stepId];
					return (
						<StepRow key={stepId} label={label} Icon={Icon}>
							{runs.map((run, index) => {
								const step = describeStep(run, stepId);
								return (
									<button
										key={run.id}
										type='button'
										onClick={() => setSelectedIndex(index)}
										title={`${label} · ${STATUS_LABELS[step.status]}`}
										className={cn(
											'h-5 rounded-[3px] transition-transform hover:scale-110',
											STATUS_CLASSES[step.status],
											index === selectedIndex &&
												'ring-2 ring-foreground ring-offset-1 ring-offset-background',
										)}
									/>
								);
							})}
							{nextAt && (
								<span
									className={cn('h-5 rounded-[3px]', NEXT_CLASSES)}
									title={`${label} · next send`}
								/>
							)}
						</StepRow>
					);
				})}

				<span />
				<Columns>
					{runs.map((run, index) => (
						<span
							key={run.id}
							className={cn(
								'pt-1 text-center text-[10px] tabular-nums text-muted-foreground',
								index === selectedIndex && 'font-medium text-foreground',
							)}
						>
							{index % 2 === runs.length % 2 || index === selectedIndex ? shortDate(run.startedAt) : ''}
						</span>
					))}
					{nextAt && (
						<span className='pt-1 text-center text-[10px] font-medium text-primary tabular-nums'>
							{shortDate(nextAt)}
						</span>
					)}
				</Columns>
			</div>

			<DeliveryDetail run={selected} steps={steps} />
		</section>
	);
}

function StepRow({ label, Icon, children }: { label: string; Icon: LucideIcon; children: React.ReactNode }) {
	return (
		<>
			<span className='flex items-center gap-1.5 truncate text-xs text-muted-foreground'>
				<Icon className='size-3 shrink-0' />
				<span className='truncate'>{label}</span>
			</span>
			<Columns>{children}</Columns>
		</>
	);
}

function Columns({ children }: { children: React.ReactNode }) {
	return <div className='grid grid-flow-col auto-cols-fr gap-[3px]'>{children}</div>;
}

function DeliveryDetail({ run, steps }: { run: StoryDeliveryRun; steps: StepId[] }) {
	const status = RUN_STATUSES[run.status];
	return (
		<div className='flex flex-col gap-2 rounded-lg bg-muted/40 p-3 text-xs'>
			<div className='flex items-baseline justify-between gap-2'>
				<span className='text-sm font-medium'>{longDate(run.startedAt)}</span>
				<span
					className={cn(status === 'failed' && 'text-destructive', status === 'partial' && 'text-amber-600')}
				>
					{STATUS_LABELS[status]} · {run.recipients} recipients
				</span>
			</div>
			<ul className='flex flex-col gap-1.5'>
				{steps.map((stepId) => {
					const step = describeStep(run, stepId);
					const { label, Icon } =
						stepId === 'refresh' ? { label: 'Refresh', Icon: RefreshCw } : CHANNELS[stepId];
					return (
						<li key={stepId} className='flex flex-col gap-1'>
							<span className='flex items-center gap-2'>
								<span className={cn('size-2.5 shrink-0 rounded-[2px]', STATUS_CLASSES[step.status])} />
								<Icon className='size-3 text-muted-foreground' />
								<span className='font-medium'>{label}</span>
								<span className='text-muted-foreground'>{step.detail}</span>
							</span>
							{step.error && (
								<code className='ml-[18px] rounded-md bg-destructive/10 px-2 py-1 whitespace-pre-wrap text-destructive'>
									{step.error}
								</code>
							)}
						</li>
					);
				})}
			</ul>
		</div>
	);
}

function describeStep(run: StoryDeliveryRun, stepId: StepId): DeliveryStep {
	if (stepId === 'refresh') {
		return run.refreshFailed
			? { status: 'failed', detail: 'failed', error: run.error ?? undefined }
			: { status: 'ok', detail: 'done' };
	}
	const result = run.channels.find((channel) => channel.channel === stepId);
	if (!result || result.sent + result.failed === 0) {
		return { status: 'skipped', detail: run.refreshFailed ? 'not sent, the refresh failed' : 'not sent' };
	}
	const detail = `${result.sent} of ${result.sent + result.failed} sent`;
	if (result.failed === 0) {
		return { status: 'ok', detail };
	}
	return { status: result.sent > 0 ? 'partial' : 'failed', detail, error: result.error };
}

/** The channels set up now, then any an older send used. */
function channelsOf(delivery: Delivery): NotificationChannel[] {
	const used = delivery.runs.flatMap((run) => run.channels.map((channel) => channel.channel));
	return [...new Set([...delivery.channels, ...used])];
}

const shortFormatter = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const longFormatter = new Intl.DateTimeFormat('en-US', {
	weekday: 'short',
	month: 'short',
	day: 'numeric',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23',
});

function shortDate(date: Date) {
	return shortFormatter.format(date);
}

function longDate(date: Date) {
	return longFormatter.format(date);
}
