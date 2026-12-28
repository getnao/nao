import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { StorySummary } from '@/lib/story.utils';
import { mergeStorySummaries } from '@/lib/story.utils';
import { trpc } from '@/main';

const NO_SAVED_STORIES: { storySlug: string; title: string }[] = [];

/** The stories the conversation wrote, and the ones saved to it without a tool call, like an inline page kept as a story. */
export function useChatStories(chatId: string, messageStories: StorySummary[], enabled: boolean): StorySummary[] {
	const { data: savedStories = NO_SAVED_STORIES } = useQuery({
		...trpc.story.listStories.queryOptions({ chatId }),
		enabled,
	});
	return useMemo(() => mergeStorySummaries(messageStories, savedStories), [messageStories, savedStories]);
}
