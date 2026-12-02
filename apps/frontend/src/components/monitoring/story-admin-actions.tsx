import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarClock, ExternalLink, Loader2 } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import type { StoryMonitoringRow } from '@nao/backend/story-monitoring';
import { LiveStorySettingsDialog } from '@/components/side-panel/live-story-settings-dialog';
import { Button } from '@/components/ui/button';
import { DEFAULT_USAGE_SEARCH } from '@/components/settings/usage-route-search';
import { trpc } from '@/main';

interface LiveSettings {
	isLive: boolean;
	isLiveTextDynamic: boolean;
	cacheSchedule: string | null;
	cacheScheduleDescription: string | null;
}

/** Lets an admin open a story from Monitoring and change or stop its refresh schedule. */
export function StoryAdminActions({ story }: { story: StoryMonitoringRow }) {
	const storyId = story.id;
	const [isScheduleOpen, setIsScheduleOpen] = useState(false);
	const settings = useQuery(trpc.monitoring.getStoryLiveSettings.queryOptions({ storyId }));
	return (
		<>
			<OpenStoryButton story={story} />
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
		</>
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
			onSuccess: () =>
				Promise.all(
					[trpc.monitoring, trpc.story, trpc.storyShare].map((router) =>
						queryClient.invalidateQueries({ queryKey: router.pathKey() }),
					),
				),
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
