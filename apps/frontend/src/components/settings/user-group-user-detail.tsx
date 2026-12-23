import {
	EMPTY_PROJECT_COLUMN_SECURITY,
	EMPTY_PROJECT_ROW_SECURITY,
	filterProjectColumnSecurityByDatabaseContext,
	filterProjectRowSecurityByDatabaseContext,
	resolveWarehouseColumnSecurity,
	resolveWarehouseRowSecurity,
} from '@nao/shared';
import { TOOL_CALL_DENSITY_LABELS, USER_ROLE_LABELS } from '@nao/shared/types';
import type { MemberStatus, SemanticLayerMode, UserRole } from '@nao/shared/types';
import type {
	DatabaseContextAccess,
	DocsContextAccess,
	FilesContextAccess,
	McpAccess,
	ProjectColumnSecurity,
	ProjectRowSecurity,
	SkillsAccess,
	ToolCallDensityPolicy,
	UserGroupColumnPolicies,
	UserGroupFeature,
	UserGroupRowPolicies,
	WarehouseColumnSecurity,
	WarehouseRowSecurity,
} from '@nao/shared';

import type { DatabaseContextObject } from '@/components/settings/user-group-context-access';
import type { FileTreeCatalogEntry } from '@/components/settings/user-group-file-tree-access';
import type { UserGroupEditorGroup } from '@/components/settings/user-group-editor';
import { ResponsiveGroupChips } from '@/components/settings/user-group-chips';
import { UserGroupEffectiveContext } from '@/components/settings/user-group-effective-context';
import { UserGroupEffectiveMcp } from '@/components/settings/user-group-effective-mcp';
import { UserGroupEffectiveSkills } from '@/components/settings/user-group-effective-skills';
import { UpgradeToEnterprise } from '@/components/settings/upgrade-to-enterprise';
import { UserOwnSettings, useMemberAttributeValues } from '@/components/settings/user-attributes';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { TabBar, TabPanel } from '@/components/ui/tab-bar';
import { useLicenseFeatures } from '@/hooks/use-license';
import { useOfferedUserGroupFeatures } from '@/hooks/use-offered-user-group-features';
import { SEMANTIC_LAYER_MODE_CAPABILITIES, SEMANTIC_LAYER_MODE_DETAILS } from '@/lib/semantic-layer';

interface UserGroupDetailUser {
	id: string;
	name: string;
	email: string;
	role: UserRole;
	status: MemberStatus;
}

interface EffectiveUserGroupAccess {
	features: Record<UserGroupFeature, boolean>;
	toolCallDensityPolicy: ToolCallDensityPolicy;
	databaseAccess: DatabaseContextAccess;
	docsAccess: DocsContextAccess;
	filesAccess: FilesContextAccess;
	mcpAccess: McpAccess;
	skillsAccess: SkillsAccess;
	preloadedSkills: string[];
	columnPolicies?: UserGroupColumnPolicies[];
	rowPolicies: UserGroupRowPolicies[];
}

export type UserGroupUserDetailTab = 'features' | 'context' | 'mcp' | 'skills' | 'security' | 'budget';

interface UserGroupUserDetailProps {
	user: UserGroupDetailUser;
	groups: UserGroupEditorGroup[];
	memberships: Array<{ groupId: string; userId: string }>;
	effectiveAccess: EffectiveUserGroupAccess;
	contextObjects: DatabaseContextObject[];
	docsEntries: FileTreeCatalogEntry[];
	filesEntries: FileTreeCatalogEntry[];
	databaseSyncState?: 'missing' | 'ready';
	docsSyncState?: 'missing' | 'ready';
	filesSyncState?: 'missing' | 'ready';
	databaseCatalogState?: 'loading' | 'error' | 'ready';
	docsCatalogState?: 'loading' | 'error' | 'ready';
	filesCatalogState?: 'loading' | 'error' | 'ready';
	onRetryDatabaseCatalog?: () => void;
	onRetryDocsCatalog?: () => void;
	onRetryFilesCatalog?: () => void;
	projectColumnSecurity?: ProjectColumnSecurity;
	projectRowSecurity?: ProjectRowSecurity;
	columnSecurityState?: 'loading' | 'error' | 'ready';
	securityState?: 'loading' | 'error' | 'ready';
	onRetryColumnSecurity?: () => void;
	onRetrySecurity?: () => void;
	semanticLayerMode?: SemanticLayerMode | null;
	activeTab: UserGroupUserDetailTab;
	onTabChange: (tab: UserGroupUserDetailTab) => void;
}

const tabs = [
	{ id: 'context', label: 'Data' },
	{ id: 'features', label: 'Features' },
	{ id: 'mcp', label: 'Tools & skills' },
] satisfies Array<{ id: UserGroupUserDetailTab; label: string }>;

export function UserGroupUserDetail({
	user,
	groups,
	memberships,
	effectiveAccess,
	contextObjects,
	docsEntries,
	filesEntries,
	databaseSyncState,
	docsSyncState,
	filesSyncState,
	databaseCatalogState = 'ready',
	docsCatalogState = 'ready',
	filesCatalogState = 'ready',
	onRetryDatabaseCatalog,
	onRetryDocsCatalog,
	onRetryFilesCatalog,
	projectColumnSecurity = EMPTY_PROJECT_COLUMN_SECURITY,
	projectRowSecurity = EMPTY_PROJECT_ROW_SECURITY,
	columnSecurityState = 'ready',
	securityState = 'ready',
	onRetryColumnSecurity,
	onRetrySecurity,
	semanticLayerMode,
	activeTab,
	onTabChange,
}: UserGroupUserDetailProps) {
	const license = useLicenseFeatures();
	const hasMemberBudget = license.data?.['user-budget'] === true;
	const membershipGroupIds = new Set(
		memberships.filter((membership) => membership.userId === user.id).map((membership) => membership.groupId),
	);
	const applicableGroups = groups.filter((group) => group.isDefault || membershipGroupIds.has(group.id));
	const applicableGroupNames = applicableGroups.map((group) => group.name);
	const visibleTab = resolveVisibleTab(activeTab);

	return (
		<div className='flex flex-col gap-7'>
			<header className='flex flex-col gap-1.5'>
				<div className='flex flex-wrap items-center gap-2'>
					<h2 className='text-lg font-semibold text-foreground'>{user.name}</h2>
					<Badge variant={user.status === 'active' ? 'success' : 'secondary'}>
						{user.status === 'active' ? 'Active' : 'Invited'}
					</Badge>
					<Badge variant={user.role}>{USER_ROLE_LABELS[user.role]}</Badge>
				</div>
				<div className='flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground'>
					<span>{user.email}</span>
					<span aria-hidden='true'>·</span>
					<ResponsiveGroupChips names={applicableGroupNames} />
				</div>
			</header>

			<UserOwnSettings userId={user.id} isBudgetLicensed={hasMemberBudget} />

			<section className='flex min-w-0 flex-col gap-2'>
				<div className='flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1'>
					<h3 className='text-sm font-medium'>Access from groups</h3>
					<p className='text-xs text-muted-foreground'>
						Read-only, resolved from {applicableGroupNames.join(', ')}. Edit it on the group pages.
					</p>
				</div>
				<TabBar
					tabs={tabs}
					activeTab={visibleTab}
					onTabChange={onTabChange}
					idBase='user-group-user-detail'
					className='border-b'
				/>
				<TabPanel idBase='user-group-user-detail' tabId={visibleTab} className='pt-4'>
					{visibleTab === 'context' && (
						<div className='flex flex-col gap-6'>
							<div className='flex flex-col gap-3'>
								{semanticLayerMode !== undefined && (
									<EffectiveSemanticLayerAccess mode={semanticLayerMode} />
								)}
								<UserGroupEffectiveContext
									databaseAccess={effectiveAccess.databaseAccess}
									docsAccess={effectiveAccess.docsAccess}
									filesAccess={effectiveAccess.filesAccess}
									contextObjects={contextObjects}
									docsEntries={docsEntries}
									filesEntries={filesEntries}
									databaseSyncState={databaseSyncState}
									docsSyncState={docsSyncState}
									filesSyncState={filesSyncState}
									databaseCatalogState={databaseCatalogState}
									docsCatalogState={docsCatalogState}
									filesCatalogState={filesCatalogState}
									onRetryDatabaseCatalog={onRetryDatabaseCatalog}
									onRetryDocsCatalog={onRetryDocsCatalog}
									onRetryFilesCatalog={onRetryFilesCatalog}
								/>
							</div>
							<EffectiveRowSecurity
								userId={user.id}
								projectRowSecurity={projectRowSecurity}
								databaseAccess={effectiveAccess.databaseAccess}
								groupPolicies={effectiveAccess.rowPolicies}
								state={securityState}
								onRetry={onRetrySecurity}
							/>
							<EffectiveColumnSecurity
								projectColumnSecurity={projectColumnSecurity}
								databaseAccess={effectiveAccess.databaseAccess}
								groupPolicies={effectiveAccess.columnPolicies ?? []}
								state={columnSecurityState}
								onRetry={onRetryColumnSecurity}
							/>
						</div>
					)}
					{visibleTab === 'features' && <EffectiveFeatures access={effectiveAccess} />}
					{visibleTab === 'mcp' && (
						<div className='flex flex-col gap-6'>
							<UserGroupEffectiveMcp mcpAccess={effectiveAccess.mcpAccess} />
							<UserGroupEffectiveSkills
								skillsAccess={effectiveAccess.skillsAccess}
								preloadedSkills={effectiveAccess.preloadedSkills}
							/>
						</div>
					)}
				</TabPanel>
			</section>
		</div>
	);
}

/** Budget and attributes moved above the tabs, and skills joined MCP, so their old tab ids land on a neighbour. */
function resolveVisibleTab(tab: UserGroupUserDetailTab): UserGroupUserDetailTab {
	if (tab === 'security' || tab === 'budget') {
		return 'context';
	}
	return tab === 'skills' ? 'mcp' : tab;
}

function EffectiveSemanticLayerAccess({ mode }: { mode: SemanticLayerMode | null }) {
	if (mode === null) {
		return null;
	}
	const capabilities = SEMANTIC_LAYER_MODE_CAPABILITIES[mode];
	return (
		<div
			className='flex flex-wrap items-center gap-2 text-sm'
			title={SEMANTIC_LAYER_MODE_DETAILS[mode].description}
		>
			<span className='font-medium'>{SEMANTIC_LAYER_MODE_DETAILS[mode].label}</span>
			<Badge variant={capabilities.semanticQueries ? 'success' : 'error'}>
				Semantic queries {capabilities.semanticQueries ? 'allowed' : 'blocked'}
			</Badge>
			<Badge variant={capabilities.warehouseSql ? 'success' : 'error'}>
				Warehouse SQL {capabilities.warehouseSql ? 'allowed' : 'blocked'}
			</Badge>
		</div>
	);
}

function EffectiveFeatures({ access }: { access: EffectiveUserGroupAccess }) {
	const offeredFeatures = useOfferedUserGroupFeatures();
	return (
		<dl className='divide-y rounded-lg border'>
			{offeredFeatures.map((feature) => (
				<ConsultedRow key={feature.key} label={feature.label}>
					<Badge variant={access.features[feature.key] ? 'success' : 'secondary'}>
						{access.features[feature.key] ? 'Allowed' : 'Not allowed'}
					</Badge>
				</ConsultedRow>
			))}
			<ConsultedRow label='Tool call density'>
				<span className='text-sm'>
					{TOOL_CALL_DENSITY_LABELS[access.toolCallDensityPolicy.defaultDensity]}
					<span className='text-muted-foreground'>
						{access.toolCallDensityPolicy.canChange ? ' · user can change it' : ' · fixed'}
					</span>
				</span>
			</ConsultedRow>
		</dl>
	);
}

function ConsultedRow({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className='flex min-h-10 items-center justify-between gap-4 px-3 py-1.5'>
			<dt className='text-sm'>{label}</dt>
			<dd>{children}</dd>
		</div>
	);
}

function EffectiveRowSecurity({
	userId,
	projectRowSecurity,
	databaseAccess,
	groupPolicies,
	state,
	onRetry,
}: {
	userId: string;
	projectRowSecurity: ProjectRowSecurity;
	databaseAccess: DatabaseContextAccess;
	groupPolicies: UserGroupRowPolicies[];
	state: 'loading' | 'error' | 'ready';
	onRetry?: () => void;
}) {
	const license = useLicenseFeatures();
	const isLicensed = license.data?.['row-level-security'] === true;
	const attributes = useMemberAttributeValues(userId);
	const accessibleProjectRowSecurity = filterProjectRowSecurityByDatabaseContext(projectRowSecurity, databaseAccess);

	return (
		<div className='flex min-w-0 flex-col gap-2'>
			<h4 className='text-sm font-medium'>Record rules</h4>
			{license.isLoading ? (
				<SecurityStatus message='Checking record access license...' />
			) : license.isError || !license.data ? (
				<SecurityStatus message='Unable to verify record access rules.' />
			) : !isLicensed ? (
				<div className='flex items-start justify-between gap-4 rounded-lg border px-3 py-3'>
					<div className='min-w-0'>
						<p className='text-sm font-medium'>Enterprise feature inactive</p>
						<p className='text-xs text-muted-foreground'>Record access rules are not currently enforced.</p>
					</div>
					<UpgradeToEnterprise />
				</div>
			) : attributes.isError ? (
				<SecurityStatus message='Failed to load user attributes' onRetry={() => void attributes.refetch()} />
			) : state === 'loading' || !attributes.values ? (
				<SecurityStatus message='Loading record access rules...' />
			) : state === 'error' ? (
				<SecurityStatus message='Failed to load record access rules' onRetry={onRetry} />
			) : projectRowSecurity.tables.length > 0 && accessibleProjectRowSecurity.tables.length === 0 ? (
				<RowSecurityEmptyState message='No tables with record rules are available to this user.' />
			) : (
				<ResolvedRowSecurity
					security={resolveWarehouseRowSecurity(
						accessibleProjectRowSecurity,
						groupPolicies,
						attributes.values,
					)}
				/>
			)}
		</div>
	);
}

function EffectiveColumnSecurity({
	projectColumnSecurity,
	databaseAccess,
	groupPolicies,
	state,
	onRetry,
}: {
	projectColumnSecurity: ProjectColumnSecurity;
	databaseAccess: DatabaseContextAccess;
	groupPolicies: UserGroupColumnPolicies[];
	state: 'loading' | 'error' | 'ready';
	onRetry?: () => void;
}) {
	const license = useLicenseFeatures();
	const isLicensed = license.data?.['row-level-security'] === true;
	const accessible = filterProjectColumnSecurityByDatabaseContext(projectColumnSecurity, databaseAccess);

	return (
		<div className='flex min-w-0 flex-col gap-2'>
			<h4 className='text-sm font-medium'>Sensitive fields</h4>
			{license.isLoading ? (
				<SecurityStatus message='Checking sensitive-field access license...' />
			) : license.isError || !license.data ? (
				<SecurityStatus message='Unable to verify sensitive-field access.' />
			) : !isLicensed ? (
				<div className='flex items-start justify-between gap-4 rounded-lg border px-3 py-3'>
					<p className='text-sm font-medium'>Enterprise feature inactive</p>
					<UpgradeToEnterprise />
				</div>
			) : state === 'loading' ? (
				<SecurityStatus message='Loading sensitive fields...' />
			) : state === 'error' ? (
				<SecurityStatus message='Failed to load sensitive fields' onRetry={onRetry} />
			) : projectColumnSecurity.tables.length > 0 && accessible.tables.length === 0 ? (
				<RowSecurityEmptyState message='No tables with sensitive fields are available to this user.' />
			) : (
				<ResolvedColumnSecurity security={resolveWarehouseColumnSecurity(accessible, groupPolicies)} />
			)}
		</div>
	);
}

function ResolvedColumnSecurity({ security }: { security: WarehouseColumnSecurity }) {
	if (!security.enforced) {
		return <RowSecurityEmptyState message='No sensitive fields configured.' />;
	}
	return (
		<div className='min-w-0 divide-y rounded-lg border'>
			{security.tables.map((table) => (
				<div
					key={`${table.databaseType}/${table.database}/${table.schema}/${table.table}`}
					className='flex min-w-0 flex-col gap-1 px-3 py-3'
				>
					<div className='flex min-w-0 items-center justify-between gap-3'>
						<p className='min-w-0 truncate text-sm font-medium'>
							{table.database}/{table.schema}/{table.table}
						</p>
						<Badge variant={table.access === 'full' ? 'success' : 'secondary'}>
							{table.access === 'full' ? 'All sensitive fields visible' : 'Some fields hidden'}
						</Badge>
					</div>
					{table.access === 'restricted' && (
						<p className='text-xs text-muted-foreground'>Hidden: {table.deniedColumns.join(', ')}</p>
					)}
				</div>
			))}
		</div>
	);
}

function SecurityStatus({ message, onRetry }: { message: string; onRetry?: () => void }) {
	return (
		<div className='flex min-h-11 items-center justify-between gap-3 rounded-lg border px-3 py-2'>
			<p className='text-sm text-muted-foreground'>{message}</p>
			{onRetry && (
				<Button type='button' size='sm' variant='outline' className='rounded-full' onClick={onRetry}>
					Retry
				</Button>
			)}
		</div>
	);
}

function ResolvedRowSecurity({ security }: { security: WarehouseRowSecurity }) {
	if (!security.enforced) {
		return <RowSecurityEmptyState message='No record rules configured.' />;
	}

	return (
		<div className='min-w-0 divide-y rounded-lg border'>
			{security.tables.map((table) => (
				<div
					key={`${table.databaseType}/${table.database}/${table.schema}/${table.table}`}
					className='flex min-h-10 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5'
				>
					<p
						className='w-56 min-w-0 shrink-0 truncate text-sm'
						title={`${table.database}/${table.schema}/${table.table}`}
					>
						{table.database}/{table.schema}/{table.table}
					</p>
					<span className='min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground'>
						{table.access === 'predicate' ? table.predicate : ''}
					</span>
					<RowSecurityStatusBadge access={table.access} />
				</div>
			))}
		</div>
	);
}

function RowSecurityEmptyState({ message }: { message: string }) {
	return <p className='text-xs text-muted-foreground'>{message}</p>;
}

function RowSecurityStatusBadge({
	access,
}: {
	access: Extract<WarehouseRowSecurity, { enforced: true }>['tables'][number]['access'];
}) {
	if (access === 'predicate') {
		return <Badge variant='success'>Only matching records</Badge>;
	}
	if (access === 'full') {
		return <Badge variant='secondary'>All records</Badge>;
	}
	return <Badge className='bg-accent text-accent-foreground'>No records</Badge>;
}
