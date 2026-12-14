import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { createLocalStorage } from '@/lib/local-storage';

/** How many stories get a hint on their live toggle before the chat offers live mode on the story card instead. */
const LIVE_STORY_HINT_LIMIT = 3;

const hintedStoriesStorage = createLocalStorage<string[]>('nao-live-story-hinted-stories', []);
const listeners = new Set<() => void>();

/**
 * Points the live toggle of a story to live mode once. The story counts as hinted as soon as the hint shows, so leaving
 * the page while it is open never brings it back.
 */
export function useLiveStoryHint(storyId: string | null | undefined, isEligible: boolean) {
	const canHint = useSyncExternalStore(subscribe, () => !!storyId && shouldHintStory(storyId));
	const [shownStoryId, setShownStoryId] = useState<string | null>(null);

	useEffect(() => {
		if (isEligible && canHint && storyId) {
			markStoryHinted(storyId);
			setShownStoryId(storyId);
		}
	}, [isEligible, canHint, storyId]);

	const dismiss = useCallback(() => setShownStoryId(null), []);

	return { isOpen: isEligible && !!storyId && shownStoryId === storyId, dismiss };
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
	if (!shouldHintStory(storyId)) {
		return;
	}
	try {
		hintedStoriesStorage.set([...hintedStoriesStorage.get(), storyId]);
	} catch {
		return;
	}
	listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
