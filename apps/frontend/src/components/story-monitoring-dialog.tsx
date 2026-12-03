import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Gauge, Loader2, RefreshCw, Send } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { StoryMonitoring, StoryMonitoringTab as SeenTab } from '@nao/backend/story-monitoring';

import type { MonitoringPanelLayout } from '@/components/monitoring-panel';
import { AssetAudienceView } from '@/components/asset-audience';
import { MonitoringPanel, MonitoringTabBar } from '@/components/monitoring-panel';
import { StoryDeliveryGrid } from '@/components/story-delivery-grid';
import { StoryMonitoringKpis } from '@/components/story-monitoring-kpis';
import { StoryRefreshGrid } from '@/components/story-refresh-grid';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { formatDateTime } from '@/lib/monitoring-format';
import { getTimeAgo } from '@/lib/time-ago';
import { trpc } from '@/main';

type StoryMonitoringTab = SeenTab | 'audience';

interface StoryMonitoringDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	storyId: string | null | undefined;
	initialTab?: StoryMonitoringTab;
	/** Shown when the panel opens away from the story, e.g. from Settings › Monitoring. */
	storyTitle?: string;
	headerActions?: ReactNode;
	layout?: MonitoringPanelLayout;
}

export function StoryMonitoringDialog({
	open,
	onOpenChange,
	storyId,
	initialTab = 'refreshes',
	storyTitle,
	headerActions,
	layout = 'sheet',
}: StoryMonitoringDialogProps) {
	const [tab, setTab] = useState<StoryMonitoringTab>(initialTab);
	const monitoring = useQuery({
		...trpc.monitoring.getStory.queryOptions({ storyId: storyId ?? '' }),
		enabled: open && !!storyId,
	});
	const audience = useQuery({
		...trpc.monitoring.getStoryAudience.queryOptions({ storyId: storyId ?? '' }),
		enabled: open && tab === 'audience' && !!storyId,
		staleTime: 0,
	});
	const unseen = useStoryMonitoringUnseen(open ? storyId : null);
	const markSeen = useMarkStoryMonitoringSeen(storyId);

	useEffect(() => {
		if (open && tab !== 'audience' && unseen?.[tab]) {
			markSeen(tab);
		}
	}, [open, tab, unseen, markSeen]);

	return (
		<MonitoringPanel
			layout={layout}
			open={open}
			onOpenChange={onOpenChange}
			title={storyTitle ?? 'Monitoring'}
			eyebrow={storyTitle && 'Monitoring'}
			description={monitoring.data && <ScheduleSummary monitoring={monitoring.data} />}
			headerActions={headerActions}
			tabs={
				<MonitoringTabBar
					idBase='story-monitoring'
					activeTab={tab}
					onTabChange={setTab}
					tabs={[
						{ id: 'refreshes', label: <TabLabel label='Refreshes' hasNews={!!unseen?.refreshes} /> },
						{ id: 'deliveries', label: <TabLabel label='Deliveries' hasNews={!!unseen?.deliveries} /> },
						{ id: 'audience', label: 'Audience' },
					]}
				/>
			}
		>
			{tab === 'audience' ? (
				audience.data ? (
					<AssetAudienceView assetType='story' audience={audience.data} />
				) : (
					<PanelPlaceholder isLoading={audience.isPending && !!storyId} isError={audience.isError} />
				)
			) : !monitoring.data ? (
				<PanelPlaceholder isLoading={monitoring.isPending && !!storyId} isError={monitoring.isError} />
			) : tab === 'refreshes' ? (
				<div className='flex flex-col gap-3'>
					<StoryMonitoringKpis storyId={storyId!} monitoring={monitoring.data} />
					<StoryRefreshGrid refresh={monitoring.data.refresh} />
				</div>
			) : (
				<StoryDeliveryGrid delivery={monitoring.data.delivery} />
			)}
		</MonitoringPanel>
	);
}

/** The Monitoring entry of a story's menu, with a dot while a failure waits to be seen. */
export function StoryMonitoringMenuItem({ storyId, onSelect }: { storyId?: string | null; onSelect: () => void }) {
	const unseen = useStoryMonitoringUnseen(storyId);
	return (
		<DropdownMenuItem onSelect={onSelect}>
			<Gauge strokeWidth={2.25} />
			<span>Monitoring</span>
			{(unseen?.refreshes || unseen?.deliveries) && (
				<span aria-label='New failures' className='ml-auto size-1.5 rounded-full bg-destructive' />
			)}
		</DropdownMenuItem>
	);
}

function useStoryMonitoringUnseen(storyId: string | null | undefined) {
	const query = useQuery({
		...trpc.monitoring.getStoryUnseen.queryOptions({ storyId: storyId ?? '' }),
		enabled: !!storyId,
		retry: false,
	});
	return query.data;
}

function useMarkStoryMonitoringSeen(storyId: string | null | undefined) {
	const queryClient = useQueryClient();
	const { mutate } = useMutation(trpc.monitoring.markStorySeen.mutationOptions());
	return useCallback(
		(tab: SeenTab) => {
			if (!storyId) {
				return;
			}
			queryClient.setQueryData(trpc.monitoring.getStoryUnseen.queryKey({ storyId }), (current) =>
				current ? { ...current, [tab]: false } : current,
			);
			mutate({ storyId, tab });
		},
		[storyId, queryClient, mutate],
	);
}

function ScheduleSummary({ monitoring }: { monitoring: StoryMonitoring }) {
	const { refresh, delivery } = monitoring;
	return (
		<>
			<span className='flex items-center gap-1'>
				<RefreshCw className='size-3' />
				{[
					refresh.lastAt ? `refreshed ${formatAgo(refresh.lastAt)}` : 'never refreshed',
					refresh.nextAt
						? `next ${formatDateTime(refresh.nextAt)}`
						: monitoring.isLive
							? 'manual only'
							: 'not live',
				].join(' · ')}
			</span>
			{delivery?.enabled && (
				<span className='flex items-center gap-1'>
					<Send className='size-3' />
					{[
						delivery.lastAt ? `delivered ${formatAgo(delivery.lastAt)}` : 'never delivered',
						delivery.nextAt && `next ${formatDateTime(delivery.nextAt)}`,
					]
						.filter(Boolean)
						.join(' · ')}
				</span>
			)}
		</>
	);
}

/** A dot instead of a count: something failed there since the editor last looked. */
function TabLabel({ label, hasNews }: { label: string; hasNews: boolean }) {
	return (
		<span className='relative'>
			{label}
			{hasNews && (
				<span
					aria-label='New failures'
					className='absolute -top-0.5 -right-2.5 size-1.5 rounded-full bg-destructive'
				/>
			)}
		</span>
	);
}

function PanelPlaceholder({ isLoading, isError }: { isLoading: boolean; isError: boolean }) {
	return (
		<div className='flex h-60 items-center justify-center rounded-xl border border-dashed text-sm text-muted-foreground'>
			{isError ? (
				'Could not load the monitoring.'
			) : isLoading ? (
				<Loader2 className='size-5 animate-spin' />
			) : (
				'Save the story to monitor it.'
			)}
		</div>
	);
}

function formatAgo(date: Date): string {
	const { humanReadable } = getTimeAgo(date.getTime());
	return humanReadable === 'Just now' ? 'just now' : humanReadable;
}
