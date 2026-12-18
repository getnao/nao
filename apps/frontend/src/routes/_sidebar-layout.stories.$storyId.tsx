import { createFileRoute } from '@tanstack/react-router';

import { StoryById } from '@/components/story-by-id';
import { StoryContentLoading } from '@/components/side-panel/story-content-loading';
import { StoryRouteError } from '@/components/story-access-error';

export const Route = createFileRoute('/_sidebar-layout/stories/$storyId')({
	component: StoryPage,
	pendingComponent: StoryContentLoading,
	errorComponent: StoryRouteError,
});

function StoryPage() {
	const { storyId } = Route.useParams();
	return <StoryById storyId={storyId} />;
}
