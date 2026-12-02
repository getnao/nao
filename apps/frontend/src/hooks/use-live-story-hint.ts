import { useCallback, useSyncExternalStore } from 'react';
import { createLocalStorage } from '@/lib/local-storage';

/** How many stories get a hint on their live toggle before the chat offers live mode on the story card instead. */
const LIVE_STORY_HINT_LIMIT = 3;

const hintedStoriesStorage = createLocalStorage<string[]>('nao-live-story-hinted-stories', []);
const listeners = new Set<() => void>();

/** Whether the live toggle of this story should still point the user to live mode, and how to retire the hint. */
export function useLiveStoryHint(storyId: string | null | undefined) {
	const isOpen = useSyncExternalStore(subscribe, () => !!storyId && shouldHintStory(storyId));

	const dismiss = useCallback(() => {
		if (storyId && shouldHintStory(storyId)) {
			markStoryHinted(storyId);
		}
	}, [storyId]);

	return { isOpen, dismiss };
}

/** True once the user saw the hint on enough stories to know where live mode lives. */
export function useIsLiveStoryHintDone(): boolean {
	return useSyncExternalStore(subscribe, () => hintedStoriesStorage.get().length >= LIVE_STORY_HINT_LIMIT);
}

function shouldHintStory(storyId: string): boolean {
	const hintedStories = hintedStoriesStorage.get();
	return hintedStories.length < LIVE_STORY_HINT_LIMIT && !hintedStories.includes(storyId);
}

function markStoryHinted(storyId: string) {
	hintedStoriesStorage.set([...hintedStoriesStorage.get(), storyId]);
	listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
