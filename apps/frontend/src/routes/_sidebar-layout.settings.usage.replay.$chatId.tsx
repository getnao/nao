import { createFileRoute } from '@tanstack/react-router';

import { ChatsReplayPanel } from '@/components/settings/chats-replay-panel';
import { validateUsageSearch } from '@/components/settings/usage-route-search';
import { useReplayOrigin } from '@/hooks/use-replay-origin';
import { requireContextAdminOrAdmin } from '@/lib/route-guards';

export const Route = createFileRoute('/_sidebar-layout/settings/usage/replay/$chatId')({
	beforeLoad: requireContextAdminOrAdmin,
	validateSearch: validateUsageSearch,
	component: ChatReplayRoute,
});

function ChatReplayRoute() {
	const { chatId } = Route.useParams();
	const usageSearch = Route.useSearch();
	const originCrumbs = useReplayOrigin(usageSearch);

	return (
		<ChatsReplayPanel
			chatId={chatId}
			originCrumbs={originCrumbs}
			highlightOnLoad={usageSearch.highlight}
			targetId={usageSearch.targetId}
			storySlug={usageSearch.storySlug}
		/>
	);
}
