import { createFileRoute, useNavigate } from '@tanstack/react-router';

import type { UserGroupsPageTab } from '@/lib/settings-search-params';
import { UserGroupsTable } from '@/components/settings/user-groups-table';
import { ReadOnlyProjectUsers } from '@/components/settings/project-users-table';
import { usePermissions } from '@/hooks/use-permissions';
import { resolveUserGroupsPageTab } from '@/lib/settings-search-params';

export const Route = createFileRoute('/_sidebar-layout/settings/project/user-groups/')({
	staticData: {
		title: 'Users & Groups',
	},
	validateSearch: (search: Record<string, unknown>): { tab: UserGroupsPageTab } => ({
		tab: resolveUserGroupsPageTab(search.tab),
	}),
	component: UserGroupsPage,
});

function UserGroupsPage() {
	const { isAdmin } = usePermissions();
	const { tab } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });

	if (!isAdmin) {
		return <ReadOnlyProjectUsers />;
	}
	return (
		<UserGroupsTable
			tab={tab}
			onTabChange={(nextTab) => {
				void navigate({
					search: { tab: nextTab },
					replace: true,
				});
			}}
		/>
	);
}
