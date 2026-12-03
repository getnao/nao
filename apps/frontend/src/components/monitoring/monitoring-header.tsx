import { useNavigate } from '@tanstack/react-router';
import type { MonitoringTab } from '@/lib/monitoring-tabs';
import { MonitoringRangeSelect } from '@/components/monitoring/monitoring-filters';
import { TabBar } from '@/components/ui/tab-bar';
import { useMonitoringFilters } from '@/hooks/use-monitoring-filters';

interface MonitoringHeaderProps {
	tabs: MonitoringTab[];
	activeTab: MonitoringTab | undefined;
}

export function MonitoringHeader({ tabs, activeTab }: MonitoringHeaderProps) {
	const { range, setRange } = useMonitoringFilters();

	return (
		<header className='flex shrink-0 flex-col gap-4 px-4 pt-6 md:px-8 md:pt-8'>
			<div className='flex flex-wrap items-end justify-between gap-3'>
				<div>
					<h1 className='text-lg font-semibold text-foreground'>Monitoring</h1>
					<p className='text-sm text-muted-foreground'>
						What happens on this project, and what needs a look.
					</p>
				</div>
				{activeTab?.id === 'automations' && <MonitoringRangeSelect value={range} onChange={setRange} />}
			</div>
			{activeTab && <MonitoringTabsNav tabs={tabs} activeTab={activeTab} />}
		</header>
	);
}

function MonitoringTabsNav({ tabs, activeTab }: { tabs: MonitoringTab[]; activeTab: MonitoringTab }) {
	const { range } = useMonitoringFilters();
	const navigate = useNavigate();

	return (
		<TabBar
			idBase='monitoring'
			label='Monitoring sections'
			tabs={tabs.map((tab) => ({ id: tab.id, label: tab.label }))}
			activeTab={activeTab.id}
			onTabChange={(nextTabId) => {
				const nextTab = tabs.find((tab) => tab.id === nextTabId);
				if (nextTab) {
					void navigate({ to: nextTab.to, search: { range } });
				}
			}}
			className='border-b'
		/>
	);
}
