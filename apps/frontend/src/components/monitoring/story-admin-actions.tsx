import { BULK_ITEMS_LIMIT } from '@nao/shared';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
	Archive,
	ArchiveRestore,
	CalendarClock,
	CalendarOff,
	CircleDollarSign,
	ExternalLink,
	Globe,
	Link2Off,
	Loader2,
	Upload,
	X,
} from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import type { StoryAdminAction, StoryMonitoringRow } from '@nao/backend/story-monitoring';
import { ShareDialog } from '@/components/share-dialog';
import { LiveStorySettingsDialog } from '@/components/side-panel/live-story-settings-dialog';
import { CostLimitPopover } from '@/components/story-monitoring-kpis';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { DEFAULT_USAGE_SEARCH } from '@/components/settings/usage-route-search';
import { useContentCenteredStyle } from '@/hooks/use-sidebar-content-offset';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

interface LiveSettings {
	isLive: boolean;
	isLiveTextDynamic: boolean;
	cacheSchedule: string | null;
	cacheScheduleDescription: string | null;
}

const NOT_LIVE: LiveSettings = {
	isLive: false,
	isLiveTextDynamic: false,
	cacheSchedule: null,
	cacheScheduleDescription: null,
};

/** Lets an admin open a story from Monitoring, change its sharing, change or stop its refresh schedule, and archive it. */
export function StoryAdminActions({ story }: { story: StoryMonitoringRow }) {
	const storyId = story.id;
	const [isScheduleOpen, setIsScheduleOpen] = useState(false);
	const [isShareOpen, setIsShareOpen] = useState(false);
	const settings = useQuery(trpc.monitoring.getStoryLiveSettings.queryOptions({ storyId }));
	const update = useUpdateStories();
	const isArchived = story.status === 'archived';
	const problem = describeProblem(update);
	return (
		<>
			<OpenStoryButton story={story} />
			<Button variant='outline' size='sm' onClick={() => setIsShareOpen(true)}>
				<Upload className='size-3.5' />
				Share
			</Button>
			<span title={problem}>
				<Button
					variant='outline'
					size='sm'
					className={cn(problem && 'text-destructive')}
					disabled={update.isPending}
					onClick={() =>
						update.mutate({ storyIds: [storyId], action: { type: isArchived ? 'restore' : 'archive' } })
					}
				>
					{isArchived ? <ArchiveRestore className='size-3.5' /> : <Archive className='size-3.5' />}
					{isArchived ? 'Restore' : 'Archive'}
					{problem && ' failed, retry'}
				</Button>
			</span>
			<span title={settings.isError ? 'The schedule could not be loaded.' : ''}>
				<Button variant='outline' size='sm' disabled={!settings.data} onClick={() => setIsScheduleOpen(true)}>
					{settings.isPending ? (
						<Loader2 className='size-3.5 animate-spin' />
					) : (
						<CalendarClock className='size-3.5' />
					)}
					Schedule
				</Button>
			</span>
			{settings.data && (
				<AdminLiveSettingsDialog
					storyId={storyId}
					settings={settings.data}
					open={isScheduleOpen}
					onOpenChange={setIsScheduleOpen}
				/>
			)}
			<ShareDialog
				open={isShareOpen}
				onOpenChange={setIsShareOpen}
				target={{ kind: 'standalone-story', storyId }}
			/>
		</>
	);
}

/** Lets an admin turn on the public link of any story of the project, private ones included, or turn it off. */
export function PublicLinkSwitch({ story }: { story: StoryMonitoringRow }) {
	const queryClient = useQueryClient();
	const setPublicLink = useMutation(
		trpc.storyShare.setPublicLink.mutationOptions({ onSuccess: () => invalidateStoryQueries(queryClient) }),
	);
	const isBlocked = story.status === 'archived' && !story.hasPublicLink;
	const problem =
		setPublicLink.error?.message ?? (isBlocked ? 'Restore this story before turning on its public link.' : '');
	return (
		<span
			title={problem}
			className='inline-flex items-center gap-1.5 whitespace-nowrap'
			onClick={(event) => event.stopPropagation()}
		>
			<Switch
				aria-label={`Public link of ${story.title}`}
				checked={story.hasPublicLink}
				disabled={isBlocked || setPublicLink.isPending}
				onCheckedChange={(enabled) => setPublicLink.mutate({ storyId: story.id, enabled })}
			/>
			{setPublicLink.isError && <span className='text-xs text-destructive'>Failed</span>}
		</span>
	);
}

/** Floating bar that applies one change to every checked story of the Monitoring grid. */
export function StoriesBulkActions({ stories, onClear }: { stories: StoryMonitoringRow[]; onClear: () => void }) {
	const centeredStyle = useContentCenteredStyle();
	const [isScheduleOpen, setIsScheduleOpen] = useState(false);
	const update = useUpdateStories();
	const isUpdating = useIsStoriesUpdating();
	if (stories.length === 0) {
		return null;
	}
	const storyIds = stories.map((story) => story.id);
	const isOverLimit = storyIds.length > BULK_ITEMS_LIMIT;
	const isDisabled = isUpdating || isOverLimit;
	const apply = (action: StoryAdminAction) => update.mutate({ storyIds, action });
	const applyAndWait = (action: StoryAdminAction) => update.mutateAsync({ storyIds, action });
	const hasArchived = stories.some((story) => story.status === 'archived');
	const hasUnarchived = stories.some((story) => story.status !== 'archived');
	const hasPublicLink = stories.some((story) => story.hasPublicLink);
	const canPublish = stories.some((story) => !story.hasPublicLink && story.status !== 'archived');
	return (
		<div
			style={centeredStyle}
			className={cn(
				'fixed bottom-6 z-50 -translate-x-1/2 transition-[left] duration-300',
				'flex items-center gap-1 whitespace-nowrap rounded-full border bg-background px-4 py-2 shadow-lg',
			)}
		>
			<span className='pr-2 text-sm font-medium tabular-nums'>{stories.length} selected</span>
			<BulkStatus isOverLimit={isOverLimit} isUpdating={isUpdating} update={update} />
			<BulkButton icon={CalendarClock} disabled={isDisabled} onClick={() => setIsScheduleOpen(true)}>
				Schedule
			</BulkButton>
			<BulkButton
				icon={CalendarOff}
				disabled={isDisabled || stories.every((story) => story.status !== 'live')}
				onClick={() => apply({ type: 'set_schedule', settings: NOT_LIVE })}
			>
				Stop refresh
			</BulkButton>
			<CostLimitPopover
				title={`Alert the owners when one of these ${stories.length} stories costs more than`}
				onSave={(limitUsd) => applyAndWait({ type: 'set_cost_limit', limitUsd })}
			>
				<BulkButton icon={CircleDollarSign} disabled={isDisabled}>
					Cost limit
				</BulkButton>
			</CostLimitPopover>
			{hasUnarchived && (
				<BulkButton icon={Archive} disabled={isDisabled} onClick={() => apply({ type: 'archive' })}>
					Archive
				</BulkButton>
			)}
			{hasArchived && (
				<BulkButton icon={ArchiveRestore} disabled={isDisabled} onClick={() => apply({ type: 'restore' })}>
					Restore
				</BulkButton>
			)}
			{canPublish && (
				<BulkButton icon={Globe} disabled={isDisabled} onClick={() => apply({ type: 'enable_public_link' })}>
					Turn on public link
				</BulkButton>
			)}
			{hasPublicLink && (
				<BulkButton
					icon={Link2Off}
					disabled={isDisabled}
					onClick={() => apply({ type: 'disable_public_link' })}
				>
					Turn off public link
				</BulkButton>
			)}
			<Button
				size='icon-xs'
				variant='ghost'
				aria-label='Clear selection'
				className='rounded-full hover:rounded-full'
				onClick={onClear}
			>
				<X className='size-3.5' />
			</Button>
			<LiveStorySettingsDialog
				open={isScheduleOpen}
				onOpenChange={setIsScheduleOpen}
				story={{ storyId: storyIds[0] }}
				{...NOT_LIVE}
				proposeLive
				isUpdating={isUpdating}
				withDelivery={false}
				onSaveSettings={async (settings) => {
					await applyAndWait({ type: 'set_schedule', settings });
				}}
			/>
		</div>
	);
}

function BulkStatus({
	isOverLimit,
	isUpdating,
	update,
}: {
	isOverLimit: boolean;
	isUpdating: boolean;
	update: StoriesUpdate;
}) {
	if (isOverLimit) {
		return <span className='pr-2 text-xs text-muted-foreground'>Select at most {BULK_ITEMS_LIMIT} stories</span>;
	}
	if (isUpdating) {
		return <Loader2 className='mr-2 size-3.5 animate-spin text-muted-foreground' />;
	}
	if (update.error) {
		return (
			<span className='pr-2 text-xs text-destructive' title={update.error.message}>
				Nothing changed, try again
			</span>
		);
	}
	if (!update.data) {
		return null;
	}
	return (
		<span className='pr-2 text-xs text-muted-foreground' title={describeProblem(update)}>
			{update.data.updated.length} updated
			{update.data.failed.length > 0 && (
				<span className='text-destructive'> · {update.data.failed.length} failed</span>
			)}
		</span>
	);
}

function BulkButton({
	icon: Icon,
	children,
	...props
}: React.ComponentProps<typeof Button> & { icon: typeof Archive }) {
	return (
		<Button size='sm' variant='ghost' className='h-7 gap-1.5 rounded-full text-xs' {...props}>
			<Icon className='size-3.5' />
			{children}
		</Button>
	);
}

type StoriesUpdate = ReturnType<typeof useUpdateStories>;

/** Why the last change did not go through, whole or for some stories; empty when it did. */
function describeProblem({ error, data }: Pick<StoriesUpdate, 'error' | 'data'>): string {
	if (error) {
		return error.message;
	}
	return (data?.failed ?? []).map((failure) => `${failure.title ?? failure.storyId}: ${failure.error}`).join('\n');
}

/** The change shows at once in Monitoring, and the story pages forget what they cached. */
function useUpdateStories() {
	const queryClient = useQueryClient();
	return useMutation(
		trpc.monitoring.updateStories.mutationOptions({ onSuccess: () => invalidateStoryQueries(queryClient) }),
	);
}

/** True while any bulk change runs, including one started before the bar reset for a new selection. */
function useIsStoriesUpdating(): boolean {
	return useIsMutating({ mutationKey: trpc.monitoring.updateStories.mutationKey() }) > 0;
}

function invalidateStoryQueries(queryClient: ReturnType<typeof useQueryClient>) {
	return Promise.all(
		[trpc.monitoring, trpc.story, trpc.storyShare, trpc.storyFolder].map((router) =>
			queryClient.invalidateQueries({ queryKey: router.pathKey() }),
		),
	);
}

/**
 * Opens the story page when the admin can read it, otherwise the story in its chat replay,
 * which admins can already see. A private standalone story has no chat to replay.
 */
function OpenStoryButton({ story }: { story: StoryMonitoringRow }) {
	const access = useQuery({
		...trpc.story.resolve.queryOptions({ storyId: story.id }),
		retry: (failureCount, error) => error.data?.code !== 'NOT_FOUND' && failureCount < 2,
	});
	const isPrivate = access.error?.data?.code === 'NOT_FOUND';
	if (access.isSuccess) {
		return (
			<OpenLink>
				<Link to='/stories/$storyId' params={{ storyId: story.id }}>
					<ExternalLink className='size-3.5' />
					Open
				</Link>
			</OpenLink>
		);
	}
	if (isPrivate && story.chatId) {
		return (
			<OpenLink>
				<Link
					to='/settings/usage/replay/$chatId'
					params={{ chatId: story.chatId }}
					search={{ ...DEFAULT_USAGE_SEARCH, origin: 'stories', storySlug: story.slug }}
				>
					<ExternalLink className='size-3.5' />
					Open
				</Link>
			</OpenLink>
		);
	}
	return (
		<span title={describeOpenError(access.isError, isPrivate)}>
			<Button variant='outline' size='sm' disabled>
				<ExternalLink className='size-3.5' />
				Open
			</Button>
		</span>
	);
}

function OpenLink({ children }: { children: ReactNode }) {
	return (
		<Button variant='outline' size='sm' asChild>
			{children}
		</Button>
	);
}

function describeOpenError(isError: boolean, isPrivate: boolean): string {
	if (!isError) {
		return '';
	}
	return isPrivate
		? 'Private standalone story: only its owner and the people it is shared with can open it.'
		: 'The story could not be checked. Reopen the panel to try again.';
}

function AdminLiveSettingsDialog({
	storyId,
	settings,
	open,
	onOpenChange,
}: {
	storyId: string;
	settings: LiveSettings;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const update = useMutation(
		trpc.monitoring.updateStoryLiveSettings.mutationOptions({
			onSuccess: () => invalidateStoryQueries(queryClient),
		}),
	);
	return (
		<LiveStorySettingsDialog
			open={open}
			onOpenChange={onOpenChange}
			story={{ storyId }}
			{...settings}
			isUpdating={update.isPending}
			withDelivery={false}
			onSaveSettings={async (next) => {
				await update.mutateAsync({ storyId, ...next });
			}}
		/>
	);
}
