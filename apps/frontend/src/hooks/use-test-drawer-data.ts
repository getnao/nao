import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';

import { ACTIVE_RUN_REFETCH_MS, buildRunQueue, isActiveRun } from '@/components/settings/test-run-types';
import { useTestSuite } from '@/hooks/use-upstream-context';
import { trpc } from '@/main';

/**
 * The runs, tests and draft the drawer needs, kept fresh: runs are polled while one is active, and what depends on
 * their outcome or on the saved files is refetched when those change. The draft loads even while the drawer is
 * collapsed, as its bar offers to compare the changes with production.
 */
export function useTestDrawerData() {
	const queryClient = useQueryClient();
	const runs = useQuery({
		...trpc.testRun.listRuns.queryOptions(),
		refetchInterval: (query) => (query.state.data?.some(isActiveRun) ? ACTIVE_RUN_REFETCH_MS : false),
	});
	const draftContext = useQuery(trpc.testRun.getDraftContext.queryOptions());
	const suite = useTestSuite();
	const changedFilesUpdatedAt = useQuery({
		...trpc.contextExplorer.getChangedFiles.queryOptions(),
		enabled: false,
	}).dataUpdatedAt;
	const runQueue = buildRunQueue(runs.data ?? [], suite.data?.settings.maxConcurrentThreads ?? null);
	const activeRunIds = runQueue.runs.map((run) => run.id).join(',');
	const previousActiveRunIds = useRef(activeRunIds);

	useEffect(() => {
		void queryClient.invalidateQueries({ queryKey: trpc.testRun.getDraftContext.queryKey() });
	}, [changedFilesUpdatedAt, queryClient]);

	/** A run ended once one of the previous active runs is no longer active. */
	useEffect(() => {
		const activeIds = new Set(activeRunIds.split(','));
		if (previousActiveRunIds.current.split(',').some((id) => id && !activeIds.has(id))) {
			void queryClient.invalidateQueries({ queryKey: trpc.testRun.listTests.queryKey() });
			void queryClient.invalidateQueries({ queryKey: trpc.testRun.getTestHistory.queryKey() });
			void queryClient.invalidateQueries({ queryKey: trpc.testRun.getRun.queryKey() });
		}
		previousActiveRunIds.current = activeRunIds;
	}, [activeRunIds, queryClient]);

	const invalidateRuns = useCallback(() => {
		void queryClient.invalidateQueries({ queryKey: trpc.testRun.listRuns.queryKey() });
		void queryClient.invalidateQueries({ queryKey: trpc.testRun.getTestHistory.queryKey() });
	}, [queryClient]);

	return {
		runs: runs.data,
		runQueue,
		draft: draftContext.data?.status === 'available' ? draftContext.data : null,
		tests: suite.data?.tests,
		invalidateRuns,
	};
}
