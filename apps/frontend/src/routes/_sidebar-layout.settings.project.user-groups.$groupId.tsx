import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ChevronLeft } from 'lucide-react';
import { useEffect } from 'react';

import type { UserGroupEditorTab } from '@/components/settings/user-group-editor';
import { UserGroupEditor } from '@/components/settings/user-group-editor';
import { requireAdmin } from '@/lib/route-guards';
import { trpc } from '@/main';

export const Route = createFileRoute('/_sidebar-layout/settings/project/user-groups/$groupId')({
	beforeLoad: requireAdmin,
	validateSearch: (search: Record<string, unknown>): { tab: UserGroupEditorTab } => ({
		tab: resolveEditorTab(search.tab),
	}),
	component: UserGroupDetailPage,
});

function resolveEditorTab(value: unknown): UserGroupEditorTab {
	if (value === 'security') {
		return 'context';
	}
	return value === 'features' ||
		value === 'llm-access' ||
		value === 'context' ||
		value === 'mcp' ||
		value === 'skills' ||
		value === 'folders' ||
		value === 'budget' ||
		value === 'advanced' ||
		value === 'sso'
		? value
		: 'features';
}

function UserGroupDetailPage() {
	const { groupId } = Route.useParams();
	const { tab } = Route.useSearch();
	const navigate = Route.useNavigate();
	const overview = useQuery(trpc.userGroup.overview.queryOptions());
	const configStatus = useQuery(trpc.userGroup.configStatus.queryOptions());
	const group = groupId === 'new' ? 'new' : overview.data?.groups.find((candidate) => candidate.id === groupId);
	const readOnly = configStatus.data?.mode === 'code';

	useEffect(() => {
		if (
			(readOnly && groupId === 'new') ||
			(groupId !== 'new' && overview.data && (!group || (group !== 'new' && group.isLocked)))
		) {
			void navigate({
				to: '/settings/project/user-groups',
				search: { tab: 'groups' },
				replace: true,
			});
		}
	}, [group, groupId, navigate, overview.data, readOnly]);

	if (overview.isLoading || configStatus.isLoading) {
		return <div className='text-sm text-muted-foreground'>Loading group...</div>;
	}
	if (overview.isError || configStatus.isError) {
		return <div className='text-sm text-destructive'>Failed to load User Groups.</div>;
	}
	if (!group || (group !== 'new' && group.isLocked)) {
		return null;
	}

	const navigateToList = () => {
		void navigate({
			to: '/settings/project/user-groups',
			search: { tab: 'groups' },
		});
	};

	return (
		<div className='flex flex-col gap-6'>
			<Link
				to='/settings/project/user-groups'
				search={{ tab: 'groups' }}
				className='inline-flex w-fit items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground'
			>
				<ChevronLeft className='size-3.5' />
				User Groups
			</Link>
			<h2 className='text-lg font-semibold text-foreground'>{group === 'new' ? 'New group' : group.name}</h2>
			{readOnly && (
				<p className='rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground'>
					This group is managed by groups.yaml. Edit and deploy that file to make changes. LLM access, team
					folders and budgets stay editable here.
				</p>
			)}
			<UserGroupEditor
				group={group}
				readOnly={readOnly}
				activeTab={tab}
				onTabChange={(nextTab) => {
					void navigate({
						search: { tab: nextTab },
						replace: true,
					});
				}}
				onCancelNew={navigateToList}
				onCreated={(createdGroup) => {
					void navigate({
						to: '/settings/project/user-groups/$groupId',
						params: { groupId: createdGroup.id },
						search: { tab },
						replace: true,
					});
				}}
				onDeleted={navigateToList}
			/>
		</div>
	);
}
