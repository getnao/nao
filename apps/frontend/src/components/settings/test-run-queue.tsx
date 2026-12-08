import { LocalizedText } from '@/contexts/locale.provider';
import { useLocale } from '@/contexts/locale.provider';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Clock, X } from 'lucide-react';

import type { RunQueue, TestRunSummary } from '@/components/settings/test-run-types';
import { describeRunTests } from '@/components/settings/test-run-list-item';
import { countThreadsInUse } from '@/components/settings/test-run-types';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { trpc } from '@/main';

/** What runs and what waits, opening the list of active runs with who started each and a button to cancel it. */
export function RunQueueStatus({ queue }: { queue: RunQueue }) {
	const running = queue.runs.filter((run) => run.status === 'running');
	if (queue.runs.length === 0) {
		return null;
	}

	return (
		<Popover>
			<PopoverTrigger asChild>
				<button
					type='button'
					className='flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground'
				>
					<Spinner className='size-3' aria-hidden />
					{describeQueueSummary(running, queue.runs.length - running.length)}
				</button>
			</PopoverTrigger>
			<PopoverContent align='end' className='flex w-80 flex-col p-1 text-xs'>
				{queue.runs.map((run, index) => (
					<QueueRow key={run.id} run={run} position={index - running.length + 1} />
				))}
				{queue.maxConcurrentThreads !== null && (
					<div className='mt-1 flex justify-between border-t px-2 pt-1.5 pb-1 text-muted-foreground'>
						<span><LocalizedText text={"Threads in use"} /></span>
						<span className='tabular-nums'>
							{countThreadsInUse(queue)} / {queue.maxConcurrentThreads}
						</span>
					</div>
				)}
			</PopoverContent>
		</Popover>
	);
}

function QueueRow({ run, position }: { run: TestRunSummary; position: number }) {
	const isQueued = run.status === 'queued';
	return (
		<div className='flex items-center gap-2 rounded-md px-2 py-1'>
			{isQueued ? (
				<Clock className='size-3 shrink-0 text-muted-foreground' />
			) : (
				<Spinner className='size-3 shrink-0' />
			)}
			<span className='min-w-0 flex-1 truncate'>
				{describeRunTests(run.selection ?? [], undefined)}
				{run.triggeredByName && <span className='text-muted-foreground'> · {run.triggeredByName}</span>}
			</span>
			<span className='shrink-0 text-muted-foreground tabular-nums'>
				{isQueued ? `queued #${position}` : `${run.completedAttempts}/${run.totalAttempts}`}
			</span>
			<CancelRunButton run={run} />
		</div>
	);
}

function CancelRunButton({ run }: { run: TestRunSummary }) {
	const { t: translateSettingsText } = useLocale();
	const queryClient = useQueryClient();
	const cancelRun = useMutation(
		trpc.testRun.cancelRun.mutationOptions({
			onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.testRun.listRuns.queryKey() }),
		}),
	);
	return (
		<Button
			type='button'
			size='icon-sm'
			variant='ghost'
			className='size-5 shrink-0'
			aria-label={translateSettingsText("Cancel the run")}
			title={translateSettingsText("Cancel the run")}
			disabled={cancelRun.isPending}
			onClick={() => cancelRun.mutate({ runId: run.id })}
		>
			{cancelRun.isPending ? <Spinner className='size-3' /> : <X className='size-3' />}
		</Button>
	);
}

function describeQueueSummary(running: TestRunSummary[], queuedCount: number): string {
	const queued = queuedCount > 0 ? `${queuedCount} queued` : null;
	if (running.length !== 1) {
		return [running.length > 0 ? `${running.length} running` : null, queued].filter(Boolean).join(' · ');
	}
	const [run] = running;
	const progress = `${run.trigger === 'comparison' ? 'Comparing' : 'Running'} ${run.completedAttempts}/${run.totalAttempts}`;
	return [progress, queued].filter(Boolean).join(' · ');
}
