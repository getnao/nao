import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert } from 'lucide-react';

import type { ShareTarget } from '@/hooks/use-share-target';
import { DeclineRequestButton } from '@/components/decline-request-button';
import { Button } from '@/components/ui/button';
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
		<div
			role='status'
			className='flex flex-wrap items-center gap-3 border-b bg-muted/50 px-4 py-2 text-xs text-muted-foreground md:px-6'
		>
			<div className='flex min-w-0 flex-1 items-center gap-1.5'>
				<ShieldAlert className='size-3 shrink-0' strokeWidth={2.25} />
				<span>
					<span className='font-medium text-foreground'>
						Sharing this story with {ownerName}'s row-level data rights needs your approval.
					</span>{' '}
					Viewers would see {ownerName}'s rows, not their own. Until you approve, they see their own.
				</span>
			</div>
			<RowSecurityReviewActions storyId={model.storyId} onReviewed={commands.invalidate} />
		</div>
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
			<DeclineRequestButton
				disabled={review.isPending}
				onDecline={(note) => review.mutate({ storyId, isApproved: false, note })}
			/>
			<Button
				size='pill'
				className='text-sm'
				disabled={review.isPending}
				onClick={() => review.mutate({ storyId, isApproved: true })}
			>
				Approve
			</Button>
		</div>
	);
}
