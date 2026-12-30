import { useNavigate } from '@tanstack/react-router';

import type { ReplayCrumb } from '@/components/settings/replay-breadcrumb';
import type { UsageRouteSearch } from '@/components/settings/usage-route-search';
import { useInboxOrigin } from '@/hooks/use-inbox-origin';

const ORIGIN_LABELS = {
	recommendations: 'Recommendations',
	tests: 'File Explorer',
	monitoring: 'Monitoring',
	stories: 'Stories',
} as const;

/** The pages a replay was opened from, so the breadcrumb can name them and lead back to them. */
export function useReplayOrigin(usageSearch: UsageRouteSearch): ReplayCrumb[] {
	const navigate = useNavigate();
	const inboxOrigin = useInboxOrigin();

	if (inboxOrigin) {
		const inboxCrumb = { label: 'Inbox', onClick: inboxOrigin.goToInbox };
		return inboxOrigin.goToReview
			? [inboxCrumb, { label: 'Review', onClick: inboxOrigin.goToReview }]
			: [inboxCrumb];
	}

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
		navigate({
			to: '/settings/usage',
			search: usageSearch,
			replace: true,
		});
	};

	return [{ label: usageSearch.origin ? ORIGIN_LABELS[usageSearch.origin] : 'Usage & Costs', onClick: goBack }];
}
