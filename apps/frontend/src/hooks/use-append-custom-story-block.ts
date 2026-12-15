import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { trpc } from '@/main';

export function useAppendCustomStoryBlock() {
	const queryClient = useQueryClient();
	return useMutation(
		trpc.story.appendCustomStoryBlock.mutationOptions({
			onSuccess: (_data, story) => {
				invalidateCustomStory(queryClient, story);
			},
		}),
	);
}

export function useAddChatImageToStory() {
	const queryClient = useQueryClient();
	return useMutation(
		trpc.story.addChatImage.mutationOptions({
			onSuccess: ({ chatId, storySlug }) => {
				invalidateCustomStory(queryClient, { chatId, storySlug });
				queryClient.invalidateQueries({ queryKey: trpc.story.getLatest.queryKey({ chatId, storySlug }) });
			},
		}),
	);
}

function invalidateCustomStory(queryClient: QueryClient, { chatId, storySlug }: { chatId: string; storySlug: string }) {
	queryClient.invalidateQueries({ queryKey: trpc.story.listVersions.queryKey({ chatId, storySlug }) });
	queryClient.invalidateQueries({ queryKey: trpc.story.getCustomVersion.queryKey({ chatId, storySlug }) });
	queryClient.invalidateQueries({ queryKey: trpc.story.listAll.queryKey() });
}
