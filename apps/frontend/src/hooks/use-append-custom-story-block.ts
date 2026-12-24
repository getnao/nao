import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { invalidateStoriesCaches } from '@/lib/stories-cache';
import { trpc } from '@/main';

export function useAddChatImageToStory() {
	const queryClient = useQueryClient();
	return useMutation(
		trpc.story.addChatImage.mutationOptions({
			onSuccess: (story) => invalidateStory(queryClient, story),
		}),
	);
}

export function useAddChatChartToStory() {
	const queryClient = useQueryClient();
	return useMutation(
		trpc.story.addChatChart.mutationOptions({
			onSuccess: (story) => invalidateStory(queryClient, story),
		}),
	);
}

/** A standalone story gets a chat when something is added to it, so its standalone pages and the lists refresh too. */
function invalidateStory(queryClient: QueryClient, { chatId, storySlug }: { chatId: string; storySlug: string }) {
	invalidateStoriesCaches(queryClient);
	queryClient.invalidateQueries({ queryKey: trpc.story.listVersions.queryKey({ chatId, storySlug }) });
	queryClient.invalidateQueries({ queryKey: trpc.story.getCustomVersion.queryKey({ chatId, storySlug }) });
	queryClient.invalidateQueries({ queryKey: trpc.story.getLatest.queryKey({ chatId, storySlug }) });
	queryClient.invalidateQueries({ queryKey: trpc.story.resolve.queryKey() });
	queryClient.invalidateQueries({ queryKey: trpc.story.getStandalone.queryKey() });
	queryClient.invalidateQueries({ queryKey: trpc.story.listStandaloneVersions.queryKey() });
	queryClient.invalidateQueries({ queryKey: trpc.standaloneCustomStory.listVersions.queryKey() });
	queryClient.invalidateQueries({ queryKey: trpc.standaloneCustomStory.getVersion.queryKey() });
}
