import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarClock, ExternalLink, Loader2 } from 'lucide-react';
import { useState } from 'react';

import { LiveStorySettingsDialog } from '@/components/side-panel/live-story-settings-dialog';
import { Button } from '@/components/ui/button';
import { trpc } from '@/main';

interface LiveSettings {
	isLive: boolean;
	isLiveTextDynamic: boolean;
	cacheSchedule: string | null;
	cacheScheduleDescription: string | null;
}

/** Lets an admin open a story from Monitoring and change or stop its refresh schedule. */
export function StoryAdminActions({ storyId }: { storyId: string }) {
	const [isScheduleOpen, setIsScheduleOpen] = useState(false);
	const settings = useQuery(trpc.monitoring.getStoryLiveSettings.queryOptions({ storyId }));
	return (
		<>
			<OpenStoryButton storyId={storyId} />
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

/** Opens only what the admin could already read: a private story stays with its owner. */
function OpenStoryButton({ storyId }: { storyId: string }) {
	const access = useQuery({
		...trpc.story.resolve.queryOptions({ storyId }),
		retry: (failureCount, error) => error.data?.code !== 'NOT_FOUND' && failureCount < 2,
	});
	if (!access.isSuccess) {
		return (
			<span title={access.isError ? describeOpenError(access.error.data?.code) : ''}>
				<Button variant='outline' size='sm' disabled>
					<ExternalLink className='size-3.5' />
					Open
				</Button>
			</span>
		);
	}
	return (
		<Button variant='outline' size='sm' asChild>
			<Link to='/stories/$storyId' params={{ storyId }}>
				<ExternalLink className='size-3.5' />
				Open
			</Link>
		</Button>
	);
}

function describeOpenError(code: string | undefined): string {
	return code === 'NOT_FOUND'
		? 'Private: only its owner and the people it is shared with can open it.'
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
