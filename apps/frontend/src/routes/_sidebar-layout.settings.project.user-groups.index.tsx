import { createFileRoute, useNavigate } from '@tanstack/react-router';

import type { UserGroupsPageTab } from '@/components/settings/user-groups-table';
import { UserGroupsTable } from '@/components/settings/user-groups-table';
import { ReadOnlyProjectUsers } from '@/components/settings/project-users-table';
import { usePermissions } from '@/hooks/use-permissions';

export const Route = createFileRoute('/_sidebar-layout/settings/project/user-groups/')({
	staticData: {
		title: 'Users & Groups',
	},
	validateSearch: (search: Record<string, unknown>): { tab: UserGroupsPageTab } => ({
		tab: resolvePageTab(search.tab),
	}),
	component: UserGroupsPage,
});

function resolvePageTab(value: unknown): UserGroupsPageTab {
	return value === 'groups' || value === 'security' || value === 'users' ? value : 'users';
}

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
