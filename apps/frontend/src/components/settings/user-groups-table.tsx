import { formatLocaleText } from '@/contexts/locale.provider';
import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import { FREE_CUSTOM_USER_GROUP_LIMIT } from '@nao/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Download, Lock, Plus, Search } from 'lucide-react';
import { useMemo, useState } from 'react';

import type { UserGroupCatalogState } from '@/components/settings/user-group-access-summary';
import type { DatabaseContextObject } from '@/components/settings/user-group-context-access';
import type { FileTreeCatalogEntry } from '@/components/settings/user-group-file-tree-access';
import type { UserGroupEditorGroup } from '@/components/settings/user-group-editor';
import { getUserGroupAccessSummary } from '@/components/settings/user-group-access-summary';
import { ImpersonateGroupsButton } from '@/components/group-impersonation';
import { UpgradeToEnterprise } from '@/components/settings/upgrade-to-enterprise';
import { ProjectColumnSecurity } from '@/components/settings/project-column-security';
import { ProjectRowSecurity } from '@/components/settings/project-row-security';
import { ProjectUsersTable } from '@/components/settings/project-users-table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SettingsCard } from '@/components/ui/settings-card';
import { TabBar, TabPanel } from '@/components/ui/tab-bar';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useLicenseFeatures } from '@/hooks/use-license';
import { downloadTextFile } from '@/lib/export-chat';
import { trpc, trpcClient } from '@/main';

interface LockedUserGroup {
	id: string;
	name: string;
	isDefault: false;
	isLocked: true;
}

type UserGroup = UserGroupEditorGroup | LockedUserGroup;
type UserGroupsEntitlement = 'loading' | 'error' | 'free' | 'unlimited';
export type UserGroupsPageTab = 'groups' | 'security' | 'users';

const USER_GROUPS_PAGE_TABS: Array<{ id: UserGroupsPageTab; label: string }> = [
	{ id: 'users', label: 'Users' },
	{ id: 'groups', label: 'Manage Groups' },
	{ id: 'security', label: 'Data protection' },
];

interface UserGroupsTableProps {
	tab: UserGroupsPageTab;
	onTabChange: (tab: UserGroupsPageTab) => void;
}

export function UserGroupsTable({ tab, onTabChange }: UserGroupsTableProps) {
	const licenseFeatures = useLicenseFeatures();
	const entitlement: UserGroupsEntitlement = licenseFeatures.isLoading
		? 'loading'
		: licenseFeatures.isError || !licenseFeatures.data
			? 'error'
			: licenseFeatures.data['user-groups']
				? 'unlimited'
				: 'free';

	return <UserGroupsContent tab={tab} onTabChange={onTabChange} entitlement={entitlement} />;
}

export function resolveUserGroupsPageTab(value: unknown): UserGroupsPageTab {
	return value === 'groups' || value === 'security' || value === 'users' ? value : 'users';
}

function UserGroupsContent({
	tab,
	onTabChange,
	entitlement,
}: UserGroupsTableProps & { entitlement: UserGroupsEntitlement }) {
	const overview = useQuery(trpc.userGroup.overview.queryOptions());
	const contextCatalog = useQuery(trpc.userGroup.contextCatalog.queryOptions());
	const docsContextCatalog = useQuery(trpc.userGroup.docsContextCatalog.queryOptions());
	const filesContextCatalog = useQuery(trpc.userGroup.filesContextCatalog.queryOptions());
	const configStatus = useQuery(trpc.userGroup.configStatus.queryOptions());
	const navigate = useNavigate();
	const membershipKeys = useMemo(
		() => new Set(overview.data?.memberships.map(({ groupId, userId }) => `${groupId}:${userId}`)),
		[overview.data?.memberships],
	);
	const ssoMembershipKeys = useMemo(
		() => new Set(overview.data?.ssoMemberships.map(({ groupId, userId }) => `${groupId}:${userId}`)),
		[overview.data?.ssoMemberships],
	);

	const tabs = (
		<TabBar
			tabs={USER_GROUPS_PAGE_TABS}
			activeTab={tab}
			onTabChange={onTabChange}
			idBase='user-groups-page'
			className='border-b'
		/>
	);

	if (overview.isLoading || overview.isError || !overview.data) {
		return (
			<>
				{tabs}
				<TabPanel idBase='user-groups-page' tabId={tab} className='pt-5'>
					{overview.isLoading ? (
						<div className='text-sm text-muted-foreground'><LocalizedText text={"Loading groups..."} /></div>
					) : overview.isError ? (
						<div className='text-sm text-destructive'><LocalizedText text={"Failed to load User Groups."} /></div>
					) : null}
				</TabPanel>
			</>
		);
	}

	const projectUsers = overview.data.users.filter((user) => user.source !== 'organization');
	const organizationUsers = overview.data.users.filter((user) => user.source === 'organization');
	const groups = overview.data.groups;
	const activeGroups = groups.filter((group) => !group.isLocked);
	const contextObjects = contextCatalog.data?.objects ?? [];
	const docsEntries = docsContextCatalog.data?.entries ?? [];
	const filesEntries = filesContextCatalog.data?.entries ?? [];
	const databaseCatalogState = getCatalogState(contextCatalog);
	const docsCatalogState = getCatalogState(docsContextCatalog);
	const filesCatalogState = getCatalogState(filesContextCatalog);
	const status =
		configStatus.data?.mode === 'code' || configStatus.data?.mode === 'ui'
			? {
					...configStatus.data,
					pendingEmails: configStatus.data.pendingEmails ?? [],
				}
			: {
					mode: 'ui' as const,
					appliedAt: null,
					lastAttemptFailed: false,
					errorMessage: null,
					pendingEmails: [],
				};
	const codeManaged = status.mode === 'code';

	return (
		<>
			{tabs}
			<TabPanel idBase='user-groups-page' tabId={tab} className='pt-5'>
				{tab === 'groups' && (
					<div className='flex flex-col gap-6'>
						<UserGroupCodeManagement status={status} />
						<GroupsTable
							groups={groups}
							memberships={overview.data.memberships}
							contextObjects={contextObjects}
							docsEntries={docsEntries}
							filesEntries={filesEntries}
							databaseCatalogState={databaseCatalogState}
							docsCatalogState={docsCatalogState}
							filesCatalogState={filesCatalogState}
							onRetryDatabaseCatalog={() => void contextCatalog.refetch()}
							onRetryDocsCatalog={() => void docsContextCatalog.refetch()}
							onRetryFilesCatalog={() => void filesContextCatalog.refetch()}
							entitlement={entitlement}
							codeManaged={codeManaged}
							onOpenGroup={(groupId) => {
								void navigate({
									to: '/settings/project/user-groups/$groupId',
									params: { groupId },
									search: { tab: 'features' },
								});
							}}
							onCreateGroup={() => {
								void navigate({
									to: '/settings/project/user-groups/$groupId',
									params: { groupId: 'new' },
									search: { tab: 'features' },
								});
							}}
						/>
					</div>
				)}
				{tab === 'users' && (
					<ProjectUsersTable
						canManage
						groupsReadOnly={codeManaged}
						projectUsers={projectUsers}
						organizationUsers={organizationUsers}
						groups={activeGroups}
						membershipKeys={membershipKeys}
						ssoMembershipKeys={ssoMembershipKeys}
						onOpenUser={(userId) => {
							void navigate({
								to: '/settings/project/user-groups/users/$userId',
								params: { userId },
								search: { tab: 'features' },
							});
						}}
					/>
				)}
				{tab === 'security' && (
					<div className='flex flex-col gap-8'>
						<ProjectRowSecurity
							objects={contextObjects}
							catalogState={databaseCatalogState}
							onRetryCatalog={() => void contextCatalog.refetch()}
						/>
						<ProjectColumnSecurity objects={contextObjects} catalogState={databaseCatalogState} />
					</div>
				)}
			</TabPanel>
		</>
	);
}

function UserGroupCodeManagement({
	status,
}: {
	status: {
		mode: 'ui' | 'code';
		appliedAt: Date | null;
		lastAttemptFailed: boolean;
		errorMessage: string | null;
		pendingEmails: Array<{ email: string }>;
	};
}) {
	const { t } = useLocale();
	const [isDownloading, setIsDownloading] = useState(false);
	const download = async () => {
		setIsDownloading(true);
		try {
			const exported = await trpcClient.userGroup.exportConfig.query();
			downloadTextFile(exported.filename, exported.content, 'application/yaml;charset=utf-8');
		} finally {
			setIsDownloading(false);
		}
	};
	const description =
		status.mode === 'code'
			? `Managed by groups.yaml${status.appliedAt ? ` since ${status.appliedAt.toLocaleString()}` : ''}.`
			: 'Download the current groups as a starting point before switching to groups.yaml.';
	return (
		<SettingsCard
			title={t("Groups as code")}
			description={description}
			action={
				<Button variant='secondary' onClick={() => void download()} isLoading={isDownloading}>
					<Download /><LocalizedText text={"Download YAML"} /></Button>
			}
		>
			{status.lastAttemptFailed && (
				<p className='text-sm text-destructive'><LocalizedText text={"Last attempt failed"} />{status.errorMessage ? `: ${status.errorMessage}` : '.'}
				</p>
			)}
			{status.pendingEmails.length > 0 && (
				<p className='text-sm text-muted-foreground'>
					{status.pendingEmails.length}<LocalizedText text={" email "} />{status.pendingEmails.length === 1 ? <LocalizedText text={"is"} /> : <LocalizedText text={"are"} />}<LocalizedText text={" pending project access."} /></p>
			)}
		</SettingsCard>
	);
}

function GroupsTable({
	groups,
	memberships,
	contextObjects,
	docsEntries,
	filesEntries,
	databaseCatalogState,
	docsCatalogState,
	filesCatalogState,
	onRetryDatabaseCatalog,
	onRetryDocsCatalog,
	onRetryFilesCatalog,
	entitlement,
	codeManaged,
	onOpenGroup,
	onCreateGroup,
}: {
	groups: UserGroup[];
	memberships: Array<{ groupId: string; userId: string }>;
	contextObjects: DatabaseContextObject[];
	docsEntries: FileTreeCatalogEntry[];
	filesEntries: FileTreeCatalogEntry[];
	databaseCatalogState: UserGroupCatalogState;
	docsCatalogState: UserGroupCatalogState;
	filesCatalogState: UserGroupCatalogState;
	onRetryDatabaseCatalog: () => void;
	onRetryDocsCatalog: () => void;
	onRetryFilesCatalog: () => void;
	entitlement: UserGroupsEntitlement;
	codeManaged: boolean;
	onOpenGroup: (groupId: string) => void;
	onCreateGroup: () => void;
}) {
	const { t: translateSettingsTemplate } = useLocale();
	const { t } = useLocale();
	const [search, setSearch] = useState('');
	const customGroupCount = groups.filter((group) => !group.isDefault).length;
	const canCreateGroup = entitlement === 'unlimited' || customGroupCount < FREE_CUSTOM_USER_GROUP_LIMIT;
	const normalizedSearch = search.trim().toLowerCase();
	const impersonableGroups = groups.filter((group) => !group.isDefault && !group.isLocked);
	const sortedGroups = groups
		.filter((group) => group.name.toLowerCase().includes(normalizedSearch))
		.sort(compareUserGroupsForDisplay);

	return (
		<SettingsCard
			title={t("Group access")}
			description={t("Configure the features, database tables, docs, and project files each group can access.")}
			action={
				<div className='flex items-center gap-2'>
					<ImpersonateGroupsButton groups={impersonableGroups} />
					{codeManaged ? null : entitlement === 'loading' ? (
						<Button disabled><LocalizedText text={"Loading group access..."} /></Button>
					) : entitlement === 'error' ? (
						<Button disabled><LocalizedText text={"Create group unavailable"} /></Button>
					) : canCreateGroup ? (
						<Button onClick={onCreateGroup}>
							<Plus /><LocalizedText text={"Create group"} /></Button>
					) : (
						<CreateGroupUpgradeNudge />
					)}
				</div>
			}
			flush
		>
			<div className='border-b p-4'>
				<div className='relative'>
					<Search className='pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground' />
					<Input
						type='search'
						value={search}
						onChange={(event) => setSearch(event.target.value)}
						placeholder={t("Search groups…")}
						aria-label={t("Search groups")}
						className='h-8 pl-8 text-sm'
					/>
				</div>
			</div>
			<Table>
				<TableHeader>
					<TableRow className='[&_th]:h-12'>
						<TableHead><LocalizedText text={"Group"} /></TableHead>
						<TableHead><LocalizedText text={"Members"} /></TableHead>
						<TableHead><LocalizedText text={"Access"} /></TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{sortedGroups.length === 0 && (
						<TableRow>
							<TableCell colSpan={3} className='h-24 text-center text-muted-foreground'><LocalizedText text={"No groups match your search."} /></TableCell>
						</TableRow>
					)}
					{sortedGroups.map((group) => (
						<TableRow
							key={group.id}
							className={group.isLocked ? 'bg-muted/20' : 'cursor-pointer hover:bg-primary/10'}
							onClick={group.isLocked ? undefined : () => onOpenGroup(group.id)}
						>
							<TableCell>
								<div className='flex items-center gap-2'>
									{group.isLocked ? (
										<span className='font-medium text-muted-foreground'>{group.name}</span>
									) : (
										<Link
											to='/settings/project/user-groups/$groupId'
											params={{ groupId: group.id }}
											search={{ tab: 'features' }}
											className='font-medium hover:underline'
											onClick={(event) => event.stopPropagation()}
										>
											{group.name}
										</Link>
									)}
									{group.isDefault && (
										<Badge variant='secondary' className='h-5 px-1.5 py-0 text-[10px] font-normal'><LocalizedText text={"Default"} /></Badge>
									)}
									{group.isLocked && (
										<LockedGroupUpgradeNudge groupId={group.id} groupName={group.name} />
									)}
								</div>
							</TableCell>
							<TableCell>
								{group.isLocked
									? <LocalizedText text={"Inactive"} />
									: memberships.filter((membership) => membership.groupId === group.id).length}
							</TableCell>
							<TableCell className='whitespace-nowrap text-muted-foreground'>
								{group.isLocked ? (
									'Locked'
								) : (
									<div className='flex items-center gap-1'>
										<span>
											{getUserGroupAccessSummary(
												group,
												contextObjects,
												docsEntries,
												filesEntries,
												{
													database: databaseCatalogState,
													docs: docsCatalogState,
													files: filesCatalogState,
												},
											)}
										</span>
										{databaseCatalogState === 'error' && (
											<Button
												type='button'
												size='sm'
												variant='ghost'
												className='h-6 px-2 text-xs'
												aria-label={formatLocaleText(translateSettingsTemplate, "Retry tables for {0}", [group.name])}
												onClick={(event) => {
													event.stopPropagation();
													onRetryDatabaseCatalog();
												}}
											><LocalizedText text={"Retry tables"} /></Button>
										)}
										{docsCatalogState === 'error' && (
											<Button
												type='button'
												size='sm'
												variant='ghost'
												className='h-6 px-2 text-xs'
												aria-label={formatLocaleText(translateSettingsTemplate, "Retry docs for {0}", [group.name])}
												onClick={(event) => {
													event.stopPropagation();
													onRetryDocsCatalog();
												}}
											><LocalizedText text={"Retry docs"} /></Button>
										)}
										{filesCatalogState === 'error' && (
											<Button
												type='button'
												size='sm'
												variant='ghost'
												className='h-6 px-2 text-xs'
												aria-label={formatLocaleText(translateSettingsTemplate, "Retry files for {0}", [group.name])}
												onClick={(event) => {
													event.stopPropagation();
													onRetryFilesCatalog();
												}}
											><LocalizedText text={"Retry files"} /></Button>
										)}
									</div>
								)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</SettingsCard>
	);
}

function compareUserGroupsForDisplay(left: UserGroup, right: UserGroup) {
	if (left.isLocked !== right.isLocked) {
		return left.isLocked ? 1 : -1;
	}

	return left.name.localeCompare(right.name);
}

function LockedGroupUpgradeNudge({ groupId, groupName }: { groupId: string; groupName: string }) {
	const { t: translateSettingsTemplate } = useLocale();
	return (
		<Popover>
			<PopoverTrigger asChild>
				<button
					type='button'
					aria-label={formatLocaleText(translateSettingsTemplate, "{0} requires Enterprise", [groupName])}
					className='inline-flex h-4 cursor-pointer items-center gap-0.5 rounded-full bg-primary/10 px-1.5 text-[10px] font-medium uppercase tracking-wide text-primary'
					onClick={(event) => event.stopPropagation()}
				>
					<Lock className='size-2.5 shrink-0' /><LocalizedText text={"Enterprise"} /></button>
			</PopoverTrigger>
			<PopoverContent align='start' aria-labelledby={`locked-group-${groupId}`}>
				<div className='flex flex-col gap-3'>
					<div>
						<h3 id={`locked-group-${groupId}`} className='text-sm font-medium'><LocalizedText text={"Inactive user group"} /></h3>
						<p className='mt-1 text-xs text-muted-foreground'><LocalizedText text={"The free plan allows only 3 custom groups. Upgrade to Enterprise to have more."} /></p>
					</div>
					<UpgradeToEnterprise />
				</div>
			</PopoverContent>
		</Popover>
	);
}

function CreateGroupUpgradeNudge() {
	const { t } = useLocale();
	return (
		<Popover>
			<PopoverTrigger asChild>
				<Button variant='secondary' className='w-72' aria-label={t("Create group")}>
					<Plus /><LocalizedText text={"Create group"} /><span
						aria-hidden='true'
						className='inline-flex h-4 items-center gap-0.5 rounded-full bg-primary/10 px-1.5 text-[10px] font-medium uppercase tracking-wide text-primary'
					>
						<Lock className='size-2.5 shrink-0' /><LocalizedText text={"Enterprise"} /></span>
				</Button>
			</PopoverTrigger>
			<PopoverContent align='end' aria-labelledby='create-group-upgrade-title'>
				<div className='flex flex-col gap-3'>
					<div>
						<h3 id='create-group-upgrade-title' className='text-sm font-medium'><LocalizedText text={"Unlimited user groups"} /></h3>
						<p className='mt-1 text-xs text-muted-foreground'><LocalizedText text={"The free plan allows only 3 custom groups. Upgrade to Enterprise to create more."} /></p>
					</div>
					<UpgradeToEnterprise />
				</div>
			</PopoverContent>
		</Popover>
	);
}

function getCatalogState(query: { isLoading: boolean; isError: boolean }): UserGroupCatalogState {
	if (query.isLoading) {
		return 'loading';
	}
	if (query.isError) {
		return 'error';
	}
	return 'ready';
}
