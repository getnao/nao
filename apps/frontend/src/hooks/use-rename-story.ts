import { useMutation, useQueryClient } from '@tanstack/react-query';

import { invalidateStoryTitleCaches } from '@/lib/stories-cache';
import { trpc } from '@/main';

export function useRenameStory() {
	const queryClient = useQueryClient();

	return useMutation(
		trpc.story.rename.mutationOptions({
			onSuccess: () => invalidateStoryTitleCaches(queryClient),
		}),
	);
}
