import { createFileRoute, useNavigate } from '@tanstack/react-router';

import { SubagentReplayPanel } from '@/components/settings/subagent-replay-panel';
import { validateUsageSearch } from '@/components/settings/usage-route-search';
import { keepInboxOrigin } from '@/hooks/use-inbox-origin';
import { useReplayOrigin } from '@/hooks/use-replay-origin';
import { requireContextAdminOrAdmin } from '@/lib/route-guards';

export const Route = createFileRoute('/_sidebar-layout/settings/usage/replay/$chatId_/subagent/$toolCallId')({
	beforeLoad: requireContextAdminOrAdmin,
	validateSearch: validateUsageSearch,
	component: SubagentReplayRoute,
});

function SubagentReplayRoute() {
	const { chatId, toolCallId } = Route.useParams();
	const usageSearch = Route.useSearch();
	const navigate = useNavigate();
	const originCrumbs = useReplayOrigin(usageSearch);

	return (
		<SubagentReplayPanel
			chatId={chatId}
			toolCallId={toolCallId}
			originCrumbs={originCrumbs}
			onBackToChat={() => {
				navigate({
					to: '/settings/usage/replay/$chatId',
					params: { chatId },
					search: { ...usageSearch, highlight: undefined, targetId: toolCallId },
					state: keepInboxOrigin,
					replace: true,
				});
			}}
		/>
	);
}
