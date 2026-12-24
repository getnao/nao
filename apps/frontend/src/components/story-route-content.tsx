import { useSuspenseQuery } from '@tanstack/react-query';

import { CustomStoryPreviewPage, StandaloneCustomStoryPage } from '@/components/custom-story/custom-story-page';
import { OwnedStoryPage } from '@/components/owned-story-page';
import { SharedStoryPage } from '@/components/shared-story-page';
import { StandaloneStoryPage } from '@/components/standalone-story-page';
import { trpc } from '@/main';

export function StoryRouteContent({ storyId, isReadonly = false }: { storyId: string; isReadonly?: boolean }) {
	const { data: story } = useSuspenseQuery(trpc.story.resolve.queryOptions({ storyId }));

	const editableChatId = editableStoryChatId(story);
	if (editableChatId && story.format === 'custom') {
		return (
			<CustomStoryPreviewPage
				key={storyId}
				chatId={editableChatId}
				storySlug={story.slug}
				isOwner={story.isOwner}
				isReadonly={isReadonly}
			/>
		);
	}

	if (editableChatId) {
		return (
			<OwnedStoryPage
				key={storyId}
				chatId={editableChatId}
				storySlug={story.slug}
				isOwner={story.isOwner}
				isReadonly={isReadonly}
			/>
		);
	}

	if (!story.isOwner) {
		return <SharedStoryPage key={storyId} storyId={storyId} isReadonly={isReadonly} />;
	}

	if (story.format === 'custom') {
		return <StandaloneCustomStoryPage key={storyId} storyId={storyId} isReadonly={isReadonly} />;
	}

	return <StandaloneStoryPage key={storyId} storyId={storyId} isReadonly={isReadonly} />;
}

function editableStoryChatId(story: {
	chatId: string | null;
	canEdit: boolean;
	isOwner: boolean;
	isArchived: boolean;
}) {
	if (!story.chatId || !story.canEdit) {
		return null;
	}
	return story.isOwner || !story.isArchived ? story.chatId : null;
}
