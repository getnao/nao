import { useNavigate } from '@tanstack/react-router';

import type { ReplayCrumb } from '@/components/settings/replay-breadcrumb';
import type { UsageRouteSearch } from '@/components/settings/usage-route-search';

const ORIGIN_LABELS = {
	recommendations: 'Recommendations',
	tests: 'File Explorer',
	monitoring: 'Monitoring',
	stories: 'Stories',
	inbox: 'Inbox',
} as const;

/** The page a replay was opened from, so the breadcrumb can name it and lead back to it. */
export function useReplayOrigin(usageSearch: UsageRouteSearch): ReplayCrumb[] {
	const navigate = useNavigate();

	const goBack = () => {
		if (usageSearch.origin === 'recommendations') {
			navigate({
				to: '/settings/recommendations',
				search: { tab: usageSearch.recoTab, openChats: usageSearch.recoId },
				replace: true,
			});
			return;
		}
		if (usageSearch.origin === 'tests') {
			navigate({ to: '/settings/context-explorer', search: { testRun: usageSearch.testRunId }, replace: true });
			return;
		}
		if (usageSearch.origin === 'monitoring') {
			navigate({
				to: '/settings/monitoring/automations',
				search: { range: usageSearch.monitoringRange },
				replace: true,
			});
			return;
		}
		if (usageSearch.origin === 'stories') {
			navigate({ to: '/settings/monitoring/stories', replace: true });
			return;
		}
		if (usageSearch.origin === 'inbox') {
			navigate({ to: '/inbox', search: { review: usageSearch.inboxReview }, replace: true });
			return;
		}
		navigate({
			to: '/settings/usage',
			search: usageSearch,
			replace: true,
		});
	};

	if (usageSearch.origin === 'inbox' && usageSearch.inboxReview) {
		return [
			{ label: ORIGIN_LABELS.inbox, onClick: () => navigate({ to: '/inbox', replace: true }) },
			{ label: 'Review', onClick: goBack },
		];
	}
	return [{ label: usageSearch.origin ? ORIGIN_LABELS[usageSearch.origin] : 'Usage & Costs', onClick: goBack }];
}
