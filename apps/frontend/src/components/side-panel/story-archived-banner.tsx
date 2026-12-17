import { ArchiveRestoreIcon } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useMcpAppHost } from '@/lib/mcp-app-session';
import { invalidateStoryArchiveCaches } from '@/lib/stories-cache';
import { requestAskWithText } from '@/stores/ask-bar';
import { trpc } from '@/main';

interface ArchivedBannerProps {
	chatId: string;
	storySlug: string;
	className?: string;
}

/** In a conversation, unarchiving is asked of the assistant, since the view there cannot change the story. */
export function ArchivedBanner({ chatId, storySlug, className }: ArchivedBannerProps) {
	const queryClient = useQueryClient();
	const host = useMcpAppHost();

	const unarchiveMutation = useMutation(
		trpc.story.unarchive.mutationOptions({ onSuccess: () => invalidateStoryArchiveCaches(queryClient) }),
	);

	return (
		<div className={cn('flex items-center justify-between gap-3 border-b bg-muted/50 px-4 py-2', className)}>
			<span className='text-xs text-muted-foreground'>This story has been archived.</span>
			{(!host || host.canAsk) && (
				<Button
					variant='outline'
					size='sm'
					className='gap-1.5 shrink-0 rounded-full'
					onClick={() =>
						host
							? requestAskWithText('Unarchive this story')
							: unarchiveMutation.mutate({ chatId, storySlug })
					}
					disabled={unarchiveMutation.isPending}
				>
					<ArchiveRestoreIcon className='size-3' />
					<span>Unarchive</span>
				</Button>
			)}
		</div>
	);
}
