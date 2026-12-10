import type { QueryClient } from '@tanstack/react-query';

import { trpc } from '@/main';

export async function invalidateExplorerQueries(queryClient: QueryClient): Promise<void> {
	await Promise.all([
		queryClient.invalidateQueries({ queryKey: trpc.contextExplorer.getRepositoryStatus.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.contextExplorer.getChangedFiles.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.contextExplorer.suggestBranchName.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.contextExplorer.getLiveContextPullHistory.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.contextExplorer.getFileTree.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.contextExplorer.readFile.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.contextExplorer.getFileDiff.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.contextExplorer.searchContent.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.contextExplorer.getFileSummaries.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.contextExplorer.getRecentChanges.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.project.getWarehouseConfigSummaries.queryKey() }),
	]);
}

export async function invalidateRecommendationQueries(queryClient: QueryClient): Promise<void> {
	await queryClient.invalidateQueries({ queryKey: trpc.contextRecommendation.pathKey() });
}

/** Personal skills and share requests, with the context files an accepted request adds. */
export async function invalidateSkillQueries(queryClient: QueryClient): Promise<void> {
	await Promise.all([
		queryClient.invalidateQueries({ queryKey: trpc.skill.pathKey() }),
		invalidateExplorerQueries(queryClient),
	]);
}
