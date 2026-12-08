import { LocalizedText } from '@/contexts/locale.provider';
import {
	EMPTY_PROJECT_COLUMN_SECURITY,
	EMPTY_PROJECT_ROW_SECURITY,
	filterProjectColumnSecurityByDatabaseContext,
	filterProjectRowSecurityByDatabaseContext,
	resolveWarehouseColumnSecurity,
	resolveWarehouseRowSecurity,
} from '@nao/shared';
import { Lock } from 'lucide-react';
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
import { getEffectiveUserGroupAccessSummary } from '@/components/settings/user-group-access-summary';
import { UserGroupEffectiveContext } from '@/components/settings/user-group-effective-context';
import { UserGroupEffectiveMcp } from '@/components/settings/user-group-effective-mcp';
import { UserGroupEffectiveSkills } from '@/components/settings/user-group-effective-skills';
import { UserGroupFeatureSummaryCard } from '@/components/settings/user-group-feature-card';
import { UserGroupUserBudget } from '@/components/settings/user-group-user-budget';
import { UpgradeToEnterprise } from '@/components/settings/upgrade-to-enterprise';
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
	{ id: 'features', label: 'Features' },
	{ id: 'context', label: 'Data access' },
	{ id: 'mcp', label: 'MCP' },
	{ id: 'skills', label: 'Skills' },
	{ id: 'security', label: 'Data protection' },
	{ id: 'budget', label: 'Budget' },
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
	const memberBudgetTabUnavailable = !license.isLoading && !hasMemberBudget;
	const membershipGroupIds = new Set(
		memberships.filter((membership) => membership.userId === user.id).map((membership) => membership.groupId),
	);
	const applicableGroups = groups.filter((group) => group.isDefault || membershipGroupIds.has(group.id));
	const applicableGroupNames = applicableGroups.map((group) => group.name);
	const accessSummary =
		databaseCatalogState === 'ready' &&
		docsCatalogState === 'ready' &&
		filesCatalogState === 'ready' &&
		databaseSyncState === 'ready' &&
		docsSyncState === 'ready' &&
		filesSyncState === 'ready'
			? getEffectiveUserGroupAccessSummary(effectiveAccess, contextObjects, docsEntries, filesEntries)
			: undefined;
	const detailTabs = tabs.map((tab) =>
		tab.id === 'budget'
			? {
					...tab,
					label: memberBudgetTabUnavailable ? (
						<span className='flex items-center gap-1.5'><LocalizedText text={"Budget"} /><span
								aria-hidden='true'
								className='inline-flex size-5 items-center justify-center rounded-full bg-primary/10 text-primary'
							>
								<Lock className='size-3' />
							</span>
						</span>
					) : (
						tab.label
					),
				}
			: tab,
	);

	return (
		<div className='flex flex-col gap-6'>
			<header className='flex flex-col gap-2'>
				<h2 className='text-lg font-semibold text-foreground'>{user.name}</h2>
				<div className='flex flex-wrap items-center gap-2'>
					<span className='text-sm text-muted-foreground'>{user.email}</span>
					<Badge variant={user.status === 'active' ? 'success' : 'secondary'}>
						{user.status === 'active' ? <LocalizedText text={"Active"} /> : <LocalizedText text={"Invited"} />}
					</Badge>
					<Badge variant={user.role}>{USER_ROLE_LABELS[user.role]}</Badge>
				</div>
			</header>

			<section className='flex min-w-0 flex-col gap-3'>
				<div>
					<h3 className='text-sm font-medium'><LocalizedText text={"Groups"} /></h3>
					<p className='text-xs text-muted-foreground'><LocalizedText text={"Groups that contribute to this user's access."} /></p>
				</div>
				<div className='flex min-w-0 flex-col gap-2'>
					<ResponsiveGroupChips names={applicableGroupNames} />
					{accessSummary && <p className='text-sm text-muted-foreground'>{accessSummary}</p>}
				</div>
			</section>

			<section>
				<div className='mb-3'>
					<h3 className='text-sm font-medium'><LocalizedText text={"Combined access"} /></h3>
					<p className='text-xs text-muted-foreground'><LocalizedText text={"Effective access from all applicable groups."} /></p>
				</div>
				<TabBar
					tabs={detailTabs}
					activeTab={activeTab}
					onTabChange={onTabChange}
					idBase='user-group-user-detail'
					className='border-b'
				/>
				<TabPanel idBase='user-group-user-detail' tabId={activeTab} className='pt-5'>
					{activeTab === 'features' && <EffectiveFeatures access={effectiveAccess} />}
					{activeTab === 'context' && (
						<div className='flex flex-col gap-5'>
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
					)}
					{activeTab === 'mcp' && <UserGroupEffectiveMcp mcpAccess={effectiveAccess.mcpAccess} />}
					{activeTab === 'skills' && (
						<UserGroupEffectiveSkills
							skillsAccess={effectiveAccess.skillsAccess}
							preloadedSkills={effectiveAccess.preloadedSkills}
						/>
					)}
					{activeTab === 'security' && (
						<div className='flex flex-col gap-8'>
							<EffectiveRowSecurity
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
					{activeTab === 'budget' && <UserGroupUserBudget userId={user.id} isLicensed={hasMemberBudget} />}
				</TabPanel>
			</section>
		</div>
	);
}

function EffectiveSemanticLayerAccess({ mode }: { mode: SemanticLayerMode | null }) {
	if (mode === null) {
		return (
			<div>
				<h4 className='text-sm font-medium'><LocalizedText text={"Effective semantic access"} /></h4>
				<p className='text-xs text-muted-foreground'><LocalizedText text={"No semantic layer is configured for this project."} /></p>
			</div>
		);
	}

	const capabilities = SEMANTIC_LAYER_MODE_CAPABILITIES[mode];
	return (
		<div className='flex flex-col gap-3'>
			<div>
				<h4 className='text-sm font-medium'><LocalizedText text={"Effective semantic access"} /></h4>
				<p className='text-xs text-muted-foreground'><LocalizedText text={"Combined from All Users and every other applicable group."} /></p>
			</div>
			<div className='flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between'>
				<div className='min-w-0'>
					<p className='text-sm font-medium'>{SEMANTIC_LAYER_MODE_DETAILS[mode].label}</p>
					<p className='text-xs text-muted-foreground'>{SEMANTIC_LAYER_MODE_DETAILS[mode].description}</p>
				</div>
				<div className='flex shrink-0 flex-wrap gap-2'>
					<Badge variant={capabilities.semanticQueries ? 'success' : 'error'}><LocalizedText text={"Semantic queries "} />{capabilities.semanticQueries ? <LocalizedText text={"allowed"} /> : <LocalizedText text={"blocked"} />}
					</Badge>
					<Badge variant={capabilities.warehouseSql ? 'success' : 'error'}><LocalizedText text={"Warehouse SQL "} />{capabilities.warehouseSql ? <LocalizedText text={"allowed"} /> : <LocalizedText text={"blocked"} />}
					</Badge>
				</div>
			</div>
		</div>
	);
}

function EffectiveFeatures({ access }: { access: EffectiveUserGroupAccess }) {
	const offeredFeatures = useOfferedUserGroupFeatures();
	return (
		<div className='flex flex-col gap-5'>
			<div className='flex flex-col gap-3'>
				<div>
					<h4 className='text-sm font-medium'><LocalizedText text={"Allowed features"} /></h4>
					<p className='text-xs text-muted-foreground'><LocalizedText text={"Effective feature access from all applicable groups."} /></p>
				</div>
				<div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
					{offeredFeatures.map((feature) => (
						<UserGroupFeatureSummaryCard
							key={feature.key}
							feature={feature}
							allowed={access.features[feature.key]}
						/>
					))}
				</div>
			</div>

			<div className='flex flex-col gap-3 border-t pt-5'>
				<div>
					<h4 className='text-sm font-medium'><LocalizedText text={"Tool call density"} /></h4>
					<p className='text-xs text-muted-foreground'><LocalizedText text={"Resolved from this user's applicable groups."} /></p>
				</div>
				<dl className='rounded-lg border'>
					<div className='flex min-h-11 items-center justify-between gap-4 border-b px-3 py-2 last:border-b-0'>
						<dt className='text-sm text-muted-foreground'><LocalizedText text={"Default density"} /></dt>
						<dd>
							<Badge variant='secondary'>
								{TOOL_CALL_DENSITY_LABELS[access.toolCallDensityPolicy.defaultDensity]}
							</Badge>
						</dd>
					</div>
					<div className='flex min-h-11 items-center justify-between gap-4 px-3 py-2'>
						<dt className='text-sm text-muted-foreground'><LocalizedText text={"Member may change it"} /></dt>
						<dd>
							<Badge variant='secondary'>{access.toolCallDensityPolicy.canChange ? <LocalizedText text={"Yes"} /> : <LocalizedText text={"No"} />}</Badge>
						</dd>
					</div>
				</dl>
			</div>
		</div>
	);
}

function EffectiveRowSecurity({
	projectRowSecurity,
	databaseAccess,
	groupPolicies,
	state,
	onRetry,
}: {
	projectRowSecurity: ProjectRowSecurity;
	databaseAccess: DatabaseContextAccess;
	groupPolicies: UserGroupRowPolicies[];
	state: 'loading' | 'error' | 'ready';
	onRetry?: () => void;
}) {
	const license = useLicenseFeatures();
	const isLicensed = license.data?.['row-level-security'] === true;
	const accessibleProjectRowSecurity = filterProjectRowSecurityByDatabaseContext(projectRowSecurity, databaseAccess);

	return (
		<div className='flex min-w-0 flex-col gap-4'>
			<div>
				<h4 className='text-sm font-medium'><LocalizedText text={"Records this user can access"} /></h4>
				<p className='text-xs text-muted-foreground'><LocalizedText text={"Combined from all applicable groups. Matching-record rules are joined with OR."} /></p>
			</div>
			{license.isLoading ? (
				<SecurityStatus message='Checking record access license...' />
			) : license.isError || !license.data ? (
				<SecurityStatus message='Unable to verify record access rules.' />
			) : !isLicensed ? (
				<div className='flex items-start justify-between gap-4 rounded-lg border px-3 py-3'>
					<div className='min-w-0'>
						<p className='text-sm font-medium'><LocalizedText text={"Enterprise feature inactive"} /></p>
						<p className='text-xs text-muted-foreground'><LocalizedText text={"Record access rules are not currently enforced."} /></p>
					</div>
					<UpgradeToEnterprise />
				</div>
			) : state === 'loading' ? (
				<SecurityStatus message='Loading record access rules...' />
			) : state === 'error' ? (
				<SecurityStatus message='Failed to load record access rules' onRetry={onRetry} />
			) : projectRowSecurity.tables.length > 0 && accessibleProjectRowSecurity.tables.length === 0 ? (
				<RowSecurityEmptyState message='No tables with record rules are available to this user.' />
			) : (
				<ResolvedRowSecurity
					security={resolveWarehouseRowSecurity(accessibleProjectRowSecurity, groupPolicies)}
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
		<div className='flex min-w-0 flex-col gap-4'>
			<div>
				<h4 className='text-sm font-medium'><LocalizedText text={"Sensitive fields this user can access"} /></h4>
				<p className='text-xs text-muted-foreground'><LocalizedText text={"Visible fields are combined from all applicable groups."} /></p>
			</div>
			{license.isLoading ? (
				<SecurityStatus message='Checking sensitive-field access license...' />
			) : license.isError || !license.data ? (
				<SecurityStatus message='Unable to verify sensitive-field access.' />
			) : !isLicensed ? (
				<div className='flex items-start justify-between gap-4 rounded-lg border px-3 py-3'>
					<p className='text-sm font-medium'><LocalizedText text={"Enterprise feature inactive"} /></p>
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
							{table.access === 'full' ? <LocalizedText text={"All sensitive fields visible"} /> : <LocalizedText text={"Some fields hidden"} />}
						</Badge>
					</div>
					{table.access === 'restricted' && (
						<p className='text-xs text-muted-foreground'><LocalizedText text={"Hidden: "} />{table.deniedColumns.join(', ')}</p>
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
				<Button type='button' size='sm' variant='outline' className='rounded-full' onClick={onRetry}><LocalizedText text={"Retry"} /></Button>
			)}
		</div>
	);
}

function ResolvedRowSecurity({ security }: { security: WarehouseRowSecurity }) {
	if (!security.enforced) {
		return <RowSecurityEmptyState message='No record access rules configured.' />;
	}

	return (
		<div className='min-w-0 divide-y rounded-lg border'>
			{security.tables.map((table) => (
				<div
					key={`${table.databaseType}/${table.database}/${table.schema}/${table.table}`}
					className='flex min-w-0 flex-col gap-2 px-3 py-3'
				>
					<div className='flex min-w-0 items-center justify-between gap-3'>
						<p className='min-w-0 truncate text-sm font-medium'>
							{table.database}/{table.schema}/{table.table}
						</p>
						<RowSecurityStatusBadge access={table.access} />
					</div>
					{table.access === 'predicate' && (
						<pre className='max-w-full overflow-x-auto whitespace-pre-wrap rounded-md bg-muted px-3 py-2 font-mono text-xs text-foreground'><LocalizedText text={"WHERE "} />{table.predicate}
						</pre>
					)}
				</div>
			))}
		</div>
	);
}

function RowSecurityEmptyState({ message }: { message: string }) {
	return <div className='rounded-lg border px-3 py-3 text-sm text-muted-foreground'>{message}</div>;
}

function RowSecurityStatusBadge({
	access,
}: {
	access: Extract<WarehouseRowSecurity, { enforced: true }>['tables'][number]['access'];
}) {
	if (access === 'predicate') {
		return <Badge variant='success'><LocalizedText text={"Only matching records"} /></Badge>;
	}
	if (access === 'full') {
		return <Badge variant='secondary'><LocalizedText text={"All records"} /></Badge>;
	}
	return <Badge className='bg-accent text-accent-foreground'><LocalizedText text={"No records"} /></Badge>;
}
