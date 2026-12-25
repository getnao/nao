import { useCallback } from 'react';
import { LazyStoryViewer } from '@/components/side-panel/lazy-story-viewer';
import { useSidePanelActions } from '@/contexts/side-panel';

/** Opens a story of the user, from any of their chats, beside the conversation. */
export function useOpenStoryInSidePanel() {
	const { open } = useSidePanelActions();
	return useCallback(
		(story: { chatId: string; slug: string; tabIndex?: number }) => {
			open(<LazyStoryViewer chatId={story.chatId} storySlug={story.slug} initialTabIndex={story.tabIndex} />, {
				slug: story.slug,
				chatId: story.chatId,
			});
		},
		[open],
	);
}
