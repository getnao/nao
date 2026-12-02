import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import { AssetAudienceView } from '@/components/asset-audience';
import { MonitoringPanel, MonitoringTabBar } from '@/components/monitoring-panel';
import { trpc } from '@/main';

export function ChatMonitoringDialog({
	open,
	onOpenChange,
	chatId,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	chatId: string;
}) {
	const audience = useQuery({
		...trpc.analyticsEvent.getChatAudience.queryOptions({ chatId }),
		enabled: open,
		staleTime: 0,
	});
	return (
		<MonitoringPanel
			open={open}
			onOpenChange={onOpenChange}
			title='Monitoring'
			layout='dialog'
			tabs={
				<MonitoringTabBar
					idBase='chat-monitoring'
					activeTab='audience'
					onTabChange={() => {}}
					tabs={[{ id: 'audience', label: 'Audience' }]}
				/>
			}
		>
			{audience.data ? (
				<AssetAudienceView assetType='chat' audience={audience.data} />
			) : (
				<div className='flex h-60 items-center justify-center text-sm text-muted-foreground'>
					{audience.isError ? 'Could not load the audience.' : <Loader2 className='size-5 animate-spin' />}
				</div>
			)}
		</MonitoringPanel>
	);
}
