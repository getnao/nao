import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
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

function invalidateStory(queryClient: QueryClient, { chatId, storySlug }: { chatId: string; storySlug: string }) {
	queryClient.invalidateQueries({ queryKey: trpc.story.listVersions.queryKey({ chatId, storySlug }) });
	queryClient.invalidateQueries({ queryKey: trpc.story.getCustomVersion.queryKey({ chatId, storySlug }) });
	queryClient.invalidateQueries({ queryKey: trpc.story.getLatest.queryKey({ chatId, storySlug }) });
	queryClient.invalidateQueries({ queryKey: trpc.story.listAll.queryKey() });
}
