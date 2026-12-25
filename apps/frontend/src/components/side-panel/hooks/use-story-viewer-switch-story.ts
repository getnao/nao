import { useCallback } from 'react';
import type { ReactNode } from 'react';
import { useSidePanelActions } from '@/contexts/side-panel';

interface UseStoryViewerSwitchStoryParams {
	chatId: string;
	renderStoryViewer: (storyId: string) => ReactNode;
}

export const useStoryViewerSwitchStory = ({ chatId, renderStoryViewer }: UseStoryViewerSwitchStoryParams) => {
	const { open: openSidePanel } = useSidePanelActions();

	const switchStory = useCallback(
		(storyId: string) => {
			openSidePanel(renderStoryViewer(storyId), { slug: storyId, chatId });
		},
		[openSidePanel, renderStoryViewer, chatId],
	);

	return {
		switchStory,
	};
};
