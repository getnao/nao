import { useCallback } from 'react';

import { LazyStoryViewer } from '@/components/side-panel/lazy-story-viewer';
import { useSidePanel } from '@/contexts/side-panel';
import { useKeyboardShortcuts } from '@/hooks/use-keyboard-shortcuts';

export function ChatStoryShortcut({ chatId, latestStorySlug }: { chatId: string; latestStorySlug?: string }) {
	const sidePanel = useSidePanel();
	const handleToggleStoryPanel = useCallback(() => {
		if (sidePanel.isVisible) {
			sidePanel.close();
			return;
		}
		if (!latestStorySlug) {
			return;
		}
		sidePanel.open(<LazyStoryViewer chatId={chatId} storySlug={latestStorySlug} />, {
			slug: latestStorySlug,
			chatId,
		});
	}, [chatId, latestStorySlug, sidePanel]);

	useKeyboardShortcuts({
		'toggle-story-chat': sidePanel.isVisible || latestStorySlug ? handleToggleStoryPanel : undefined,
	});

	return null;
}
