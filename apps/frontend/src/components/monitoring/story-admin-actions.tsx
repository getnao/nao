import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarClock, ExternalLink } from 'lucide-react';
import { useState } from 'react';

import { LiveStorySettingsDialog } from '@/components/side-panel/live-story-settings-dialog';
import { Button } from '@/components/ui/button';
import { trpc } from '@/main';

/** Lets an admin open a story from Monitoring and change or stop its refresh schedule. */
export function StoryAdminActions({ storyId }: { storyId: string }) {
	const [isScheduleOpen, setIsScheduleOpen] = useState(false);
	return (
		<>
			<OpenStoryButton storyId={storyId} />
			<Button variant='outline' size='sm' onClick={() => setIsScheduleOpen(true)}>
				<CalendarClock className='size-3.5' />
				Schedule
			</Button>
			<AdminLiveSettingsDialog storyId={storyId} open={isScheduleOpen} onOpenChange={setIsScheduleOpen} />
		</>
	);
}

/** Opens only what the admin could already read: a private story stays with its owner. */
function OpenStoryButton({ storyId }: { storyId: string }) {
	const access = useQuery({ ...trpc.story.resolve.queryOptions({ storyId }), retry: false });
	if (!access.isSuccess) {
		return (
			<span title={access.isError ? 'Private: only its owner and the people it is shared with can open it.' : ''}>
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

function AdminLiveSettingsDialog({
	storyId,
	open,
	onOpenChange,
}: {
	storyId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const settings = useQuery({ ...trpc.monitoring.getStoryLiveSettings.queryOptions({ storyId }), enabled: open });
	const update = useMutation(
		trpc.monitoring.updateStoryLiveSettings.mutationOptions({
			onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.monitoring.pathKey() }),
		}),
	);
	if (!settings.data) {
		return null;
	}
	return (
		<LiveStorySettingsDialog
			open={open}
			onOpenChange={onOpenChange}
			story={{ storyId }}
			{...settings.data}
			isUpdating={update.isPending}
			withDelivery={false}
			onSaveSettings={async (next) => {
				await update.mutateAsync({ storyId, ...next });
			}}
		/>
	);
}
