import type { AutomationsMonitoring, MonitoringRange } from '@nao/backend/monitoring';
import type { AutomationHealth } from '@/components/monitoring/automations-data-grid';
import { getAutomationHealth } from '@/components/monitoring/automations-data-grid';
import { Bars, Line, SparkTile } from '@/components/story-monitoring-kpis';
import {
	formatBucketLabel,
	formatChange,
	formatDuration,
	formatInteger,
	formatPercent,
	formatPointChange,
} from '@/lib/monitoring-format';

/** Each tile carries its own trend over the range, as on the Stories tab. */
export function AutomationsKpis({ monitoring, range }: { monitoring: AutomationsMonitoring; range: MonitoringRange }) {
	const { kpis, runsOverTime } = monitoring;
	const tooltips = (describe: (index: number) => string) =>
		runsOverTime.map((bucket, index) => `${formatBucketLabel(bucket.bucket, range)} · ${describe(index)}`);
	const successRate = kpis.successRate.current;
	const previousSuccessRate = kpis.successRate.previous;
	return (
		<div className='grid grid-cols-2 gap-2 md:grid-cols-4'>
			<SparkTile
				label={`Runs · ${range}`}
				value={formatInteger(kpis.runs.current)}
				detail={
					kpis.failedRuns.current > 0 ? `${formatInteger(kpis.failedRuns.current)} failed` : 'none failed'
				}
				delta={formatChange(kpis.runs.current, kpis.runs.previous)}
			>
				<Bars
					values={runsOverTime.map(countRuns)}
					failed={runsOverTime.map((bucket) => bucket.failed)}
					tooltips={tooltips((index) => describeRuns(runsOverTime[index]))}
				/>
			</SparkTile>
			<SparkTile
				label='Success rate'
				value={formatPercent(successRate)}
				detail={`${formatInteger(kpis.failedRuns.current)} failed of ${formatInteger(kpis.runs.current)}`}
				delta={
					successRate !== null && previousSuccessRate !== null
						? formatPointChange(successRate, previousSuccessRate)
						: null
				}
				deltaBad={successRate !== null && previousSuccessRate !== null && successRate < previousSuccessRate}
			>
				<Line
					values={runsOverTime.map((bucket) => (bucketSuccessRate(bucket) ?? 1) * 100)}
					tooltips={tooltips((index) => {
						const bucket = runsOverTime[index];
						const rate = bucketSuccessRate(bucket);
						if (countRuns(bucket) === 0) {
							return 'no runs';
						}
						return rate === null ? 'no finished runs' : `${formatPercent(rate)} success`;
					})}
				/>
			</SparkTile>
			<SparkTile
				label='Median duration'
				value={formatDuration(kpis.durationP50Ms)}
				detail={kpis.durationP95Ms === null ? 'per run' : `p95 ${formatDuration(kpis.durationP95Ms)}`}
				delta={null}
			>
				<Line
					values={runsOverTime.map((bucket) => (bucket.durationP50Ms ?? 0) / 1000)}
					tooltips={tooltips((index) => {
						const duration = runsOverTime[index].durationP50Ms;
						return duration === null ? 'no runs' : `${formatDuration(duration)} per run`;
					})}
				/>
			</SparkTile>
			<SparkTile
				label='Active automations'
				value={formatInteger(kpis.activeAutomations)}
				detail={`of ${formatInteger(kpis.totalAutomations)} in this project`}
				delta={null}
			>
				<HealthSplit automations={monitoring.automations} />
			</SparkTile>
		</div>
	);
}

const HEALTH_SEGMENTS: { health: AutomationHealth; label: string; className: string }[] = [
	{ health: 'active', label: 'healthy', className: 'bg-chart-1' },
	{ health: 'failing', label: 'failing', className: 'bg-destructive' },
	{ health: 'paused', label: 'paused', className: 'bg-muted-foreground/30' },
];

function HealthSplit({ automations }: { automations: AutomationsMonitoring['automations'] }) {
	const counts = HEALTH_SEGMENTS.map((segment) => ({
		...segment,
		count: automations.filter((automation) => getAutomationHealth(automation) === segment.health).length,
	})).filter((segment) => segment.count > 0);
	return (
		<div className='flex h-full flex-col justify-end gap-1.5'>
			<div className='flex h-1.5 gap-0.5 overflow-hidden rounded-full'>
				{counts.map((segment) => (
					<span key={segment.health} className={segment.className} style={{ flex: segment.count }} />
				))}
			</div>
			<span className='truncate text-[11px] text-muted-foreground'>
				{counts.map((segment) => `${segment.count} ${segment.label}`).join(' · ')}
			</span>
		</div>
	);
}

function countRuns(bucket: AutomationsMonitoring['runsOverTime'][number]): number {
	return bucket.completed + bucket.failed + bucket.cancelled + bucket.running;
}

function bucketSuccessRate(bucket: AutomationsMonitoring['runsOverTime'][number]): number | null {
	const finished = bucket.completed + bucket.failed;
	return finished > 0 ? bucket.completed / finished : null;
}

function describeRuns(bucket: AutomationsMonitoring['runsOverTime'][number]): string {
	const runs = countRuns(bucket);
	const label = `${formatInteger(runs)} ${runs === 1 ? 'run' : 'runs'}`;
	return bucket.failed > 0 ? `${label}, ${formatInteger(bucket.failed)} failed` : label;
}
