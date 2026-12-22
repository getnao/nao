import { createFileRoute } from '@tanstack/react-router';

import { StoryContentLoading } from '@/components/side-panel/story-content-loading';
import { StoryRouteError } from '@/components/story-access-error';
import { StoryRouteContent } from '@/components/story-route-content';

export const Route = createFileRoute('/_sidebar-layout/stories/$storyId')({
	component: StoryPage,
	pendingComponent: StoryContentLoading,
	errorComponent: StoryRouteError,
});

function StoryPage() {
	const { storyId } = Route.useParams();
	return <StoryRouteContent storyId={storyId} />;
}
