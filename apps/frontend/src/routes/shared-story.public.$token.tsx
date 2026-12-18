import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useMemo } from 'react';

import type { QueryDataMap } from '@/components/story-embeds';
import { GuestStoryPlaceholder, GuestStoryView } from '@/components/guest-story-page';
import { trpc } from '@/main';

export const Route = createFileRoute('/shared-story/public/$token')({
	component: PublicStoryRoute,
});

function PublicStoryRoute() {
	const { token } = Route.useParams();
	const access = useMemo(() => ({ publicToken: token }), [token]);
	const storyQuery = useQuery(trpc.storyGuest.get.queryOptions(access));
	const story = storyQuery.data;

	return (
		<div className='flex min-h-0 min-w-0 flex-1 flex-col'>
			{story?.verified ? (
				<GuestStoryView
					access={access}
					story={{ ...story, queryData: story.queryData as QueryDataMap | null }}
				/>
			) : (
				<GuestStoryPlaceholder isLoading={storyQuery.isLoading} error={storyQuery.error} />
			)}
		</div>
	);
}
