import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CircleX, Loader2 } from 'lucide-react';
import { useState } from 'react';
import type { AutomationsMonitoring as AutomationsMonitoringData, MonitoringRange } from '@nao/backend/monitoring';

import type { AutomationQuickFilter } from '@/components/monitoring/automations-data-grid';
import { AutomationsDataGrid, getAutomationHealth } from '@/components/monitoring/automations-data-grid';
import { AutomationsKpis } from '@/components/monitoring/automations-kpis';
import { MonitoringCallout } from '@/components/monitoring/monitoring-callout';
import { RANGE_LABELS } from '@/components/monitoring/monitoring-filters';
import { DEFAULT_USAGE_SEARCH } from '@/components/settings/usage-route-search';
import { useMonitoringFilters } from '@/hooks/use-monitoring-filters';
import { formatInteger } from '@/lib/monitoring-format';
import { trpc } from '@/main';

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
				<AutomationsKpis monitoring={monitoring.data} range={range} />
				<FailingAutomationsCallout
					monitoring={monitoring.data}
					range={range}
					onShow={() => setQuickFilters(['failing'])}
				/>
			</div>
			<AutomationsDataGrid
				automations={monitoring.data.automations}
				quickFilters={quickFilters}
				onQuickFiltersChange={setQuickFilters}
			/>
		</div>
	);
}

function FailingAutomationsCallout({
	monitoring,
	range,
	onShow,
}: {
	monitoring: AutomationsMonitoringData;
	range: MonitoringRange;
	onShow: () => void;
}) {
	const failing = monitoring.automations.filter((automation) => getAutomationHealth(automation) === 'failing');
	if (failing.length === 0) {
		return null;
	}
	const failedRuns = failing.reduce((total, automation) => total + automation.failedRuns, 0);
	const [latestFailure] = monitoring.recentFailures;
	const period = RANGE_LABELS[range].toLowerCase();
	return (
		<MonitoringCallout
			tone='error'
			icon={CircleX}
			title={`${failing.length} ${failing.length === 1 ? 'automation' : 'automations'} failed ${formatInteger(failedRuns)} ${failedRuns === 1 ? 'time' : 'times'} in the ${period}`}
			detail={
				latestFailure ? (
					<>
						latest: {latestFailure.automationTitle}, {latestFailure.errorMessage ?? 'no error message'}
						{latestFailure.chatId && (
							<>
								{' · '}
								<Link
									to='/settings/usage/replay/$chatId'
									params={{ chatId: latestFailure.chatId }}
									search={{ ...DEFAULT_USAGE_SEARCH, origin: 'monitoring', monitoringRange: range }}
									className='font-medium text-primary hover:underline'
								>
									Open run
								</Link>
							</>
						)}
					</>
				) : (
					'open them to see why'
				)
			}
			onShow={onShow}
		/>
	);
}
