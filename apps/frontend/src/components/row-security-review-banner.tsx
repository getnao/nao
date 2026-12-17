import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert } from 'lucide-react';

import type { ShareTarget } from '@/hooks/use-share-target';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { usePermissions } from '@/hooks/use-permissions';
import { useShareTarget } from '@/hooks/use-share-target';
import { trpc } from '@/main';

/** Lets an admin approve or decline, from the story itself, sharing it with its owner's row-level data rights. */
export function RowSecurityReviewBanner({ target }: { target: ShareTarget }) {
	const { isAdmin } = usePermissions();
	const { model, commands } = useShareTarget(target, isAdmin);
	if (!isAdmin || !model?.storyId || model.rowSecurity?.bypass !== 'pending') {
		return null;
	}
	const ownerName = model.owner?.name ?? 'The owner';
	return (
		<Callout
			variant='warning'
			icon={ShieldAlert}
			className='items-center rounded-none border-x-0 border-t-0 px-4 py-2 text-sm md:px-6'
			role='status'
		>
			<div className='flex min-h-8 flex-wrap items-center gap-3'>
				<div className='min-w-0 flex-1'>
					<span className='font-medium text-foreground'>
						Sharing this story with {ownerName}'s row-level data rights needs your approval.
					</span>{' '}
					<span className='text-muted-foreground'>
						Viewers would see {ownerName}'s rows, not their own. Until you approve, they see their own.
					</span>
				</div>
				<RowSecurityReviewActions storyId={model.storyId} onReviewed={commands.invalidate} />
			</div>
		</Callout>
	);
}

export function RowSecurityReviewActions({
	storyId,
	onReviewed,
}: {
	storyId: string;
	onReviewed: (isApproved: boolean) => Promise<unknown>;
}) {
	const queryClient = useQueryClient();
	const review = useMutation(
		trpc.storyShare.reviewRowSecurityBypass.mutationOptions({
			onSuccess: (_data, { isApproved }) =>
				Promise.all([
					onReviewed(isApproved),
					queryClient.invalidateQueries({ queryKey: trpc.storyShare.pathKey() }),
				]),
		}),
	);
	return (
		<div className='flex items-center justify-end gap-2'>
			{review.error && <span className='flex-1 text-xs text-destructive'>{review.error.message}</span>}
			<Button
				variant='outline'
				size='sm'
				className='rounded-full'
				disabled={review.isPending}
				onClick={() => review.mutate({ storyId, isApproved: false })}
			>
				Decline
			</Button>
			<Button
				size='sm'
				className='rounded-full'
				disabled={review.isPending}
				onClick={() => review.mutate({ storyId, isApproved: true })}
			>
				Approve
			</Button>
		</div>
	);
}
