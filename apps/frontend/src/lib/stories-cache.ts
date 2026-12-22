import type { QueryClient } from '@tanstack/react-query';

import { trpc } from '@/main';

export function invalidateStoriesCaches(queryClient: QueryClient): void {
	void queryClient.invalidateQueries({ queryKey: trpc.storyFolder.listTree.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.storyFolder.listItems.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.listAll.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.listStandalone.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.listArchived.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.listStandaloneArchived.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.listSharedArchived.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.storyShare.list.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.favorite.list.queryKey() });
}

export function invalidateStoryArchiveCaches(queryClient: QueryClient): void {
	invalidateStoriesCaches(queryClient);
	void queryClient.invalidateQueries({ queryKey: trpc.story.resolve.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.listVersions.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.getLatest.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.getCustomVersion.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.getStandalone.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.standaloneCustomStory.listVersions.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.storyShare.get.queryKey() });
}

export function invalidateStoryPlacementCaches(queryClient: QueryClient): void {
	invalidateStoriesCaches(queryClient);
	void queryClient.invalidateQueries({ queryKey: trpc.storyShare.getSharedStoryInfo.queryKey() });
}

export function invalidateStoryOwnershipCaches(queryClient: QueryClient): void {
	invalidateStoryPlacementCaches(queryClient);
	void queryClient.invalidateQueries({ queryKey: trpc.story.resolve.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.storyShare.getShareSettings.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.listTransferRecipients.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.listVersions.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.listStories.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.getLatest.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.getCustomVersion.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.getStandalone.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.listStandaloneVersions.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.standaloneCustomStory.listVersions.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.standaloneCustomStory.getVersion.queryKey() });
}

export function invalidateStoryTitleCaches(queryClient: QueryClient): void {
	invalidateStoriesCaches(queryClient);
	void queryClient.invalidateQueries({ queryKey: trpc.story.listVersions.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.listStories.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.getLatest.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.getCustomVersion.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.story.getStandalone.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.standaloneCustomStory.listVersions.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.standaloneCustomStory.getVersion.queryKey() });
	void queryClient.invalidateQueries({ queryKey: trpc.storyShare.get.queryKey() });
}
