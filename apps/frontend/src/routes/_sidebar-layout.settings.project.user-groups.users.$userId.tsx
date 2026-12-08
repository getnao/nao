import {
	EMPTY_PROJECT_COLUMN_SECURITY,
	EMPTY_PROJECT_ROW_SECURITY,
	normalizeProjectColumnSecurity,
	normalizeProjectRowSecurity,
} from '@nao/shared';
import { DEFAULT_SEMANTIC_LAYER_MODE } from '@nao/shared/types';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ChevronLeft } from 'lucide-react';
import { useEffect } from 'react';

import type { UserGroupUserDetailTab } from '@/components/settings/user-group-user-detail';
import { UserGroupUserDetail } from '@/components/settings/user-group-user-detail';
import { requireAdmin } from '@/lib/route-guards';
import { trpc } from '@/main';
import { useLocale } from '@/contexts/locale.provider';

export const Route = createFileRoute('/_sidebar-layout/settings/project/user-groups/users/$userId')({
	beforeLoad: requireAdmin,
	validateSearch: (search: Record<string, unknown>): { tab: UserGroupUserDetailTab } => ({
		tab: isUserGroupUserDetailTab(search.tab) ? search.tab : 'features',
	}),
	component: UserGroupUserDetailPage,
});

function UserGroupUserDetailPage() {
	const { t } = useLocale();
	const { userId } = Route.useParams();
	const { tab } = Route.useSearch();
	const navigate = Route.useNavigate();
	const overview = useQuery(trpc.userGroup.overview.queryOptions());
	const effectiveAccess = useQuery(trpc.userGroup.effectiveAccessForUser.queryOptions({ userId }));
	const contextCatalog = useQuery(trpc.userGroup.contextCatalog.queryOptions());
	const docsContextCatalog = useQuery(trpc.userGroup.docsContextCatalog.queryOptions());
	const filesContextCatalog = useQuery(trpc.userGroup.filesContextCatalog.queryOptions());
	const columnSecurity = useQuery(trpc.userGroup.columnSecurity.queryOptions());
	const rowSecurity = useQuery(trpc.userGroup.rowSecurity.queryOptions());
	const agentSettings = useQuery(trpc.project.getAgentSettings.queryOptions());
	const overviewData = overview.data;
	const user = overviewData?.users.find((candidate) => candidate.id === userId);
	const targetUserMissing = effectiveAccess.error?.data?.code === 'NOT_FOUND';

	useEffect(() => {
		if ((overviewData && !user) || targetUserMissing) {
			void navigate({
				to: '/settings/project/user-groups',
				search: { tab: 'users' },
				replace: true,
			});
		}
	}, [navigate, overviewData, targetUserMissing, user]);

	if (overview.isLoading || effectiveAccess.isLoading || agentSettings.isLoading) {
		return <div className='text-sm text-muted-foreground'>{t('Loading user access...')}</div>;
	}
	if (overview.isError || effectiveAccess.isError || agentSettings.isError) {
		return <div className='text-sm text-destructive'>{t('Failed to load user access.')}</div>;
	}
	if (!overviewData || !user || !effectiveAccess.data || !agentSettings.data) {
		return null;
	}
	const semanticLayerMode =
		agentSettings.data.capabilities?.semanticLayer === true
			? (effectiveAccess.data.semanticLayerModeOverride ??
				agentSettings.data.semanticLayer?.mode ??
				DEFAULT_SEMANTIC_LAYER_MODE)
			: null;

	return (
		<div className='flex flex-col gap-6'>
			<Link
				to='/settings/project/user-groups'
				search={{ tab: 'users' }}
				className='inline-flex w-fit items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground'
			>
				<ChevronLeft className='size-3.5' />
				{t('User Groups')}
			</Link>
			<UserGroupUserDetail
				user={user}
				groups={overviewData.groups.filter((group) => !group.isLocked)}
				memberships={overviewData.memberships}
				effectiveAccess={effectiveAccess.data}
				contextObjects={contextCatalog.data?.objects ?? []}
				docsEntries={docsContextCatalog.data?.entries ?? []}
				filesEntries={filesContextCatalog.data?.entries ?? []}
				databaseSyncState={contextCatalog.data?.syncState}
				docsSyncState={docsContextCatalog.data?.syncState}
				filesSyncState={filesContextCatalog.data?.syncState}
				databaseCatalogState={contextCatalog.isLoading ? 'loading' : contextCatalog.isError ? 'error' : 'ready'}
				docsCatalogState={
					docsContextCatalog.isLoading ? 'loading' : docsContextCatalog.isError ? 'error' : 'ready'
				}
				filesCatalogState={
					filesContextCatalog.isLoading ? 'loading' : filesContextCatalog.isError ? 'error' : 'ready'
				}
				onRetryDatabaseCatalog={() => void contextCatalog.refetch()}
				onRetryDocsCatalog={() => void docsContextCatalog.refetch()}
				onRetryFilesCatalog={() => void filesContextCatalog.refetch()}
				projectRowSecurity={normalizeProjectRowSecurity(rowSecurity.data ?? EMPTY_PROJECT_ROW_SECURITY)}
				projectColumnSecurity={normalizeProjectColumnSecurity(
					columnSecurity.data ?? EMPTY_PROJECT_COLUMN_SECURITY,
				)}
				securityState={rowSecurity.isLoading ? 'loading' : rowSecurity.isError ? 'error' : 'ready'}
				columnSecurityState={columnSecurity.isLoading ? 'loading' : columnSecurity.isError ? 'error' : 'ready'}
				onRetrySecurity={() => void rowSecurity.refetch()}
				onRetryColumnSecurity={() => void columnSecurity.refetch()}
				semanticLayerMode={semanticLayerMode}
				activeTab={tab}
				onTabChange={(nextTab) => {
					void navigate({
						search: { tab: nextTab },
						replace: true,
					});
				}}
			/>
		</div>
	);
}

function isUserGroupUserDetailTab(value: unknown): value is UserGroupUserDetailTab {
	return (
		value === 'features' ||
		value === 'context' ||
		value === 'mcp' ||
		value === 'skills' ||
		value === 'security' ||
		value === 'budget'
	);
}
