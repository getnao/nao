import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

import type { QueryDataMap } from '@/components/story-embeds';
import { GuestCodeForm, GuestStoryPlaceholder, GuestStoryView } from '@/components/guest-story-page';
import { trpc } from '@/main';

export const Route = createFileRoute('/shared-story/$guestId')({
	component: SharedStoryGuestRoute,
});

function SharedStoryGuestRoute() {
	const { guestId } = Route.useParams();
	const access = useMemo(() => ({ guestId }), [guestId]);
	const queryClient = useQueryClient();
	const [codeSent, setCodeSent] = useState(false);
	const storyQuery = useQuery(trpc.storyGuest.get.queryOptions(access));
	const requestCode = useMutation(
		trpc.storyGuest.requestCode.mutationOptions({
			onSuccess: () => setCodeSent(true),
		}),
	);
	const verifyCode = useMutation(
		trpc.storyGuest.verifyCode.mutationOptions({
			onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.storyGuest.get.queryKey(access) }),
		}),
	);

	useEffect(() => {
		setCodeSent(false);
	}, [guestId]);

	let inner: ReactNode;
	if (storyQuery.isLoading || storyQuery.isError || !storyQuery.data) {
		inner = <GuestStoryPlaceholder isLoading={storyQuery.isLoading} error={storyQuery.error} />;
	} else if (storyQuery.data.verified) {
		inner = (
			<GuestStoryView
				access={access}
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
