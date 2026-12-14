import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CircleX, Loader2 } from 'lucide-react';
import { useState } from 'react';
import type { AutomationsMonitoring as AutomationsMonitoringData } from '@nao/backend/monitoring';

import type { AutomationQuickFilter } from '@/components/monitoring/automations-data-grid';
import { AutomationsDataGrid, getAutomationHealth } from '@/components/monitoring/automations-data-grid';
import { AutomationsKpis } from '@/components/monitoring/automations-kpis';
import { MonitoringCallout } from '@/components/monitoring/monitoring-callout';
import { RANGE_LABELS } from '@/components/monitoring/monitoring-filters';
import { DEFAULT_USAGE_SEARCH } from '@/components/settings/usage-route-search';
import { useMonitoringFilters } from '@/hooks/use-monitoring-filters';
import { formatInteger } from '@/lib/monitoring-format';
import { trpc } from '@/main';

const MAX_ERROR_MESSAGE_LENGTH = 240;

/** Admin tab: how the project's automations run, and which ones keep failing. */
export function AutomationsMonitoring() {
	const { range } = useMonitoringFilters();
	const monitoring = useQuery({
		...trpc.monitoring.getAutomations.queryOptions({ range }),
		placeholderData: keepPreviousData,
	});
	const [quickFilters, setQuickFilters] = useState<AutomationQuickFilter[]>([]);

	if (!monitoring.data) {
		return (
			<div className='flex flex-1 items-center justify-center text-sm text-muted-foreground'>
				{monitoring.isError ? 'Could not load the automations.' : <Loader2 className='size-5 animate-spin' />}
			</div>
		);
	}
	return (
		<div className='flex min-h-0 flex-1 flex-col overflow-auto xl:overflow-hidden'>
			<div className='flex shrink-0 flex-col gap-3 px-4 py-4 md:px-8 md:py-6'>
				<AutomationsKpis monitoring={monitoring.data} range={monitoring.data.range} />
				<FailedRunsCallout monitoring={monitoring.data} onShowFailing={() => setQuickFilters(['failing'])} />
			</div>
			<AutomationsDataGrid
				automations={monitoring.data.automations}
				quickFilters={quickFilters}
				onQuickFiltersChange={setQuickFilters}
			/>
		</div>
	);
}

/** Failing automations first; otherwise any failed run of the period, so its error stays one click away. */
function FailedRunsCallout({
	monitoring,
	onShowFailing,
}: {
	monitoring: AutomationsMonitoringData;
	onShowFailing: () => void;
}) {
	const [latestFailure] = monitoring.recentFailures;
	if (!latestFailure) {
		return null;
	}
	const failing = monitoring.automations.filter((automation) => getAutomationHealth(automation) === 'failing');
	const period = RANGE_LABELS[monitoring.range].toLowerCase();
	const detail = (
		<>
			latest: {latestFailure.automationTitle}, {shortenErrorMessage(latestFailure.errorMessage)}
			{latestFailure.chatId && (
				<>
					{' · '}
					<Link
						to='/settings/usage/replay/$chatId'
						params={{ chatId: latestFailure.chatId }}
						search={{ ...DEFAULT_USAGE_SEARCH, origin: 'monitoring', monitoringRange: monitoring.range }}
						className='font-medium text-primary hover:underline'
					>
						Open run
					</Link>
				</>
			)}
		</>
	);

	if (failing.length === 0) {
		const failedRuns = monitoring.kpis.failedRuns.current;
		return (
			<MonitoringCallout
				tone='warning'
				icon={CircleX}
				title={`${formatInteger(failedRuns)} ${failedRuns === 1 ? 'run' : 'runs'} failed in the ${period}`}
				detail={detail}
			/>
		);
	}
	const failedRuns = failing.reduce((total, automation) => total + automation.failedRuns, 0);
	return (
		<MonitoringCallout
			tone='error'
			icon={CircleX}
			title={`${failing.length} ${failing.length === 1 ? 'automation' : 'automations'} failed ${formatInteger(failedRuns)} ${failedRuns === 1 ? 'time' : 'times'} in the ${period}`}
			detail={detail}
			onShow={onShowFailing}
		/>
	);
}

function shortenErrorMessage(errorMessage: string | null): string {
	if (!errorMessage) {
		return 'no error message';
	}
	return errorMessage.length > MAX_ERROR_MESSAGE_LENGTH
		? `${errorMessage.slice(0, MAX_ERROR_MESSAGE_LENGTH)}…`
		: errorMessage;
}
