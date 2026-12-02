import * as SheetPrimitive from '@radix-ui/react-dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Gauge, Loader2, RefreshCw, Send, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { StoryMonitoring, StoryMonitoringTab as SeenTab } from '@nao/backend/story-monitoring';

import { AssetAnalyticsPanel } from '@/components/asset-analytics-dialog';
import { StoryDeliveryGrid } from '@/components/story-delivery-grid';
import { StoryMonitoringKpis } from '@/components/story-monitoring-kpis';
import { StoryRefreshGrid } from '@/components/story-refresh-grid';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { TabBar } from '@/components/ui/tab-bar';
import { formatDateTime } from '@/lib/monitoring-format';
import { getTimeAgo } from '@/lib/time-ago';
import { trpc } from '@/main';

type StoryMonitoringTab = SeenTab | 'audience';

interface StoryMonitoringDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	storyId: string | null | undefined;
	chatId?: string | null;
	storySlug?: string;
	initialTab?: StoryMonitoringTab;
	/** Shown when the panel opens away from the story, e.g. from Settings › Monitoring. */
	storyTitle?: string;
	headerActions?: ReactNode;
}

export function StoryMonitoringDialog({
	open,
	onOpenChange,
	storyId,
	chatId,
	storySlug,
	initialTab = 'refreshes',
	storyTitle,
	headerActions,
}: StoryMonitoringDialogProps) {
	const [tab, setTab] = useState<StoryMonitoringTab>(initialTab);
	const monitoring = useQuery({
		...trpc.monitoring.getStory.queryOptions({ storyId: storyId ?? '' }),
		enabled: open && !!storyId,
	});
	const unseen = useStoryMonitoringUnseen(open ? storyId : null);
	const markSeen = useMarkStoryMonitoringSeen(storyId);

	useEffect(() => {
		if (open && tab !== 'audience' && unseen?.[tab]) {
			markSeen(tab);
		}
	}, [open, tab, unseen, markSeen]);

	return (
		<SheetPrimitive.Root open={open} onOpenChange={onOpenChange}>
			<SheetPrimitive.Portal>
				<SheetPrimitive.Overlay className='data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/20' />
				<SheetPrimitive.Content className='data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right fixed inset-y-0 right-0 z-50 flex w-full max-w-[780px] flex-col border-l bg-background shadow-2xl duration-300 outline-none'>
					<header className='flex items-start justify-between gap-2 px-6 pt-5'>
						<div className='flex min-w-0 flex-col gap-0.5'>
							{storyTitle && <span className='truncate text-xs text-muted-foreground'>Monitoring</span>}
							<SheetPrimitive.Title className='truncate text-lg font-semibold'>
								{storyTitle ?? 'Monitoring'}
							</SheetPrimitive.Title>
							<SheetPrimitive.Description className='flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground'>
								{monitoring.data && <ScheduleSummary monitoring={monitoring.data} />}
							</SheetPrimitive.Description>
						</div>
						<div className='flex shrink-0 items-center gap-1.5'>
							{headerActions}
							<SheetPrimitive.Close asChild>
								<Button variant='ghost' size='icon-sm' aria-label='Close'>
									<X className='size-4' />
								</Button>
							</SheetPrimitive.Close>
						</div>
					</header>
					<TabBar
						idBase='story-monitoring'
						activeTab={tab}
						onTabChange={setTab}
						className='mt-3 px-6 shadow-[inset_0_-1px_0_var(--color-border)]'
						tabs={[
							{ id: 'refreshes', label: <TabLabel label='Refreshes' hasNews={!!unseen?.refreshes} /> },
							{ id: 'deliveries', label: <TabLabel label='Deliveries' hasNews={!!unseen?.deliveries} /> },
							{ id: 'audience', label: 'Audience' },
						]}
					/>
					<div className='min-h-0 flex-1 overflow-y-auto px-6 py-4'>
						{tab === 'audience' ? (
							<div className='flex flex-col gap-2'>
								<AssetAnalyticsPanel
									assetType='story'
									storyId={storyId ?? undefined}
									chatId={chatId ?? undefined}
									storySlug={storySlug}
									enabled={open}
								/>
							</div>
						) : !monitoring.data ? (
							<PanelPlaceholder isLoading={monitoring.isPending && !!storyId} />
						) : tab === 'refreshes' ? (
							<div className='flex flex-col gap-3'>
								<StoryMonitoringKpis storyId={storyId!} monitoring={monitoring.data} />
								<StoryRefreshGrid refresh={monitoring.data.refresh} />
							</div>
						) : (
							<StoryDeliveryGrid delivery={monitoring.data.delivery} />
						)}
					</div>
				</SheetPrimitive.Content>
			</SheetPrimitive.Portal>
		</SheetPrimitive.Root>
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

function PanelPlaceholder({ isLoading }: { isLoading: boolean }) {
	return (
		<div className='flex h-60 items-center justify-center rounded-xl border border-dashed text-sm text-muted-foreground'>
			{isLoading ? <Loader2 className='size-5 animate-spin' /> : 'Save the story to monitor its refreshes.'}
		</div>
	);
}

function formatAgo(date: Date): string {
	const { humanReadable } = getTimeAgo(date.getTime());
	return humanReadable === 'Just now' ? 'just now' : humanReadable;
}
