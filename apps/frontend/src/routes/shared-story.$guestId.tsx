import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { QueryDataMap } from '@/components/story-embeds';
import { GuestCodeForm, GuestStoryView } from '@/components/guest-story-page';
import { SharedStoryUnavailable } from '@/components/shared-story-unavailable';
import { Spinner } from '@/components/ui/spinner';
import { isNotFoundError } from '@/lib/trpc-error';
import { trpc } from '@/main';

export const Route = createFileRoute('/shared-story/$guestId')({
	component: SharedStoryGuestRoute,
});

function SharedStoryGuestRoute() {
	const { guestId } = Route.useParams();
	const queryClient = useQueryClient();
	const [codeSent, setCodeSent] = useState(false);
	const storyQuery = useQuery(trpc.storyGuest.get.queryOptions({ guestId }));
	const requestCode = useMutation(
		trpc.storyGuest.requestCode.mutationOptions({
			onSuccess: () => setCodeSent(true),
		}),
	);
	const verifyCode = useMutation(
		trpc.storyGuest.verifyCode.mutationOptions({
			onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.storyGuest.get.queryKey({ guestId }) }),
		}),
	);

	useEffect(() => {
		setCodeSent(false);
	}, [guestId]);

	let inner: ReactNode;
	if (storyQuery.isLoading) {
		inner = (
			<div className='flex min-h-[14rem] items-center justify-center py-10'>
				<Spinner />
			</div>
		);
	} else if (storyQuery.isError || !storyQuery.data) {
		inner = (
			<SharedStoryUnavailable
				message={
					storyQuery.isError && !isNotFoundError(storyQuery.error)
						? "This story couldn't be loaded. Try again in a moment."
						: 'This link is no longer valid.'
				}
			/>
		);
	} else if (storyQuery.data.verified) {
		inner = (
			<GuestStoryView
				guestId={guestId}
				story={{
					...storyQuery.data,
					queryData: storyQuery.data.queryData as QueryDataMap | null,
				}}
			/>
		);
	} else {
		inner = (
			<GuestCodeForm
				codeSent={codeSent}
				isSending={requestCode.isPending}
				isVerifying={verifyCode.isPending}
				error={verifyCode.error?.message ?? requestCode.error?.message}
				onSend={() => {
					verifyCode.reset();
					requestCode.mutate({ guestId });
				}}
				onVerify={(code) => verifyCode.mutate({ guestId, code })}
			/>
		);
	}

	return <div className='flex min-h-0 min-w-0 flex-1 flex-col'>{inner}</div>;
}
