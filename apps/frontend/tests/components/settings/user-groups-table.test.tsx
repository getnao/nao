// @vitest-environment jsdom

import {
	ALL_DOCS_CONTEXT_ACCESS,
	ALL_MCP_ACCESS,
	ALL_SKILLS_ACCESS,
	DEFAULT_TOOL_CALL_DENSITY_POLICY,
	EMPTY_DATABASE_CONTEXT_ACCESS,
	EMPTY_DOCS_CONTEXT_ACCESS,
	EMPTY_FILES_CONTEXT_ACCESS,
	EMPTY_MCP_ACCESS,
	EMPTY_PROJECT_COLUMN_SECURITY,
	EMPTY_PROJECT_ROW_SECURITY,
	EMPTY_SKILLS_ACCESS,
	EMPTY_USER_GROUP_SSO_MAPPINGS,
} from '@nao/shared';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubClipboard, stubResizeObserver, stubScrollIntoView } from '../../helpers/browser-stubs';
import { openDropdownMenu } from '../../helpers/dropdown-menu';
import type { Mock } from 'vitest';
import type { UserGroupEditorGroup, UserGroupEditorTab } from '@/components/settings/user-group-editor';
import type { UserGroupUserDetailTab } from '@/components/settings/user-group-user-detail';
import type { McpServerStatus, ProjectRowSecurity } from '@nao/shared';
import type { ComponentProps, MouseEventHandler, ReactNode } from 'react';
import {
	ConditionalRulesHelp,
	hasUserGroupEditorChanges,
	invalidateUserGroupQueries,
	resolveUserGroupEditorTab,
	UserGroupEditor,
} from '@/components/settings/user-group-editor';
import { UserGroupEffectiveContext } from '@/components/settings/user-group-effective-context';
import { UserGroupUserDetail } from '@/components/settings/user-group-user-detail';
import { resolveUserGroupsPageTab, UserGroupsTable } from '@/components/settings/user-groups-table';

const mocks = vi.hoisted(() => ({
	useLicenseFeatures: vi.fn(),
	useCustomStoriesEnabled: vi.fn(() => false),
	useQuery: vi.fn(),
	useMutation: vi.fn(),
	invalidateQueries: vi.fn(),
	fetchQuery: vi.fn(),
	mutate: vi.fn(),
	mutateAsync: vi.fn(),
	navigate: vi.fn(),
	copyText: vi.fn(),
}));

vi.mock('@/hooks/use-license', () => ({ useLicenseFeatures: mocks.useLicenseFeatures }));
vi.mock('@/hooks/use-custom-stories-enabled', () => ({ useCustomStoriesEnabled: mocks.useCustomStoriesEnabled }));
vi.mock('@tanstack/react-query', () => ({
	useQuery: (options?: { queryKey?: string[] }) =>
		options?.queryKey?.[0] === 'transfer-recipients' ? { data: [] } : mocks.useQuery(options),
	useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries, fetchQuery: mocks.fetchQuery }),
	useMutation: mocks.useMutation,
}));
vi.mock('@/components/group-impersonation', () => ({ ImpersonateGroupsButton: () => null }));
vi.mock('@tanstack/react-router', () => ({
	useNavigate: () => mocks.navigate,
	Link: ({
		children,
		onClick,
		to,
		className,
		title,
		'aria-label': ariaLabel,
	}: {
		children: ReactNode;
		onClick?: MouseEventHandler<HTMLAnchorElement>;
		to: string;
		className?: string;
		title?: string;
		'aria-label'?: string;
	}) => (
		<a href={to} onClick={onClick} className={className} title={title} aria-label={ariaLabel}>
			{children}
		</a>
	),
}));
vi.mock('@/lib/auth-client', () => ({
	useSession: () => ({ data: { user: { id: 'admin-id' } } }),
}));
vi.mock('@/main', () => ({
	trpc: {
		account: {
			resetPassword: { mutationOptions: vi.fn() },
		},
		automation: {
			countOwnedByUser: { queryOptions: vi.fn(() => ({ queryKey: ['owned-automations'] })) },
			transferAllFromUser: { mutationOptions: vi.fn() },
		},
		authConfig: {
			microsoft: { isSetup: { queryOptions: vi.fn(() => ({ queryKey: ['microsoft-config'] })) } },
			oidc: { getConfig: { queryOptions: vi.fn(() => ({ queryKey: ['oidc-config'] })) } },
			sso: { getStatus: { queryOptions: vi.fn(() => ({ queryKey: ['sso-status'] })) } },
		},
		contextExplorer: {
			readFile: { queryOptions: vi.fn(() => ({ queryKey: ['rules-file'] })) },
		},
		project: {
			getDatabaseObjects: { queryKey: vi.fn(() => ['database-objects']) },
			getAgentSettings: { queryOptions: vi.fn(() => ({ queryKey: ['agent-settings'] })) },
			getLlmAccessReadiness: {
				queryKey: vi.fn(() => ['llm-access-readiness']),
				queryOptions: vi.fn(() => ({ queryKey: ['llm-access-readiness'] })),
			},
			getLlmConfigs: { queryOptions: vi.fn(() => ({ queryKey: ['llm-configs'] })) },
			listAllUsersWithRoles: { queryKey: vi.fn(() => ['project-members']) },
			listTransferRecipients: {
				queryOptions: vi.fn(() => ({ queryKey: ['transfer-recipients'] })),
				queryKey: vi.fn(() => ['transfer-recipients']),
			},
			removeProjectMember: { mutationOptions: vi.fn() },
		},
		story: {
			countOwnedStories: { queryOptions: vi.fn(() => ({ queryKey: ['owned-stories'] })) },
			listTransferRecipients: { queryKey: vi.fn(() => ['story-transfer-recipients']) },
			transferAllFromUser: { mutationOptions: vi.fn() },
		},
		system: {
			getPublicConfig: { queryOptions: vi.fn(() => ({ queryKey: ['system-config'] })) },
		},
		user: {
			addUserToProject: { mutationOptions: vi.fn() },
			modify: { mutationOptions: vi.fn() },
		},
		mcp: {
			getServers: { queryOptions: vi.fn(() => ({ queryKey: ['mcp-servers'] })) },
		},
		skill: {
			catalog: { queryOptions: vi.fn(() => ({ queryKey: ['skill-catalog'] })) },
		},
		memberBudget: {
			getSettings: { queryOptions: vi.fn(() => ({ queryKey: ['member-budget-settings'] })) },
			getOverview: { queryOptions: vi.fn(() => ({ queryKey: ['member-budget-overview'] })) },
			getForMember: { queryOptions: vi.fn(() => ({ queryKey: ['member-budget-for-member'] })) },
			setPersonalBudget: { mutationOptions: vi.fn() },
		},
		storyFolder: {
			listTree: { queryOptions: vi.fn(() => ({ queryKey: ['story-folder-tree'] })) },
			access: { queryKey: vi.fn(() => ['story-folder-access']) },
		},
		storyShare: {
			getShareSettings: { queryKey: vi.fn(() => ['story-share-settings']) },
		},
		userGroup: {
			overview: { queryOptions: vi.fn(), queryKey: vi.fn(() => ['overview']) },
			configStatus: { queryOptions: vi.fn(() => ({ queryKey: ['config-status'] })) },
			contextCatalog: { queryOptions: vi.fn(() => ({ queryKey: ['context-catalog'] })) },
			docsContextCatalog: { queryOptions: vi.fn(() => ({ queryKey: ['docs-context-catalog'] })) },
			filesContextCatalog: { queryOptions: vi.fn(() => ({ queryKey: ['files-context-catalog'] })) },
			columnSecurity: {
				queryOptions: vi.fn(() => ({ queryKey: ['column-security'] })),
				queryKey: vi.fn(() => ['column-security']),
			},
			rowSecurity: {
				queryOptions: vi.fn(() => ({ queryKey: ['row-security'] })),
				queryKey: vi.fn(() => ['row-security']),
			},
			updateColumnSecurity: { mutationOptions: vi.fn() },
			updateRowSecurity: { mutationOptions: vi.fn() },
			effectiveAccess: { queryKey: vi.fn(() => ['effective-access']) },
			effectiveAccessForUser: { queryKey: vi.fn(() => ['effective-access-for-user']) },
			previewProjectSharingRevocation: {
				queryOptions: vi.fn((input: unknown) => ({ queryKey: ['preview-project-sharing-revocation', input] })),
			},
			effectiveOidcEnvMappings: {
				queryOptions: vi.fn(() => ({ queryKey: ['effective-oidc-env-mappings'] })),
				queryKey: vi.fn(() => ['effective-oidc-env-mappings']),
			},
			effectiveMicrosoftEnvMappings: {
				queryOptions: vi.fn(() => ({ queryKey: ['effective-microsoft-env-mappings'] })),
				queryKey: vi.fn(() => ['effective-microsoft-env-mappings']),
			},
			setMembership: { mutationOptions: vi.fn() },
			setMemberships: { mutationKey: () => ['set-memberships'] },
			create: { mutationOptions: vi.fn() },
			update: { mutationOptions: vi.fn() },
			updateLlmAccess: { mutationOptions: vi.fn() },
			updateLocalSettings: { mutationOptions: vi.fn() },
			delete: { mutationOptions: vi.fn() },
		},
	},
	trpcClient: {
		userGroup: {
			exportConfig: { query: vi.fn() },
		},
	},
}));
vi.mock('@/components/settings/llm-access-mode-control', () => ({
	LlmAccessModeControl: () => null,
}));
vi.mock('@/components/settings/tool-call-density-slider', () => ({
	ToolCallDensitySlider: ({
		onValueChange,
		disabled,
	}: {
		onValueChange: (density: 'compact' | 'detailed') => void;
		disabled?: boolean;
	}) => (
		<button onClick={() => onValueChange('compact')} disabled={disabled}>
			Density slider
		</button>
	),
}));
vi.mock('@/components/settings/user-group-folders', () => ({
	listGroupTeamFolderIds: () => [],
	UserGroupFolders: () => null,
}));
vi.mock('@/components/settings/user-group-context-access', () => ({
	UserGroupDataAccess: ({
		databaseAccess,
		onDatabaseAccessChange,
		rowSecurity,
		rowSecurityState,
		onRetryRowSecurity,
	}: {
		databaseAccess:
			| { mode: 'all'; strict: boolean }
			| { mode: 'restricted'; strict: boolean; grants: unknown[]; patterns: string[] };
		onDatabaseAccessChange: (access: {
			mode: 'all' | 'restricted';
			strict: boolean;
			grants?: unknown[];
			patterns?: string[];
		}) => void;
		rowSecurity?: ProjectRowSecurity;
		rowSecurityState?: 'loading' | 'error' | 'ready';
		onRetryRowSecurity?: () => void;
	}) => (
		<div>
			<button onClick={() => onDatabaseAccessChange({ mode: 'all', strict: databaseAccess.strict })}>
				Context permissions
			</button>
			<button
				onClick={() =>
					onDatabaseAccessChange({
						mode: 'restricted',
						strict: databaseAccess.strict,
						grants: [],
						patterns: [],
					})
				}
			>
				Remove Context permissions
			</button>
			<button
				aria-pressed={databaseAccess.strict}
				onClick={() => onDatabaseAccessChange({ ...databaseAccess, strict: !databaseAccess.strict })}
			>
				Strict mode
			</button>
			{databaseAccess.mode === 'restricted' && (
				<>
					<button
						onClick={() =>
							onDatabaseAccessChange({
								...databaseAccess,
								patterns: [...databaseAccess.patterns, 'sales.*'],
							})
						}
					>
						Add test pattern
					</button>
					<span>{databaseAccess.patterns.join(', ')}</span>
				</>
			)}
			{rowSecurityState === 'loading' && <span>Loading record access rules...</span>}
			{rowSecurityState === 'error' && (
				<>
					<span>Failed to load record access rules</span>
					<button onClick={onRetryRowSecurity}>Retry record access rules</button>
				</>
			)}
			{rowSecurityState === 'ready' &&
				rowSecurity?.tables.map((table) => (
					<span key={table.table}>{table.table} record access available</span>
				))}
		</div>
	),
	groupDatabaseContextObjects: (
		objects: Array<{ databaseType: string; database: string; schema: string; table: string; columns?: string[] }>,
	) => {
		const databases = new Map<
			string,
			{
				kind: 'database';
				key: string;
				databaseType: string;
				database: string;
				schemas: Map<
					string,
					{
						kind: 'schema';
						key: string;
						databaseType: string;
						database: string;
						schema: string;
						tables: typeof objects;
					}
				>;
			}
		>();
		for (const object of objects) {
			const databaseKey = `${object.databaseType}\0${object.database}`;
			const database = databases.get(databaseKey) ?? {
				kind: 'database' as const,
				key: databaseKey,
				databaseType: object.databaseType,
				database: object.database,
				schemas: new Map(),
			};
			const schemaKey = `${databaseKey}\0${object.schema}`;
			const schema = database.schemas.get(schemaKey) ?? {
				kind: 'schema' as const,
				key: schemaKey,
				databaseType: object.databaseType,
				database: object.database,
				schema: object.schema,
				tables: [],
			};
			schema.tables.push(object);
			database.schemas.set(schemaKey, schema);
			databases.set(databaseKey, database);
		}
		return [...databases.values()].map((database) => ({
			...database,
			schemas: [...database.schemas.values()],
		}));
	},
	getDatabaseContextTableSelectionSummary: () => '0 tables',
}));
const allUsers = {
	id: 'all-users',
	name: 'All Users',
	isDefault: true,
	featureGrants: [],
	toolCallDensityPolicy: DEFAULT_TOOL_CALL_DENSITY_POLICY,
	projectSharing: 'inherit' as const,
	showAllSettings: true,
	advancedContextExplorer: true,
	preloadedSkills: [] as string[],
	databaseAccess: { mode: 'all' as const, strict: false },
	docsAccess: ALL_DOCS_CONTEXT_ACCESS,
	filesAccess: { mode: 'all' as const },
	mcpAccess: ALL_MCP_ACCESS,
	skillsAccess: ALL_SKILLS_ACCESS,
	ssoMappings: EMPTY_USER_GROUP_SSO_MAPPINGS,
	llmConfigIds: [] as string[],
	llmModelIdsByConfig: {},
	semanticLayerMode: null,
};
const analysts = {
	...allUsers,
	id: 'analysts',
	name: 'Analysts',
	isDefault: false,
	showAllSettings: false,
	advancedContextExplorer: false,
	databaseAccess: { ...EMPTY_DATABASE_CONTEXT_ACCESS, strict: false },
	docsAccess: EMPTY_DOCS_CONTEXT_ACCESS,
	filesAccess: EMPTY_FILES_CONTEXT_ACCESS,
	mcpAccess: EMPTY_MCP_ACCESS,
	skillsAccess: EMPTY_SKILLS_ACCESS,
};
const rowSecurityIdentity = {
	databaseType: 'duckdb',
	database: 'sales',
	schema: 'main',
	table: 'orders',
};
const rowSecurityTable = {
	...rowSecurityIdentity,
	constraintColumns: ['tenant_id'],
};
const rowSecurityRegistry: ProjectRowSecurity = { version: 1, tables: [rowSecurityTable] };
const orderDatabaseAccess = {
	mode: 'restricted' as const,
	strict: true,
	grants: [{ kind: 'table' as const, ...rowSecurityIdentity }],
	patterns: [],
};
const guidedTenantPolicies = {
	version: 1 as const,
	policies: [
		{
			...rowSecurityIdentity,
			access: 'predicate' as const,
			mode: 'guided' as const,
			combinator: 'and' as const,
			conditions: [{ column: 'tenant_id', operator: 'equals' as const, value: '7' }],
		},
	],
};
const sqlTenantPolicies = {
	version: 1 as const,
	policies: [
		{
			...rowSecurityIdentity,
			access: 'predicate' as const,
			mode: 'sql' as const,
			predicate: 'WHERE tenant_id = 7',
		},
	],
};
const fullAccessPolicies = { version: 1 as const, policies: [{ ...rowSecurityIdentity, access: 'full' as const }] };
const groupWithStaleOidcMapping = {
	...analysts,
	ssoMappings: {
		version: 1 as const,
		providers: { oidc: ['finance-team'], microsoft: [] },
	},
};
const groupsAtFreeLimit = [
	allUsers,
	analysts,
	{ ...analysts, id: 'finance', name: 'Finance' },
	{ ...analysts, id: 'operations', name: 'Operations' },
];
const oktaConfig = { providerId: 'okta', providerName: 'Okta', organizationRolesManagedByIdp: false };
const overview = {
	groups: [allUsers, analysts],
	users: [
		{
			id: 'project-user',
			name: 'Project User',
			email: 'project@example.com',
			role: 'user',
			status: 'active',
			source: 'project',
			hasPassword: true,
		},
		{
			id: 'organization-user',
			name: 'Organisation User',
			email: 'organization@example.com',
			role: 'viewer',
			status: 'active',
			source: 'organization',
			hasPassword: true,
		},
	],
	memberships: [
		{ groupId: 'all-users', userId: 'project-user' },
		{ groupId: 'all-users', userId: 'organization-user' },
		{ groupId: 'analysts', userId: 'project-user' },
	],
	ssoMemberships: [],
};

beforeEach(() => {
	mocks.useCustomStoriesEnabled.mockReturnValue(false);
	mocks.mutate.mockReset();
	mocks.mutateAsync.mockReset();
	mocks.invalidateQueries.mockReset();
	mocks.fetchQuery.mockReset();
	mocks.copyText.mockReset().mockResolvedValue(undefined);
	stubClipboard(mocks.copyText);
	mocks.useLicenseFeatures.mockReturnValue({
		isLoading: false,
		isError: false,
		data: { sso: true, 'user-groups': true, 'row-level-security': false },
	});
	mocks.useQuery.mockImplementation((options?: { queryKey?: string[] }) => {
		const queryKey = options?.queryKey?.[0];
		if (queryKey === 'llm-access-readiness') {
			return { isLoading: false, isError: false, data: { mode: 'user_group' } };
		}
		if (queryKey === 'effective-oidc-env-mappings' || queryKey === 'effective-microsoft-env-mappings') {
			return { isLoading: false, isError: false, isSuccess: true, data: [], refetch: vi.fn() };
		}
		return {
			isLoading: false,
			isError: false,
			data:
				queryKey === 'oidc-config'
					? null
					: queryKey === 'microsoft-config'
						? false
						: queryKey === 'config-status'
							? {
									mode: 'ui',
									appliedAt: null,
									lastAttemptFailed: false,
									errorMessage: null,
									pendingEmails: [],
								}
							: queryKey === 'column-security' || queryKey === 'row-security'
								? { version: 1, tables: [] }
								: queryKey === 'rules-file'
									? { content: '', hash: 'rules-hash' }
									: queryKey === 'member-budget-overview'
										? { period: 'month', defaultLimitUsd: 0, groups: [], members: [] }
										: queryKey === 'llm-configs'
											? {
													projectConfigs: [
														{
															id: 'credential-a',
															name: 'OpenAI production',
															provider: 'openai',
															baseUrl: null,
														},
														{
															id: 'credential-b',
															name: 'OpenAI backup',
															provider: 'openai',
															baseUrl: null,
														},
													],
												}
											: queryKey === 'context-catalog'
												? { syncState: 'ready', objects: [] }
												: queryKey === 'docs-context-catalog'
													? { syncState: 'ready', entries: [] }
													: overview,
		};
	});
	mocks.useMutation.mockReturnValue({
		mutate: mocks.mutate,
		mutateAsync: mocks.mutateAsync,
		isPending: false,
	});
	mocks.invalidateQueries.mockResolvedValue(undefined);
	mocks.navigate.mockReset();
	stubResizeObserver();
	stubScrollIntoView();
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('UserGroupsTable', () => {
	it.each([
		{ isLoading: true, isError: false, actionName: 'Loading group access...' },
		{ isLoading: false, isError: true, actionName: 'Create group unavailable' },
	])('keeps groups visible but blocks creation while license resolution is unavailable', (licenseState) => {
		mocks.useLicenseFeatures.mockReturnValue({ ...licenseState, data: undefined });
		mockOverview({ groups: groupsAtFreeLimit });
		render(<UserGroupsTable tab='groups' onTabChange={vi.fn()} />);

		expect(screen.getByRole('row', { name: /All Users/ })).toBeTruthy();
		expect(screen.getByRole('row', { name: /Analysts/ })).toBeTruthy();
		expect((screen.getByRole('button', { name: licenseState.actionName }) as HTMLButtonElement).disabled).toBe(
			true,
		);
		expect(screen.queryByText('Enterprise')).toBeNull();
	});

	it('renders free User Groups and keeps existing groups manageable', () => {
		mockFreeLicense();
		render(<UserGroupsTable tab='groups' onTabChange={vi.fn()} />);

		expect(screen.getByRole('row', { name: /Analysts/ })).toBeTruthy();
		fireEvent.click(screen.getByRole('row', { name: /Analysts/ }));
		expect(mocks.navigate).toHaveBeenCalledWith(groupEditorRoute('analysts'));
	});

	it('shows group rows and the create action', () => {
		render(<UserGroupsTable tab='groups' onTabChange={vi.fn()} />);

		expect(screen.getByRole('tab', { name: 'Manage Groups' }).getAttribute('aria-selected')).toBe('true');
		expect(screen.getByRole('columnheader', { name: 'Group' })).toBeTruthy();
		expect(screen.getAllByRole('columnheader')).toHaveLength(3);
		expect(screen.getByRole('link', { name: 'All Users' })).toBeTruthy();
		expect(screen.getByText('Default')).toBeTruthy();
		expect(screen.getByRole('row', { name: /All Users/ })).toBeTruthy();
		expect(screen.getByRole('row', { name: /Analysts/ })).toBeTruthy();
		expect(screen.getByText('Group access')).toBeTruthy();
		expect(
			screen.getByText('Configure the features, database tables, docs, and project files each group can access.'),
		).toBeTruthy();
		expect(screen.getByText('No features · All tables · Not strict · All docs · All files')).toBeTruthy();
		expect(screen.getByText('No features · No tables · Not strict · No docs · No files')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Create group' })).toBeTruthy();
	});

	it('configures project constraint columns when RLS is licensed', () => {
		mocks.useLicenseFeatures.mockReturnValue({
			isLoading: false,
			isError: false,
			data: { 'user-groups': true, 'row-level-security': true },
		});
		mocks.useQuery.mockImplementation((options?: { queryKey?: string[] }) => ({
			isLoading: false,
			isError: false,
			data:
				options?.queryKey?.[0] === 'context-catalog'
					? {
							syncState: 'ready',
							objects: [
								{
									databaseType: 'duckdb',
									database: 'sales',
									schema: 'main',
									table: 'orders',
									columns: ['tenant_id', 'total'],
								},
							],
						}
					: options?.queryKey?.[0] === 'docs-context-catalog'
						? { syncState: 'ready', entries: [] }
						: options?.queryKey?.[0] === 'column-security' || options?.queryKey?.[0] === 'row-security'
							? { version: 1, tables: [] }
							: overview,
		}));

		render(<UserGroupsTable tab='security' onTabChange={vi.fn()} />);
		fireEvent.click(screen.getAllByRole('button', { name: 'Add table' })[0]);
		fireEvent.click(screen.getByRole('button', { name: 'Expand sales database' }));
		fireEvent.click(screen.getByRole('button', { name: 'Expand main schema' }));
		fireEvent.click(screen.getByRole('button', { name: 'Expand orders table columns' }));
		fireEvent.click(screen.getByRole('checkbox', { name: 'tenant_id rule field for orders' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(mocks.mutate).toHaveBeenCalledWith(
			{
				version: 1,
				tables: [
					{
						databaseType: 'duckdb',
						database: 'sales',
						schema: 'main',
						table: 'orders',
						constraintColumns: ['tenant_id'],
					},
				],
			},
			expect.objectContaining({ onSuccess: expect.any(Function) }),
		);
	});

	it('shows catalog states in group summaries and retries errors', () => {
		const retryTables = vi.fn();
		const retryDocs = vi.fn();
		mocks.useQuery
			.mockReturnValueOnce({ isLoading: false, isError: false, data: overview })
			.mockReturnValueOnce({ isLoading: true, isError: false, data: undefined, refetch: retryTables })
			.mockReturnValueOnce({ isLoading: false, isError: true, data: undefined, refetch: retryDocs });

		render(<UserGroupsTable tab='groups' onTabChange={vi.fn()} />);

		expect(screen.getAllByText(/Loading tables/)).toHaveLength(2);
		expect(screen.getAllByText(/Docs unavailable/)).toHaveLength(2);
		expect(screen.queryByText(/No tables/)).toBeNull();
		expect(screen.queryByText(/No docs/)).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Retry docs for Analysts' }));
		expect(retryDocs).toHaveBeenCalledOnce();
		expect(retryTables).not.toHaveBeenCalled();
		expect(mocks.navigate).not.toHaveBeenCalled();
	});

	it('keeps the users table available when catalogs fail', () => {
		mocks.useQuery
			.mockReturnValueOnce({ isLoading: false, isError: false, data: overview })
			.mockReturnValueOnce({ isLoading: false, isError: true, data: undefined, refetch: vi.fn() })
			.mockReturnValueOnce({ isLoading: false, isError: true, data: undefined, refetch: vi.fn() });

		render(<UserGroupsTable tab='users' onTabChange={vi.fn()} />);

		expect(screen.getByText('Project User')).toBeTruthy();
		expect(screen.getByText('Organisation User')).toBeTruthy();
		expect(screen.queryByText(/unavailable/i)).toBeNull();
	});

	it('orders active groups by name before locked groups without mutating query data', () => {
		const groups = [
			{ id: 'aardvark', name: 'Aardvark', isDefault: false, isLocked: true as const },
			{ ...analysts, id: 'zulu', name: 'Zulu' },
			allUsers,
			{ id: 'beta', name: 'Beta', isDefault: false, isLocked: true as const },
			analysts,
		];
		mockOverview({ groups });
		render(<UserGroupsTable tab='groups' onTabChange={vi.fn()} />);

		const expectedNames = ['All Users', 'Analysts', 'Zulu', 'Aardvark', 'Beta'];
		const renderedNames = screen
			.getAllByRole('row')
			.slice(1)
			.map((row) => expectedNames.find((name) => row.textContent?.includes(name)));

		expect(renderedNames).toEqual(expectedNames);
		expect(groups.map((group) => group.id)).toEqual(['aardvark', 'zulu', 'all-users', 'beta', 'analysts']);
	});

	it('filters groups by name and shows an empty state when nothing matches', () => {
		mocks.useQuery.mockReturnValue({
			isLoading: false,
			isError: false,
			data: { ...overview, groups: [allUsers, analysts, { ...analysts, id: 'finance', name: 'Finance' }] },
		});
		render(<UserGroupsTable tab='groups' onTabChange={vi.fn()} />);
		const search = screen.getByRole('searchbox', { name: 'Search groups' });

		fireEvent.change(search, { target: { value: '  fin ' } });
		expect(screen.getByRole('row', { name: /Finance/ })).toBeTruthy();
		expect(screen.queryByRole('row', { name: /Analysts/ })).toBeNull();
		expect(screen.queryByRole('row', { name: /All Users/ })).toBeNull();

		fireEvent.change(search, { target: { value: 'marketing' } });
		expect(screen.getByText('No groups match your search.')).toBeTruthy();

		fireEvent.change(search, { target: { value: '' } });
		expect(screen.getAllByRole('row')).toHaveLength(4);
	});

	it('navigates from a group row and the create action', () => {
		render(<UserGroupsTable tab='groups' onTabChange={vi.fn()} />);

		fireEvent.click(screen.getByRole('row', { name: /Analysts/ }));
		expect(mocks.navigate).toHaveBeenCalledWith(groupEditorRoute('analysts'));

		fireEvent.click(screen.getByRole('button', { name: 'Create group' }));
		expect(mocks.navigate).toHaveBeenLastCalledWith(groupEditorRoute('new'));
	});

	it('shows locked groups without navigation or active access details', async () => {
		mockOverview({
			groups: [allUsers, analysts, { id: 'archived', name: 'Archived', isDefault: false, isLocked: true }],
		});
		render(<UserGroupsTable tab='groups' onTabChange={vi.fn()} />);

		const lockedRow = screen.getByRole('row', { name: /Archived/ });
		expect(lockedRow.className).not.toContain('cursor-pointer');
		expect(screen.queryByRole('link', { name: 'Archived' })).toBeNull();
		expect(lockedRow.textContent).toContain('Inactive');
		expect(lockedRow.textContent).toContain('Locked');

		fireEvent.click(lockedRow);
		expect(mocks.navigate).not.toHaveBeenCalled();
		const upgradeTrigger = screen.getByRole('button', { name: 'Archived requires Enterprise' });
		expect(upgradeTrigger.className).toContain('cursor-pointer');
		fireEvent.click(upgradeTrigger);
		expect(
			await screen.findByText('The free plan allows only 3 custom groups. Upgrade to Enterprise to have more.'),
		).toBeTruthy();
		expect(screen.getAllByRole('link', { name: 'Upgrade to Enterprise' }).length).toBeGreaterThan(0);
	});

	it('creates on free below the custom-group limit and excludes All Users from the count', () => {
		mockFreeLicense();
		mockOverview({ groups: [allUsers, analysts, { ...analysts, id: 'finance', name: 'Finance' }] });
		render(<UserGroupsTable tab='groups' onTabChange={vi.fn()} />);

		fireEvent.click(screen.getByRole('button', { name: 'Create group' }));
		expect(mocks.navigate).toHaveBeenCalledWith(groupEditorRoute('new'));
	});

	it('opens the Enterprise nudge instead of creating at the free custom-group limit', async () => {
		mockFreeLicense();
		mockOverview({ groups: groupsAtFreeLimit });
		render(<UserGroupsTable tab='groups' onTabChange={vi.fn()} />);

		const createGroupButton = screen.getByRole('button', { name: 'Create group' });
		expect(createGroupButton.classList.contains('w-72')).toBe(true);
		fireEvent.click(createGroupButton);

		expect(mocks.navigate).not.toHaveBeenCalled();
		expect(
			await screen.findByText('The free plan allows only 3 custom groups. Upgrade to Enterprise to create more.'),
		).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Upgrade to Enterprise' }).getAttribute('href')).toBe(
			'/settings/enterprise',
		);
	});

	it('creates beyond the free limit with the unlimited-groups entitlement', () => {
		mockOverview({ groups: groupsAtFreeLimit });
		render(<UserGroupsTable tab='groups' onTabChange={vi.fn()} />);

		fireEvent.click(screen.getByRole('button', { name: 'Create group' }));
		expect(mocks.navigate).toHaveBeenCalledWith(groupEditorRoute('new'));
	});

	it('shows the existing users table', () => {
		render(<UserGroupsTable tab='users' onTabChange={vi.fn()} />);

		expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
			'Users',
			'Manage Groups',
			'Data protection',
		]);
		expect(screen.getByRole('tab', { name: 'Users' }).getAttribute('aria-selected')).toBe('true');
		expect(screen.getByRole('columnheader', { name: 'User' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Add member' })).toBeTruthy();
		expect(screen.getByText('Project Team')).toBeTruthy();
		expect(screen.getByText('Organisation Members')).toBeTruthy();
		expect(screen.getByText('Project User')).toBeTruthy();
		expect(screen.getByText('Organisation User')).toBeTruthy();
	});

	it('navigates from user rows but not from the groups dropdown', () => {
		render(<UserGroupsTable tab='users' onTabChange={vi.fn()} />);

		const userRow = screen.getByRole('row', { name: /Project User/ });
		expect(userRow.className).toContain('cursor-pointer');
		expect(userRow.className).toContain('hover:bg-muted/50');
		expect(screen.getByRole('link', { name: 'Project User' })).toBeTruthy();

		fireEvent.click(userRow);
		expect(mocks.navigate).toHaveBeenCalledWith({
			to: '/settings/project/user-groups/users/$userId',
			params: { userId: 'project-user' },
			search: { tab: 'features' },
		});

		mocks.navigate.mockReset();
		fireEvent.click(screen.getByRole('button', { name: /Manage groups for Project User/ }));
		expect(mocks.navigate).not.toHaveBeenCalled();
	});

	it('updates group membership from the dropdown without opening the user', () => {
		render(<UserGroupsTable tab='users' onTabChange={vi.fn()} />);

		openDropdownMenu(/Manage groups for Organisation User/);
		fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Analysts' }));

		expect(mocks.mutate).toHaveBeenCalledWith({
			groupId: 'analysts',
			userId: 'organization-user',
			isMember: true,
		});
		expect(mocks.navigate).not.toHaveBeenCalled();
		expect(screen.getByRole('menuitemcheckbox', { name: 'Analysts' })).toBeTruthy();
	});

	it('removes a membership from its group token without opening the user', () => {
		render(<UserGroupsTable tab='users' onTabChange={vi.fn()} />);

		expect(screen.queryByRole('button', { name: 'Remove group All Users' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Remove group Analysts' }));

		expect(mocks.mutate).toHaveBeenCalledWith({
			groupId: 'analysts',
			userId: 'project-user',
			isMember: false,
		});
		expect(mocks.navigate).not.toHaveBeenCalled();
	});

	it('blocks group token removal while a membership update is pending', () => {
		mocks.useMutation.mockReturnValue({ mutate: mocks.mutate, mutateAsync: mocks.mutateAsync, isPending: true });
		render(<UserGroupsTable tab='users' onTabChange={vi.fn()} />);

		const removeButton = screen.getByRole('button', { name: 'Remove group Analysts' }) as HTMLButtonElement;
		expect(removeButton.disabled).toBe(true);
		fireEvent.click(removeButton);
		expect(mocks.mutate).not.toHaveBeenCalled();
	});

	it('omits locked groups from user chips and assignment menus', () => {
		mockOverview({
			groups: [allUsers, analysts, { id: 'archived', name: 'Archived', isDefault: false, isLocked: true }],
			memberships: [...overview.memberships, { groupId: 'archived', userId: 'project-user' }],
		});
		render(<UserGroupsTable tab='users' onTabChange={vi.fn()} />);

		expect(
			screen.getByRole('button', { name: /Manage groups for Project User/ }).getAttribute('aria-label'),
		).not.toContain('Archived');
		openDropdownMenu(/Manage groups for Project User/);
		expect(screen.queryByRole('menuitemcheckbox', { name: 'Archived' })).toBeNull();
	});

	it('marks SSO-managed memberships and prevents removing them manually', () => {
		mockSsoProviders(null, false, {
			...overview,
			memberships: [...overview.memberships, { groupId: 'analysts', userId: 'organization-user' }],
			ssoMemberships: [{ groupId: 'analysts', userId: 'organization-user', provider: 'oidc' }],
		});
		render(<UserGroupsTable tab='users' onTabChange={vi.fn()} />);

		openDropdownMenu(/Manage groups for Organisation User/);
		const managedMembership = screen.getByRole('menuitemcheckbox', { name: 'Analysts, managed by SSO' });
		expect(managedMembership.getAttribute('data-disabled')).not.toBeNull();
		expect(screen.getByText('Managed by SSO')).toBeTruthy();
		fireEvent.click(managedMembership);
		expect(mocks.mutate).not.toHaveBeenCalled();
		expect(
			within(screen.getByRole('row', { name: /Organisation User/, hidden: true })).queryByRole('button', {
				name: 'Remove group Analysts',
				hidden: true,
			}),
		).toBeNull();
	});

	it('keeps the users table columns fixed while group tokens wrap inside their cell', () => {
		render(<UserGroupsTable tab='users' onTabChange={vi.fn()} />);

		const table = screen.getByRole('table');
		const headers = screen.getAllByRole('columnheader');
		const projectUserCells = screen.getByRole('row', { name: /Project User/ }).querySelectorAll('td');
		const groupsButton = screen.getByRole('button', { name: /Manage groups for Project User/ });

		expect(table.classList.contains('table-fixed')).toBe(true);
		expect(table.classList.contains('min-w-3xl')).toBe(true);
		expect(headers[0]?.classList.contains('w-10')).toBe(true);
		expect(headers[1]?.classList.contains('w-[32%]')).toBe(true);
		expect(headers[2]?.classList.contains('w-1/5')).toBe(true);
		expect(headers[3]?.classList.contains('w-[38%]')).toBe(true);
		expect(projectUserCells[3]?.classList.contains('overflow-hidden')).toBe(true);
		expect(groupsButton.parentElement?.classList.contains('w-full')).toBe(true);
		expect(groupsButton.parentElement?.classList.contains('flex-wrap')).toBe(true);
	});

	it('reports tab changes to the route', () => {
		const onTabChange = vi.fn();
		render(<UserGroupsTable tab='groups' onTabChange={onTabChange} />);

		fireEvent.click(screen.getByRole('tab', { name: 'Users' }));
		expect(onTabChange).toHaveBeenCalledWith('users');
	});

	it('defaults invalid search tabs to users and preserves groups links', () => {
		expect(resolveUserGroupsPageTab(undefined)).toBe('users');
		expect(resolveUserGroupsPageTab('invalid')).toBe('users');
		expect(resolveUserGroupsPageTab('groups')).toBe('groups');
		expect(resolveUserGroupsPageTab('security')).toBe('security');
	});
});

describe('ConditionalRulesHelp', () => {
	it('shows only effective matching rules from RULES.md', () => {
		mocks.useQuery.mockReturnValue({
			isLoading: false,
			isError: false,
			data: {
				content: [
					'Global rule',
					'{% if group("analysts", "finance") %}',
					'Analyst-specific rule',
					'{% if group("finance") %}',
					'Finance-only nested rule',
					'{% endif %}',
					'{% endif %}',
					'{% if group("marketing") %}',
					'Marketing-only rule',
					'{% endif %}',
					'Global ending',
				].join('\n'),
			},
		});

		render(<ConditionalRulesHelp groupName='Analysts' />);

		expect(screen.getByText('This group has specific rules in RULES.md.')).toBeTruthy();
		const code = screen.getByText((_content, element) => element?.tagName === 'CODE');
		expect(code.textContent).toBe('Analyst-specific rule\n');
		expect(code.textContent).not.toContain('{% if');
		expect(code.textContent).not.toContain('{% endif %}');
		expect(code.textContent).not.toContain('Global rule');
		expect(code.textContent).not.toContain('Finance-only nested rule');
		expect(code.textContent).not.toContain('Marketing-only rule');
	});

	it('shows a wrapping example for a group without matching rules and copies it', () => {
		mocks.useQuery.mockReturnValue({
			isLoading: false,
			isError: false,
			data: { content: '{% if group("marketing") %}\nMarketing only\n{% endif %}\n' },
		});

		render(<ConditionalRulesHelp groupName='Analysts' />);

		expect(screen.getByText('Add a conditional block to RULES.md to give this group specific rules.')).toBeTruthy();
		const code = screen.getByText((_content, element) => element?.tagName === 'CODE');
		const expectedSnippet = '{% if group("Analysts") %}\nGroup-specific instructions...\n{% endif %}';
		expect(code.textContent).toBe(expectedSnippet);
		const pre = code.closest('pre');
		expect(pre?.classList.contains('whitespace-pre-wrap')).toBe(true);
		expect(pre?.classList.contains('[overflow-wrap:anywhere]')).toBe(true);
		expect(pre?.classList.contains('overflow-x-auto')).toBe(false);
		fireEvent.click(screen.getByRole('button', { name: 'Copy conditional rules snippet' }));
		expect(mocks.copyText).toHaveBeenCalledWith(expectedSnippet);
		expect(screen.queryByText('Open File Explorer')).toBeNull();
	});

	it('prompts for a group name without flashing the loading state', () => {
		mocks.useQuery.mockReturnValue({ isLoading: true, isError: false, data: undefined });

		render(<ConditionalRulesHelp groupName='  ' />);

		expect(screen.getByText('Enter a group name to generate a snippet.')).toBeTruthy();
		expect(screen.queryByText('Loading RULES.md...')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Copy conditional rules snippet' })).toBeNull();
	});

	it('shows a compact loading state', () => {
		mocks.useQuery.mockReturnValue({ isLoading: true, isError: false, data: undefined });

		render(<ConditionalRulesHelp groupName='Analysts' />);

		expect(screen.getByText('Loading RULES.md...')).toBeTruthy();
		expect(screen.queryByText(/Group-specific instructions/)).toBeNull();
	});

	it('falls back to the example when RULES.md cannot be read', () => {
		mocks.useQuery.mockReturnValue({ isLoading: false, isError: true, data: undefined });

		render(<ConditionalRulesHelp groupName='Analysts' />);

		expect(screen.getByText(/Group-specific instructions/)).toBeTruthy();
	});
});

describe('UserGroupEditor', () => {
	it('disables editing controls when groups.yaml owns the group', () => {
		render(
			<UserGroupEditor
				group={analysts}
				readOnly
				activeTab='features'
				onTabChange={vi.fn()}
				onCancelNew={vi.fn()}
				onCreated={vi.fn()}
				onDeleted={vi.fn()}
			/>,
		);

		expect(screen.getByRole('textbox', { name: 'Group name' }).hasAttribute('disabled')).toBe(true);
		expect(screen.queryByRole('button', { name: 'Delete group' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
	});

	it('invalidates effective user access, database objects and story share settings with user-group queries', async () => {
		const queryClient = {
			invalidateQueries: mocks.invalidateQueries,
		} as unknown as Parameters<typeof invalidateUserGroupQueries>[0];

		await invalidateUserGroupQueries(queryClient);

		expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['effective-access-for-user'] });
		expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['database-objects'] });
		expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['story-share-settings'] });
	});

	it('shows the active editor tab', () => {
		renderEditor();

		expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
			'Features',
			'LLM Access',
			'Data access',
			'MCP',
			'Skills',
			'Folders',
			'Budget',
			'Advanced settings',
		]);
		expect(screen.getByRole('tab', { name: 'Features' }).getAttribute('aria-selected')).toBe('true');
		expect(screen.getByRole('heading', { name: 'Allowed features' })).toBeTruthy();
		expect(screen.queryByText('Context permissions')).toBeNull();
		expect(screen.queryByRole('navigation', { name: 'User group sections' })).toBeNull();
	});

	it('autosaves credential assignments for an existing group', async () => {
		renderEditor('llm-access');

		fireEvent.click(screen.getByRole('checkbox', { name: /OpenAI backup/ }));

		await waitFor(() =>
			expect(mocks.mutateAsync).toHaveBeenCalledWith({
				groupId: 'analysts',
				llmConfigIds: ['credential-b'],
				llmModelIdsByConfig: {},
			}),
		);
		await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Saved'));
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
	});

	it('queues another access change while an autosave is in flight', async () => {
		let finishFirstSave: (() => void) | undefined;
		mocks.mutateAsync
			.mockImplementationOnce(
				() =>
					new Promise<void>((resolve) => {
						finishFirstSave = resolve;
					}),
			)
			.mockResolvedValueOnce({});
		renderEditor('llm-access');

		const credential = screen.getByRole('checkbox', { name: /OpenAI backup/ });
		fireEvent.click(credential);
		await waitFor(() => expect(mocks.mutateAsync).toHaveBeenCalledTimes(1));

		fireEvent.click(credential);
		expect(credential.getAttribute('aria-checked')).toBe('false');
		expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);

		finishFirstSave?.();
		await waitFor(() =>
			expect(mocks.mutateAsync).toHaveBeenLastCalledWith({
				groupId: 'analysts',
				llmConfigIds: [],
				llmModelIdsByConfig: {},
			}),
		);
	});

	it('leaves LLM access out of full updates for existing groups', async () => {
		mocks.mutateAsync.mockResolvedValue({});
		renderEditor();

		renameGroup('Updated analysts');
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() => expect(mocks.mutateAsync).toHaveBeenCalled());
		const update = mocks.mutateAsync.mock.calls[0]?.[0];
		expect(update).not.toHaveProperty('llmConfigIds');
		expect(update).not.toHaveProperty('llmModelIdsByConfig');
	});

	it('keeps credential assignments in the draft for a new group', () => {
		renderEditor('llm-access', vi.fn(), 'new');

		fireEvent.click(screen.getByRole('checkbox', { name: /OpenAI backup/ }));

		expect(mocks.mutateAsync).not.toHaveBeenCalled();
		expect(screen.getByRole('button', { name: 'Save' })).toBeDefined();
	});

	it('opens legacy Security links in Data access', () => {
		expect(resolveUserGroupEditorTab('security')).toBe('context');
	});

	it('offers the All Users default as the inherited project sharing permission', () => {
		mocks.useQuery.mockReturnValue({
			isLoading: false,
			isError: false,
			data: { ...overview, groups: [{ ...allUsers, projectSharing: 'blocked' }, analysts] },
		});
		renderEditor();

		expect(screen.getByRole('combobox', { name: 'Allow sharing to entire project' }).textContent).toContain(
			'Use All Users default (not allowed)',
		);
	});

	it('confirms before unsharing project-wide content when project sharing is turned off', async () => {
		mocks.fetchQuery.mockResolvedValue({ chatCount: 1, storyCount: 2, automationCount: 0 });
		mocks.mutateAsync.mockResolvedValue({});
		renderEditor();

		selectProjectSharing('Not allowed');
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(await screen.findByText(/unshares 1 chat and 2 stories/)).toBeTruthy();
		expect(mocks.fetchQuery).toHaveBeenCalledWith(
			expect.objectContaining({
				queryKey: ['preview-project-sharing-revocation', { groupId: 'analysts', projectSharing: 'blocked' }],
			}),
		);
		expect(mocks.mutateAsync).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole('button', { name: 'Unshare and save' }));

		await waitFor(() =>
			expect(mocks.mutateAsync).toHaveBeenCalledWith(
				expect.objectContaining({ groupId: 'analysts', projectSharing: 'blocked' }),
			),
		);
		await waitFor(() => expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: [['sharedChat']] }));
		expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: [['storyShare']] });
	});

	it('saves the project sharing permission directly when nothing would be unshared', async () => {
		mocks.fetchQuery.mockResolvedValue({ chatCount: 0, storyCount: 0, automationCount: 0 });
		mocks.mutateAsync.mockResolvedValue({});
		renderEditor();

		selectProjectSharing('Allowed');
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.mutateAsync).toHaveBeenCalledWith(
				expect.objectContaining({ groupId: 'analysts', projectSharing: 'allowed' }),
			),
		);
		expect(screen.queryByText(/Unshare content shared with everyone/)).toBeNull();
	});

	it('lets a group share exclusively with other groups', async () => {
		const finance = { ...analysts, id: 'finance', name: 'Finance' };
		mocks.useQuery.mockReturnValue({
			isLoading: false,
			isError: false,
			data: { ...overview, groups: [allUsers, analysts, finance] },
		});
		mocks.mutateAsync.mockResolvedValue({});
		renderEditor();

		fireEvent.pointerDown(screen.getByRole('button', { name: /Groups members can share with/ }), {
			button: 0,
			ctrlKey: false,
		});
		expect(screen.queryByRole('menuitemcheckbox', { name: 'All Users' })).toBeNull();
		fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Analysts (this group)' }));
		fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Finance' }));
		fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.mutateAsync).toHaveBeenCalledWith(
				expect.objectContaining({
					groupId: 'analysts',
					shareTargets: { includeOwnGroup: false, groupIds: ['finance'] },
				}),
			),
		);
		expect(mocks.fetchQuery).not.toHaveBeenCalled();
	});

	it('does not offer share targets for All Users', () => {
		renderEditor('features', vi.fn(), allUsers);

		expect(screen.queryByRole('button', { name: /Groups members can share with/ })).toBeNull();
	});

	it('turns project sharing back on for All Users with a switch', async () => {
		mocks.fetchQuery.mockResolvedValue({ chatCount: 0, storyCount: 0, automationCount: 0 });
		mocks.mutateAsync.mockResolvedValue({});
		renderEditor('features', vi.fn(), { ...allUsers, projectSharing: 'blocked' });

		fireEvent.click(screen.getByRole('switch', { name: 'Allow sharing to entire project' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.mutateAsync).toHaveBeenCalledWith(
				expect.objectContaining({ groupId: 'all-users', projectSharing: 'allowed' }),
			),
		);
	});

	it('reports editor tab changes to the route', () => {
		const onTabChange = vi.fn();
		renderEditor('features', onTabChange);

		fireEvent.click(screen.getByRole('tab', { name: 'Data access' }));
		expect(onTabChange).toHaveBeenCalledWith('context');
	});

	it('shows Conditional Rules in the unified Data access tab', () => {
		renderEditor('context');
		expect(screen.getByText('Context permissions')).toBeTruthy();
		const heading = screen.getByRole('heading', { name: 'Conditional Rules' });
		expect(heading).toBeTruthy();
		expect(heading.closest('section')?.classList.contains('border-t')).toBe(true);
		expect(screen.getByRole('tab', { name: 'Data access' }).getAttribute('aria-selected')).toBe('true');
		expect(screen.queryByRole('tab', { name: 'Security' })).toBeNull();
		expect(screen.queryByRole('heading', { name: /SSO group mapping/ })).toBeNull();
	});

	it('loads record access metadata in Data access when licensed', () => {
		enableRowLevelSecurity();
		renderEditor('context', vi.fn(), { ...analysts, databaseAccess: orderDatabaseAccess });

		expect(screen.getByText('orders record access available')).toBeTruthy();
	});

	it('preserves policies while row-security metadata loads, then saves when ready', () => {
		const rowPolicies = guidedTenantPolicies;
		const rowSecurityQuery: {
			isLoading: boolean;
			isError: boolean;
			data?: ProjectRowSecurity;
			refetch: Mock<() => unknown>;
		} = {
			isLoading: true,
			isError: false,
			data: undefined,
			refetch: vi.fn(),
		};
		enableRowLevelSecurity(rowSecurityQuery);
		const { rerender } = renderEditor('context', vi.fn(), {
			...analysts,
			databaseAccess: orderDatabaseAccess,
			rowPolicies,
		});
		renameGroup('Updated analysts');

		expect(screen.getByText('Loading record access rules...')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(mocks.mutateAsync).not.toHaveBeenCalled();

		rowSecurityQuery.isLoading = false;
		rowSecurityQuery.data = { version: 1, tables: [rowSecurityTable] };
		rerender(
			<UserGroupEditor
				group={{ ...analysts, databaseAccess: orderDatabaseAccess, rowPolicies }}
				activeTab='context'
				onTabChange={vi.fn()}
				onCancelNew={vi.fn()}
				onCreated={vi.fn()}
				onDeleted={vi.fn()}
			/>,
		);
		expect(screen.getByText('orders record access available')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(mocks.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ rowPolicies }));
	});

	it('shows a retry state and blocks policy saves when row-security metadata fails', () => {
		const retry = vi.fn();
		enableRowLevelSecurity({
			isLoading: false,
			isError: true,
			data: undefined,
			refetch: retry,
		});
		renderEditor('context', vi.fn(), {
			...analysts,
			databaseAccess: orderDatabaseAccess,
			rowPolicies: guidedTenantPolicies,
		});
		renameGroup('Updated analysts');

		expect(screen.getByText('Failed to load record access rules')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Retry record access rules' }));
		expect(retry).toHaveBeenCalledOnce();
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(mocks.mutateAsync).not.toHaveBeenCalled();
	});

	it('allows unrelated saves while row-security metadata loads when policies need no metadata', () => {
		const rowPolicies = fullAccessPolicies;
		enableRowLevelSecurity({
			isLoading: true,
			isError: false,
			data: undefined,
			refetch: vi.fn(),
		});
		renderEditor('features', vi.fn(), {
			...analysts,
			databaseAccess: orderDatabaseAccess,
			rowPolicies,
		});
		renameGroup('Updated analysts');

		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(mocks.mutateAsync).toHaveBeenCalledWith(
			expect.objectContaining({ name: 'Updated analysts', rowPolicies }),
		);
	});

	it('blocks incomplete record rules and switches to Data access', () => {
		enableRowLevelSecurity();
		const group = {
			...analysts,
			databaseAccess: orderDatabaseAccess,
			rowPolicies: {
				version: 1 as const,
				policies: [
					{
						...rowSecurityIdentity,
						access: 'predicate' as const,
						mode: 'guided' as const,
						combinator: 'and' as const,
						conditions: [{ column: 'tenant_id', operator: 'equals' as const, value: '' }],
					},
				],
			},
		};
		render(<StatefulEditorHarness group={group} initialTab='features' />);
		renameGroup('Updated analysts');
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(mocks.mutateAsync).not.toHaveBeenCalled();
		expect(screen.getByRole('tab', { name: 'Data access' }).getAttribute('aria-selected')).toBe('true');
	});

	it('saves valid row policies', () => {
		enableRowLevelSecurity();
		const rowPolicies = guidedTenantPolicies;
		renderEditor('context', vi.fn(), { ...analysts, databaseAccess: orderDatabaseAccess, rowPolicies });
		renameGroup('Updated analysts');

		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(mocks.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ rowPolicies }));
		expect(screen.queryByText('Enter a value.')).toBeNull();
	});

	it('filters inaccessible legacy policies before validation and reset', () => {
		enableRowLevelSecurity();
		const onTabChange = vi.fn();
		renderEditor('features', onTabChange, {
			...analysts,
			rowPolicies: sqlTenantPolicies,
		});
		const nameInput = screen.getByRole('textbox', { name: 'Group name' }) as HTMLInputElement;

		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
		fireEvent.change(nameInput, { target: { value: 'Changed analysts' } });
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(nameInput.value).toBe('Analysts');
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();

		fireEvent.change(nameInput, { target: { value: 'Updated analysts' } });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(onTabChange).not.toHaveBeenCalled();
		expect(mocks.mutateAsync).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'Updated analysts',
				rowPolicies: { version: 1, policies: [] },
			}),
		);
	});

	it('prunes draft row policies when Context permissions are removed', () => {
		enableRowLevelSecurity();
		const rowPolicies = fullAccessPolicies;
		renderEditor('context', vi.fn(), {
			...analysts,
			databaseAccess: orderDatabaseAccess,
			rowPolicies,
		});

		fireEvent.click(screen.getByRole('button', { name: 'Remove Context permissions' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(mocks.mutateAsync).toHaveBeenCalledWith(
			expect.objectContaining({
				databaseAccess: { mode: 'restricted', strict: true, grants: [], patterns: [] },
				rowPolicies: { version: 1, policies: [] },
			}),
		);
	});

	it('shows SSO for configured OIDC without stored mappings and saves edits', () => {
		mockSsoProviders(oktaConfig, false);
		const { rerender } = renderEditor('context');
		expect(screen.getByRole('tab', { name: 'SSO' })).toBeTruthy();
		expect(screen.queryByRole('heading', { name: 'SSO group mapping: Okta' })).toBeNull();
		expect(screen.getByText('Context permissions')).toBeTruthy();
		rerender(createEditor('sso', vi.fn(), analysts));

		fireEvent.change(screen.getByRole('textbox', { name: 'Okta group name' }), {
			target: { value: ' Finance-Team ' },
		});
		fireEvent.click(screen.getByRole('button', { name: 'Add group' }));
		expect(screen.getByText('finance-team')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(mocks.mutateAsync).toHaveBeenCalledWith(
			expect.objectContaining({
				ssoMappings: {
					version: 1,
					defaultProjectRole: null,
					providers: { oidc: ['finance-team'], microsoft: [] },
				},
			}),
		);
	});

	it('shows SSO for configured Microsoft Entra without stored mappings and saves edits', () => {
		mockSsoProviders(null, true);
		renderEditor('sso');
		expect(screen.getByRole('tab', { name: 'SSO' })).toBeTruthy();
		expect(screen.queryByRole('heading', { name: 'SSO group mapping: Okta' })).toBeNull();

		const input = screen.getByRole('textbox', { name: 'Microsoft Entra group object ID' });
		fireEvent.change(input, { target: { value: 'not-a-guid' } });
		expect(screen.getByText('Enter a valid Microsoft Entra group object ID.')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Add group' }).hasAttribute('disabled')).toBe(true);

		fireEvent.change(input, { target: { value: 'A0B1C2D3-E4F5-6789-ABCD-EF0123456789' } });
		fireEvent.click(screen.getByRole('button', { name: 'Add group' }));
		expect(screen.getByText('a0b1c2d3-e4f5-6789-abcd-ef0123456789')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(mocks.mutateAsync).toHaveBeenCalledWith(
			expect.objectContaining({
				ssoMappings: {
					version: 1,
					defaultProjectRole: null,
					providers: {
						oidc: [],
						microsoft: ['a0b1c2d3-e4f5-6789-abcd-ef0123456789'],
					},
				},
			}),
		);
	});

	it('hydrates a persisted Microsoft Entra mapping into the editor', () => {
		mockSsoProviders(null, true);
		const identifier = 'a0b1c2d3-e4f5-6789-abcd-ef0123456789';

		renderEditor('sso', vi.fn(), {
			...analysts,
			ssoMappings: {
				version: 1,
				providers: { oidc: [], microsoft: [identifier] },
			},
		});

		expect(screen.getByRole('button', { name: `Remove Microsoft Entra group ${identifier}` })).toBeTruthy();
	});

	it('renders effective Entra env mappings in the Microsoft section', () => {
		const identifier = 'a0b1c2d3-e4f5-6789-abcd-ef0123456789';
		mocks.useQuery.mockImplementation((options?: { queryKey?: string[] }) => {
			const key = options?.queryKey?.[0];
			if (key === 'oidc-config') {
				return { isLoading: false, isError: false, data: null };
			}
			if (key === 'microsoft-config') {
				return { isLoading: false, isError: false, data: true };
			}
			if (key === 'effective-microsoft-env-mappings') {
				return {
					isLoading: false,
					isError: false,
					isSuccess: true,
					data: [{ identifier, targetGroupId: analysts.id, targetGroupName: analysts.name }],
					refetch: vi.fn(),
				};
			}
			return { isLoading: false, isError: false, data: overview };
		});

		renderEditor('sso');

		expect(screen.getByText(identifier)).toBeTruthy();
		expect(screen.getByLabelText('.env controlled mapping')).toBeTruthy();
		expect(screen.queryByRole('button', { name: `Remove Microsoft Entra group ${identifier}` })).toBeNull();
	});

	it('shows distinct OIDC and Microsoft mapping sections together', () => {
		mockSsoProviders(oktaConfig, true);
		renderEditor('sso');

		const oidcMapping = screen.getByRole('heading', { name: 'SSO group mapping: Okta' });
		const microsoftMapping = screen.getByRole('heading', { name: 'SSO group mapping: Microsoft Entra' });
		const defaultProjectRole = screen.getByText('Default project role');
		expect(oidcMapping.compareDocumentPosition(defaultProjectRole) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(
			microsoftMapping.compareDocumentPosition(defaultProjectRole) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(screen.getByRole('textbox', { name: 'Okta group name' })).toBeTruthy();
		expect(screen.getByRole('textbox', { name: 'Microsoft Entra group object ID' })).toBeTruthy();
	});

	it('does not expose stale OIDC mappings when provider configuration fails to resolve', () => {
		mocks.useQuery.mockImplementation((options?: { queryKey?: string[] }) => {
			if (options?.queryKey?.[0] === 'oidc-config') {
				return { isLoading: false, isError: true, data: undefined };
			}
			if (options?.queryKey?.[0] === 'microsoft-config') {
				return { isLoading: false, isError: false, data: false };
			}
			return { isLoading: false, isError: false, data: overview };
		});
		const onTabChange = vi.fn();
		renderEditor('sso', onTabChange, groupWithStaleOidcMapping);

		expect(screen.queryByRole('tab', { name: 'SSO' })).toBeNull();
		expect(screen.queryByRole('heading', { name: 'SSO group mapping: OIDC' })).toBeNull();
		expect(screen.queryByText('finance-team')).toBeNull();
		expect(screen.queryByRole('textbox', { name: 'OIDC group name' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Remove OIDC group finance-team' })).toBeNull();
		expect(onTabChange).toHaveBeenCalledWith('features');
	});

	it('does not expose stale SSO mappings when the license query fails', () => {
		mocks.useLicenseFeatures.mockReturnValue({
			isLoading: false,
			isError: true,
			data: undefined,
		});
		mocks.useQuery.mockImplementation(() => ({
			isLoading: false,
			isError: false,
			data: undefined,
		}));

		const onTabChange = vi.fn();
		renderEditor('sso', onTabChange, groupWithStaleOidcMapping);

		expect(screen.queryByRole('tab', { name: 'SSO' })).toBeNull();
		expect(screen.queryByText('finance-team')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Remove OIDC group finance-team' })).toBeNull();
		expect(onTabChange).toHaveBeenCalledWith('features');
	});

	it('hides stale stored OIDC mappings when no SSO provider is configured', () => {
		const onTabChange = vi.fn();
		renderEditor('sso', onTabChange, {
			...analysts,
			ssoMappings: {
				version: 1,
				providers: { oidc: ['former-provider-group'], microsoft: [] },
			},
		});

		expect(screen.queryByRole('tab', { name: 'SSO' })).toBeNull();
		expect(screen.queryByRole('heading', { name: 'SSO group mapping: OIDC' })).toBeNull();
		expect(screen.queryByText('former-provider-group')).toBeNull();
		expect(screen.queryByRole('textbox', { name: 'OIDC group name' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Remove OIDC group former-provider-group' })).toBeNull();
		expect(onTabChange).toHaveBeenCalledWith('features');
	});

	it('resets an unsaved mapping draft when switching groups', () => {
		mockSsoProviders(oktaConfig, false);
		const { rerender } = renderEditor('sso');
		fireEvent.change(screen.getByRole('textbox', { name: 'Okta group name' }), {
			target: { value: 'analysts-draft' },
		});

		rerender(createEditor('sso', vi.fn(), { ...analysts, id: 'finance', name: 'Finance' }));

		expect((screen.getByRole('textbox', { name: 'Okta group name' }) as HTMLInputElement).value).toBe('');
	});

	it('explains why All Users cannot be mapped', () => {
		mockSsoProviders(oktaConfig, false);
		renderEditor('sso', vi.fn(), allUsers);
		expect(screen.getByText(/All Users already includes everyone/)).toBeTruthy();
		expect(screen.queryByRole('textbox', { name: 'Okta group name' })).toBeNull();
	});

	it('falls back from SSO after provider queries finish without a configured provider', () => {
		let configsLoading = true;
		mocks.useQuery.mockImplementation((options?: { queryKey?: string[] }) => {
			const queryKey = options?.queryKey?.[0];
			const isConfigQuery = queryKey === 'oidc-config' || queryKey === 'microsoft-config';
			return {
				isLoading: isConfigQuery && configsLoading,
				isError: false,
				data:
					queryKey === 'oidc-config'
						? null
						: queryKey === 'microsoft-config'
							? false
							: queryKey === 'row-security'
								? { version: 1, tables: [] }
								: overview,
			};
		});
		const onTabChange = vi.fn();
		const { rerender } = renderEditor('sso', onTabChange, groupWithStaleOidcMapping);

		expect(screen.queryByRole('tab', { name: 'SSO' })).toBeNull();
		expect(screen.getByText('Loading SSO configuration...')).toBeTruthy();
		expect(screen.queryByText('finance-team')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Remove OIDC group finance-team' })).toBeNull();
		expect(onTabChange).not.toHaveBeenCalled();
		configsLoading = false;
		rerender(createEditor('sso', onTabChange, groupWithStaleOidcMapping));

		expect(screen.queryByText('Loading SSO configuration...')).toBeNull();
		expect(screen.queryByText('finance-team')).toBeNull();
		expect(onTabChange).toHaveBeenCalledWith('features');
	});

	it('hides actions for a clean existing group and keeps delete visible', () => {
		renderEditor();

		expect(screen.getByRole('button', { name: 'Delete group' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
	});

	it('resets existing edits on cancel', () => {
		renderEditor();
		const nameInput = screen.getByRole('textbox', { name: 'Group name' }) as HTMLInputElement;
		expect(nameInput.value).toBe('Analysts');
		fireEvent.change(nameInput, { target: { value: 'Changed name' } });
		expect(nameInput.value).toBe('Changed name');
		expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(nameInput.value).toBe('Analysts');
		expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
	});

	it('preserves dirty drafts across same-group refetches and resets when switching groups', () => {
		const initialGroup = {
			...analysts,
			createdAt: new Date('2026-09-01T00:00:00Z'),
			updatedAt: new Date('2026-09-01T00:00:00Z'),
		};
		const { rerender } = renderEditor('features', vi.fn(), initialGroup);
		const nameInput = screen.getByRole('textbox', { name: 'Group name' }) as HTMLInputElement;

		fireEvent.change(nameInput, { target: { value: 'Draft analysts' } });
		const refreshedGroup = {
			...initialGroup,
			createdAt: new Date(initialGroup.createdAt),
			updatedAt: new Date(initialGroup.updatedAt),
		};
		rerender(createEditor('features', vi.fn(), refreshedGroup));

		expect(nameInput.value).toBe('Draft analysts');
		expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();

		rerender(createEditor('features', vi.fn(), { ...analysts, id: 'finance', name: 'Finance' }));

		expect(nameInput.value).toBe('Finance');
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
	});

	it('synchronizes same-group server updates while the form is clean', () => {
		const { rerender } = renderEditor();

		rerender(createEditor('features', vi.fn(), { ...analysts, name: 'Data Analysts' }));

		expect((screen.getByRole('textbox', { name: 'Group name' }) as HTMLInputElement).value).toBe('Data Analysts');
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
	});

	it('restores dynamic patterns on cancel', () => {
		renderEditor('context');

		fireEvent.click(screen.getByRole('button', { name: 'Add test pattern' }));
		expect(screen.getByText('sales.*')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(screen.queryByText('sales.*')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
	});

	it('tracks, restores, and saves strict mode', async () => {
		renderEditor('context');

		fireEvent.click(screen.getByRole('button', { name: 'Strict mode' }));
		expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Strict mode' }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(mocks.mutateAsync).toHaveBeenCalledWith(
			expect.objectContaining({
				databaseAccess: { mode: 'restricted', strict: true, grants: [], patterns: [] },
			}),
		);
	});

	it.each([
		{ switchName: 'Show all settings to users', field: 'showAllSettings' },
		{ switchName: 'Allow the file tree view', field: 'advancedContextExplorer' },
	])('tracks, restores, and saves $field', ({ switchName, field }) => {
		renderEditor('advanced');
		const toggle = () => screen.getByRole('switch', { name: switchName });

		fireEvent.click(toggle());
		expect(toggle().getAttribute('aria-checked')).toBe('true');

		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(toggle().getAttribute('aria-checked')).toBe('false');

		fireEvent.click(toggle());
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(mocks.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ [field]: true }));
	});

	it.each([
		{ tab: 'features' as const, control: /Stories/ },
		{ tab: 'features' as const, control: 'Density slider' },
		{ tab: 'context' as const, control: 'Context permissions' },
	])('shows actions after changing $control', ({ tab, control }) => {
		renderEditor(tab);

		fireEvent.click(screen.getByRole('button', { name: control }));

		expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
	});

	it('keeps Custom stories unavailable until Stories is granted', () => {
		mocks.useCustomStoriesEnabled.mockReturnValue(true);
		renderEditor('features', vi.fn(), { ...analysts, featureGrants: [] });
		const customStories = screen.getByRole('button', { name: /^Custom stories\./ }) as HTMLButtonElement;

		expect(customStories.disabled).toBe(true);
		expect(customStories.title).toBe('Requires Stories.');

		fireEvent.click(screen.getByRole('button', { name: /^Stories\./ }));

		expect((screen.getByRole('button', { name: /^Custom stories\./ }) as HTMLButtonElement).disabled).toBe(false);
	});

	it('removes Custom stories when Stories is unchecked', () => {
		mocks.useCustomStoriesEnabled.mockReturnValue(true);
		renderEditor('features', vi.fn(), { ...analysts, featureGrants: ['storyCreation', 'customStoryCreation'] });

		fireEvent.click(screen.getByRole('button', { name: /^Stories\./ }));

		const customStories = screen.getByRole('button', { name: /^Custom stories\./ });
		expect(customStories.getAttribute('aria-pressed')).toBe('false');
	});

	it('preserves an unrelated saved grant when another feature changes', async () => {
		mocks.useCustomStoriesEnabled.mockReturnValue(true);
		mocks.mutateAsync.mockResolvedValue({});
		renderEditor('features', vi.fn(), { ...analysts, featureGrants: ['customStoryCreation'] });

		fireEvent.click(screen.getByRole('button', { name: /^Automations\./ }));
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(mocks.mutateAsync).toHaveBeenCalledWith(
				expect.objectContaining({ featureGrants: ['customStoryCreation', 'automationCreation'] }),
			),
		);
	});

	it.each([
		['new', 'new' as const],
		['existing', analysts],
	])('shows All Users feature grants while configuring a %s custom group', (_case, group) => {
		mocks.useQuery.mockReturnValue({
			isLoading: false,
			isError: false,
			data: {
				...overview,
				groups: [{ ...allUsers, featureGrants: ['storyCreation'] }, analysts],
			},
		});

		renderEditor('features', vi.fn(), group);

		const stories = screen.getByRole('button', { name: /^Stories\..*From All Users$/ });
		expect(stories.getAttribute('aria-pressed')).toBe('true');
		expect((stories as HTMLButtonElement).disabled).toBe(true);
	});

	it('does not treat All Users own grants as inherited', () => {
		const grantedAllUsers = { ...allUsers, featureGrants: ['storyCreation' as const] };
		mocks.useQuery.mockReturnValue({
			isLoading: false,
			isError: false,
			data: { ...overview, groups: [grantedAllUsers, analysts] },
		});

		renderEditor('features', vi.fn(), grantedAllUsers);

		const stories = screen.getByRole('button', { name: /^Stories\./ });
		expect(stories.getAttribute('aria-pressed')).toBe('true');
		expect((stories as HTMLButtonElement).disabled).toBe(false);
		expect(screen.queryByText(/From All Users/)).toBeNull();
	});

	it('removes a redundant direct prerequisite while preserving its dependent direct grant', async () => {
		mocks.useCustomStoriesEnabled.mockReturnValue(true);
		mocks.mutateAsync.mockResolvedValue({});
		mocks.useQuery.mockReturnValue({
			isLoading: false,
			isError: false,
			data: {
				...overview,
				groups: [{ ...allUsers, featureGrants: ['storyCreation'] }, analysts],
			},
		});
		renderEditor('features', vi.fn(), {
			...analysts,
			featureGrants: ['storyCreation', 'customStoryCreation'],
		});

		fireEvent.click(screen.getByRole('button', { name: /^Stories\..*Also from All Users$/ }));

		const customStories = screen.getByRole('button', { name: /^Custom stories\./ });
		expect(customStories.getAttribute('aria-pressed')).toBe('true');
		expect((customStories as HTMLButtonElement).disabled).toBe(false);

		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(mocks.mutateAsync).toHaveBeenCalledWith(
				expect.objectContaining({ featureGrants: ['customStoryCreation'] }),
			),
		);
	});

	it('does not present an inherited feature whose combined prerequisites are unsatisfied', () => {
		mocks.useCustomStoriesEnabled.mockReturnValue(true);
		mocks.useQuery.mockReturnValue({
			isLoading: false,
			isError: false,
			data: {
				...overview,
				groups: [{ ...allUsers, featureGrants: ['customStoryCreation'] }, analysts],
			},
		});

		renderEditor('features', vi.fn(), analysts);

		const customStories = screen.getByRole('button', { name: /^Custom stories\./ }) as HTMLButtonElement;
		expect(customStories.getAttribute('aria-pressed')).toBe('false');
		expect(customStories.disabled).toBe(true);
		expect(customStories.title).toBe('Requires Stories.');
		expect(screen.queryByText(/From All Users/)).toBeNull();
	});

	it('blocks feature edits until All Users access resolves and offers retry after failure', () => {
		const refetch = vi.fn();
		mocks.useQuery.mockReturnValue({
			isLoading: true,
			isError: false,
			data: undefined,
			refetch,
		});
		const view = renderEditor('features', vi.fn(), analysts);

		expect(screen.getByText('Loading All Users feature access...')).toBeTruthy();
		expect((screen.getByRole('button', { name: /^Stories\./ }) as HTMLButtonElement).disabled).toBe(true);

		mocks.useQuery.mockReturnValue({
			isLoading: false,
			isError: true,
			data: undefined,
			refetch,
		});
		view.rerender(createEditor('features', vi.fn(), analysts));

		expect(screen.getByText('Failed to load All Users feature access.')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		expect(refetch).toHaveBeenCalledOnce();
	});

	it('hides Custom stories while the instance does not offer them', () => {
		renderEditor('features');

		expect(screen.queryByRole('button', { name: /^Custom stories\./ })).toBeNull();
	});

	it('shows actions immediately for a new group with save disabled', () => {
		renderEditor('features', vi.fn(), 'new');

		expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
		expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
	});

	it('defaults new groups to non-strict Context access', () => {
		renderEditor('context', vi.fn(), 'new');

		expect(screen.getByRole('button', { name: 'Strict mode' }).getAttribute('aria-pressed')).toBe('false');
	});

	it('marks a semantic layer group override as an unsaved Context change', async () => {
		mockQueries({
			'agent-settings': {
				semanticLayer: { mode: 'prioritized' },
				capabilities: { semanticLayer: true },
			},
		});
		renderEditor('context');

		fireEvent.click(screen.getByRole('combobox', { name: 'Semantic layer' }));
		fireEvent.click(await screen.findByRole('option', { name: 'Semantics only' }));

		expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
	});

	it('hides actions after refreshed group data matches the draft', () => {
		const { rerender } = renderEditor();
		renameGroup('Analytics');

		rerender(createEditor('features', vi.fn(), { ...analysts, name: 'Analytics' }));

		expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
	});

	it('compares feature and database grants semantically', () => {
		const schemaGrant = {
			kind: 'schema' as const,
			databaseType: 'postgres',
			database: 'warehouse',
			schema: 'public',
		};
		const tableGrant = {
			kind: 'table' as const,
			databaseType: 'postgres',
			database: 'warehouse',
			schema: 'sales',
			table: 'orders',
		};
		const group: UserGroupEditorGroup = {
			...analysts,
			featureGrants: ['storyCreation', 'automationCreation'],
			databaseAccess: {
				mode: 'restricted',
				strict: true,
				grants: [schemaGrant, tableGrant],
				patterns: ['sales.*'],
			},
			docsAccess: {
				mode: 'restricted',
				grants: [
					{ kind: 'folder', path: 'finance' },
					{ kind: 'file', path: 'legal/terms.md' },
				],
			},
			filesAccess: EMPTY_FILES_CONTEXT_ACCESS,
		};

		expect(
			hasUserGroupEditorChanges(group, {
				name: ' Analysts ',
				featureGrants: ['automationCreation', 'storyCreation', 'storyCreation'],
				toolCallDensityPolicy: { ...group.toolCallDensityPolicy },
				databaseAccess: {
					mode: 'restricted',
					strict: true,
					grants: [tableGrant, schemaGrant, tableGrant],
					patterns: [' SALES.* ', 'sales.*'],
				},
				docsAccess: {
					mode: 'restricted',
					grants: [
						{ kind: 'file', path: 'legal/terms.md' },
						{ kind: 'folder', path: 'finance' },
						{ kind: 'folder', path: 'finance' },
					],
				},
			}),
		).toBe(false);
		expect(
			hasUserGroupEditorChanges(group, {
				name: group.name,
				featureGrants: group.featureGrants,
				toolCallDensityPolicy: group.toolCallDensityPolicy,
				databaseAccess: {
					mode: 'restricted',
					strict: true,
					grants: [schemaGrant, tableGrant],
					patterns: [],
				},
			}),
		).toBe(true);
		expect(
			hasUserGroupEditorChanges(group, {
				name: group.name,
				featureGrants: group.featureGrants,
				toolCallDensityPolicy: group.toolCallDensityPolicy,
				databaseAccess: group.databaseAccess,
				docsAccess: { mode: 'restricted', grants: [{ kind: 'folder', path: 'finance' }] },
			}),
		).toBe(true);
		expect(
			hasUserGroupEditorChanges(group, {
				name: group.name,
				featureGrants: group.featureGrants,
				toolCallDensityPolicy: group.toolCallDensityPolicy,
				databaseAccess: { ...group.databaseAccess, strict: false },
			}),
		).toBe(true);
		expect(
			hasUserGroupEditorChanges(group, {
				name: group.name,
				featureGrants: group.featureGrants,
				toolCallDensityPolicy: { ...group.toolCallDensityPolicy, canChange: false },
				databaseAccess: group.databaseAccess,
			}),
		).toBe(true);
		expect(
			hasUserGroupEditorChanges(group, {
				name: group.name,
				featureGrants: group.featureGrants,
				toolCallDensityPolicy: group.toolCallDensityPolicy,
				databaseAccess: group.databaseAccess,
				preloadedSkills: ['revenue'],
			}),
		).toBe(true);
		expect(
			hasUserGroupEditorChanges(group, {
				name: group.name,
				featureGrants: group.featureGrants,
				toolCallDensityPolicy: group.toolCallDensityPolicy,
				databaseAccess: group.databaseAccess,
				semanticLayerMode: 'exclusive',
			}),
		).toBe(true);
	});
});

describe('UserGroupUserDetail', () => {
	it('shows compact memberships and static feature access', () => {
		const unrelatedGroup = { ...analysts, id: 'finance', name: 'Finance' };
		renderUserDetail({ groups: [allUsers, analysts, unrelatedGroup] });

		expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
			'Features',
			'Data access',
			'MCP',
			'Skills',
			'Data protection',
			'Budget',
		]);
		expect(screen.getByRole('heading', { name: 'Project User' })).toBeTruthy();
		expect(screen.getByText('project@example.com')).toBeTruthy();
		expect(screen.getByText('Active')).toBeTruthy();
		expect(screen.getByText('User')).toBeTruthy();
		expect(screen.getAllByText('All Users').length).toBeGreaterThan(0);
		expect(screen.getAllByText('Analysts').length).toBeGreaterThan(0);
		expect(screen.queryByText('Finance')).toBeNull();
		expect(screen.queryByText('Default')).toBeNull();
		expect(screen.getByText('1 feature · 0 tables · 0 docs · 0 files · Strict')).toBeTruthy();

		const stories = screen.getByRole('article', { name: /Stories.*Allowed/ });
		const automations = screen.getByRole('article', { name: /Automations.*Not allowed/ });
		expect(stories.className).toContain('border-primary');
		expect(stories.className).toContain('ring-1');
		expect(automations.className).not.toContain('border-primary');
		expect(screen.getByTestId('story-creation-preview')).toBeTruthy();
		expect(screen.getByTestId('automation-creation-preview')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /Stories/ })).toBeNull();
		expect(stories.className).not.toMatch(/cursor-pointer|hover:|focus-visible:/);
		expect(stories.querySelector('.lucide-check')).toBeNull();
		expect(screen.queryByText('Allowed')).toBeNull();
		expect(screen.queryByText('Not allowed')).toBeNull();
		expect(screen.getByText('Compact')).toBeTruthy();
		expect(screen.getByText('Member may change it')).toBeTruthy();
		expect(screen.getByText('Yes')).toBeTruthy();
		expect(screen.queryByRole('switch')).toBeNull();
		expect(screen.queryByText('Density slider')).toBeNull();
	});

	it('shows effective semantic access from all applicable groups', () => {
		renderUserDetail({ activeTab: 'context', semanticLayerMode: 'exclusive' });

		expect(screen.getByRole('heading', { name: 'Effective semantic access' })).toBeTruthy();
		expect(screen.getByText('Semantics only')).toBeTruthy();
		expect(screen.getByText('Semantic queries allowed')).toBeTruthy();
		expect(screen.getByText('Warehouse SQL blocked')).toBeTruthy();
	});

	it('shows only the MCP servers and tools granted to the user', () => {
		mockQueries({
			'mcp-servers': [
				createMcpServer('github', ['search', 'create_issue']),
				createMcpServer('linear', ['list_issues']),
				createMcpServer('slack', ['post_message']),
			],
		});
		renderUserDetail({
			activeTab: 'mcp',
			effectiveAccess: {
				...createEffectiveAccess([]),
				mcpAccess: {
					mode: 'restricted',
					grants: [
						{ kind: 'server', server: 'linear' },
						{ kind: 'tool', server: 'github', tool: 'search' },
					],
				},
			},
		});

		expect(screen.getByText('Specific selection')).toBeTruthy();
		expect(screen.getByText('2 of 3 servers')).toBeTruthy();
		expect(screen.queryByText('slack')).toBeNull();
		expect(screen.getByText('Full server')).toBeTruthy();
		expect(screen.getByText('Partial')).toBeTruthy();
		expect(screen.getByText('1/2 tools')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Expand github tools' }));

		expect(screen.getByText('search')).toBeTruthy();
		expect(screen.queryByText('create_issue')).toBeNull();
	});

	it('shows granted skills and marks the preloaded ones', () => {
		mockQueries({
			'skill-catalog': [
				{ name: 'revenue', description: 'Revenue analysis', location: '/agent/skills/revenue/SKILL.md' },
				{ name: 'churn', description: 'Churn analysis', location: '/agent/skills/churn/SKILL.md' },
				{ name: 'secret', description: 'Hidden skill', location: '/agent/skills/secret/SKILL.md' },
			],
		});
		renderUserDetail({
			activeTab: 'skills',
			effectiveAccess: {
				...createEffectiveAccess([]),
				skillsAccess: { mode: 'restricted', skills: ['churn', 'revenue'] },
				preloadedSkills: ['revenue'],
			},
		});

		expect(screen.getByText('Specific selection')).toBeTruthy();
		expect(screen.getByText(/2 of 3 skills · 1 of 50 preloaded/)).toBeTruthy();
		expect(screen.getByText('churn')).toBeTruthy();
		expect(screen.queryByText('secret')).toBeNull();
		const revenueRow = screen.getByText('revenue').closest('li');
		const churnRow = screen.getByText('churn').closest('li');
		expect(revenueRow?.textContent).toContain('Preloaded');
		expect(churnRow?.textContent).not.toContain('Preloaded');
	});

	it('counts current effective access without overlap, including Everything mode', () => {
		const contextObjects = [
			{ databaseType: 'postgres', database: 'app', schema: 'public', table: 'users' },
			{ databaseType: 'postgres', database: 'app', schema: 'public', table: 'users' },
			{ databaseType: 'postgres', database: 'app', schema: 'public', table: 'orders' },
		];
		const docsEntries = [
			{ kind: 'folder' as const, path: 'finance' },
			{ kind: 'file' as const, path: 'finance/kpis.md' },
			{ kind: 'file' as const, path: 'finance/kpis.md' },
			{ kind: 'file' as const, path: 'readme.md' },
		];
		renderUserDetail({
			contextObjects,
			docsEntries,
			effectiveAccess: {
				features: {
					storyCreation: true,
					customStoryCreation: false,
					automationCreation: true,
					personalSkills: false,
					sqlEditor: false,
					storyGuestSharing: false,
				},
				toolCallDensityPolicy: { defaultDensity: 'detailed', canChange: false },
				databaseAccess: { mode: 'all', strict: false },
				docsAccess: { mode: 'all' },
				filesAccess: { mode: 'all' },
				mcpAccess: ALL_MCP_ACCESS,
				skillsAccess: ALL_SKILLS_ACCESS,
				preloadedSkills: [],
				rowPolicies: [],
			},
		});

		expect(screen.getByText('2 features · 2 tables · 2 docs · 0 files · Not strict')).toBeTruthy();
		expect(screen.queryByText(/All tables|All docs|All files/)).toBeNull();
	});

	it('hides the access summary when context is not synced', () => {
		renderUserDetail({
			activeTab: 'context',
			databaseSyncState: 'missing',
			docsSyncState: 'missing',
		});

		expect(screen.getAllByText('Not synced')).toHaveLength(2);
		expect(screen.queryByText('1 feature · 0 tables · 0 docs · 0 files · Strict')).toBeNull();
	});

	it('shows only allowed context and static dynamic patterns', () => {
		const contextObjects = [
			{ databaseType: 'postgres', database: 'app', schema: 'public', table: 'users' },
			{ databaseType: 'postgres', database: 'app', schema: 'public', table: 'orders' },
			{ databaseType: 'postgres', database: 'app', schema: 'public', table: 'secrets' },
		];
		const docsEntries = [
			{ kind: 'folder' as const, path: 'finance' },
			{ kind: 'file' as const, path: 'finance/kpis.md' },
			{ kind: 'file' as const, path: 'private.md' },
		];
		renderUserDetail({
			activeTab: 'context',
			contextObjects,
			docsEntries,
			effectiveAccess: {
				features: {
					storyCreation: true,
					customStoryCreation: false,
					automationCreation: false,
					personalSkills: false,
					sqlEditor: false,
					storyGuestSharing: false,
				},
				toolCallDensityPolicy: { defaultDensity: 'compact', canChange: true },
				databaseAccess: {
					mode: 'restricted',
					strict: true,
					grants: [
						{
							kind: 'table',
							databaseType: 'postgres',
							database: 'app',
							schema: 'public',
							table: 'users',
						},
					],
					patterns: ['public.o*'],
				},
				docsAccess: { mode: 'restricted', grants: [{ kind: 'file', path: 'finance/kpis.md' }] },
				filesAccess: EMPTY_FILES_CONTEXT_ACCESS,
				mcpAccess: ALL_MCP_ACCESS,
				skillsAccess: ALL_SKILLS_ACCESS,
				preloadedSkills: [],
				rowPolicies: [],
			},
		});

		expect(screen.getByText('Specific selection')).toBeTruthy();
		expect(screen.getByText('Strict')).toBeTruthy();
		expect(screen.getByText('2 tables · 1 doc · 0 files')).toBeTruthy();
		expect(screen.queryByRole('checkbox')).toBeNull();
		expect(screen.queryByRole('switch')).toBeNull();
		expect(screen.queryByRole('button', { name: /Everything|Specific selection/ })).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Expand app/public folder' }));
		expect(screen.getByText('users')).toBeTruthy();
		expect(screen.getByText('orders')).toBeTruthy();
		expect(screen.queryByText('secrets')).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Expand docs folder' }));
		fireEvent.click(screen.getByRole('button', { name: 'Expand finance folder' }));
		expect(screen.getByText('kpis.md')).toBeTruthy();
		expect(screen.queryByText('private.md')).toBeNull();
		expect(screen.getByText('public.o*')).toBeTruthy();
		expect(screen.getByText('1 match')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /Remove dynamic pattern/ })).toBeNull();
	});

	it('shows current catalog content in Everything mode and clean catalog states', () => {
		const contextObjects = [{ databaseType: 'postgres', database: 'app', schema: 'public', table: 'users' }];
		const docsEntries = [{ kind: 'file' as const, path: 'readme.md' }];
		const { rerender } = renderUserDetail({
			activeTab: 'context',
			contextObjects,
			docsEntries,
			effectiveAccess: {
				features: {
					storyCreation: false,
					customStoryCreation: false,
					automationCreation: false,
					personalSkills: false,
					sqlEditor: false,
					storyGuestSharing: false,
				},
				toolCallDensityPolicy: { defaultDensity: 'detailed', canChange: false },
				databaseAccess: { mode: 'all', strict: false },
				docsAccess: { mode: 'all' },
				filesAccess: { mode: 'all' },
				mcpAccess: ALL_MCP_ACCESS,
				skillsAccess: ALL_SKILLS_ACCESS,
				preloadedSkills: [],
				rowPolicies: [],
			},
		});

		expect(screen.getByText('Everything')).toBeTruthy();
		expect(screen.getByText('Not strict')).toBeTruthy();
		expect(screen.getByText('1 table · 1 doc · 0 files')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Expand app/public folder' }));
		fireEvent.click(screen.getByRole('button', { name: 'Expand docs folder' }));
		expect(screen.getByText('users')).toBeTruthy();
		expect(screen.getByText('readme.md')).toBeTruthy();

		rerender(
			<UserGroupEffectiveContext
				databaseAccess={{ mode: 'all', strict: true }}
				docsAccess={{ mode: 'all' }}
				filesAccess={{ mode: 'all' }}
				contextObjects={[]}
				docsEntries={[]}
				filesEntries={[]}
				databaseCatalogState='loading'
				docsCatalogState='error'
				filesCatalogState='ready'
			/>,
		);
		expect(screen.getByText('Loading...')).toBeTruthy();
		expect(screen.getByText('Failed to load')).toBeTruthy();
	});

	it('shows OR-combined effective SQL from guided and SQL policies', () => {
		enableRowLevelSecurity();
		renderUserDetail({
			activeTab: 'security',
			projectRowSecurity: rowSecurityRegistry,
			effectiveAccess: createEffectiveAccess([
				guidedTenantPolicies,
				{
					version: 1,
					policies: [
						{
							...rowSecurityIdentity,
							access: 'predicate',
							mode: 'sql',
							predicate: "WHERE region = 'emea'",
						},
					],
				},
			]),
		});

		expect(screen.getByText('sales/main/orders')).toBeTruthy();
		expect(screen.getByText('Only matching records')).toBeTruthy();
		const sql = screen.getByText(/"tenant_id" = 7/).textContent ?? '';
		expect(sql).toContain('WHERE');
		expect(sql).toContain(' OR ');
		expect(sql).toContain("(region = 'emea')");
	});

	it('shows full access when any applicable policy grants it', () => {
		enableRowLevelSecurity();
		renderUserDetail({
			activeTab: 'security',
			projectRowSecurity: rowSecurityRegistry,
			effectiveAccess: createEffectiveAccess([sqlTenantPolicies, fullAccessPolicies]),
		});

		expect(screen.getByText('All records')).toBeTruthy();
		expect(screen.queryByText('No WHERE clause — full row access.')).toBeNull();
		expect(screen.queryByText(/^WHERE/)).toBeNull();
		expect(screen.queryByText(/tenant_id = 7/)).toBeNull();
	});

	it('shows no rows when no applicable policy matches', () => {
		enableRowLevelSecurity();
		renderUserDetail({
			activeTab: 'security',
			projectRowSecurity: rowSecurityRegistry,
			effectiveAccess: createEffectiveAccess([]),
		});

		const noRowsBadge = screen.getByText('No records');
		expect(noRowsBadge.classList.contains('bg-accent')).toBe(true);
		expect(noRowsBadge.classList.contains('text-accent-foreground')).toBe(true);
		expect(noRowsBadge.classList.contains('bg-destructive')).toBe(false);
		expect(screen.queryByText('WHERE FALSE')).toBeNull();
	});

	it('shows an empty state when no protected tables are configured', () => {
		enableRowLevelSecurity();
		renderUserDetail({ activeTab: 'security' });

		expect(screen.getByText('No record access rules configured.')).toBeTruthy();
	});

	it('omits protected tables unavailable through effective Context permissions', () => {
		enableRowLevelSecurity();
		renderUserDetail({
			activeTab: 'security',
			projectRowSecurity: rowSecurityRegistry,
			effectiveAccess: {
				...createEffectiveAccess([fullAccessPolicies]),
				databaseAccess: EMPTY_DATABASE_CONTEXT_ACCESS,
			},
		});

		expect(screen.getByText('No tables with record rules are available to this user.')).toBeTruthy();
		expect(screen.queryByText('sales/main/orders')).toBeNull();
		expect(screen.queryByText('All records')).toBeNull();
	});

	it('distinguishes configured sensitive fields from fields unavailable through Context permissions', () => {
		enableRowLevelSecurity();
		renderUserDetail({
			activeTab: 'security',
			projectColumnSecurity: {
				version: 1,
				tables: [
					{
						databaseType: 'duckdb',
						database: 'sales',
						schema: 'main',
						table: 'orders',
						restrictedColumns: ['cost'],
					},
				],
			},
			effectiveAccess: {
				...createEffectiveAccess([]),
				databaseAccess: EMPTY_DATABASE_CONTEXT_ACCESS,
				columnPolicies: [],
			},
		});

		expect(screen.getByText('No tables with sensitive fields are available to this user.')).toBeTruthy();
		expect(screen.queryByText('No sensitive fields configured.')).toBeNull();
	});

	it('does not show filters as active when row-level security is unlicensed', () => {
		renderUserDetail({
			activeTab: 'security',
			projectRowSecurity: rowSecurityRegistry,
			effectiveAccess: createEffectiveAccess([sqlTenantPolicies]),
		});

		expect(screen.getAllByText('Enterprise feature inactive').length).toBeGreaterThan(0);
		expect(screen.getByText('Record access rules are not currently enforced.')).toBeTruthy();
		expect(screen.queryByText('Only matching records')).toBeNull();
		expect(screen.queryByText(/tenant_id = 7/)).toBeNull();
	});

	it('shows row-security loading and error states with retry', () => {
		enableRowLevelSecurity();
		const retry = vi.fn();
		const { rerender } = renderUserDetail({
			activeTab: 'security',
			securityState: 'loading',
			onRetrySecurity: retry,
		});
		expect(screen.getByText('Loading record access rules...')).toBeTruthy();

		rerender(
			createUserDetail('security', {
				securityState: 'error',
				onRetrySecurity: retry,
			}),
		);
		expect(screen.getByText('Failed to load record access rules')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		expect(retry).toHaveBeenCalledOnce();
	});

	it('keeps non-context tabs available while catalogs load or fail', () => {
		renderUserDetail({
			databaseCatalogState: 'loading',
			docsCatalogState: 'error',
		});

		expect(screen.getByRole('heading', { name: 'Allowed features' })).toBeTruthy();
		expect(screen.queryByText(/Loading tables/)).toBeNull();
		expect(screen.queryByText(/Docs unavailable/)).toBeNull();
	});

	it('shows catalog states and retries only in the context tab', () => {
		const retryDatabase = vi.fn();
		const retryDocs = vi.fn();
		renderUserDetail({
			activeTab: 'context',
			databaseCatalogState: 'error',
			docsCatalogState: 'error',
			onRetryDatabaseCatalog: retryDatabase,
			onRetryDocsCatalog: retryDocs,
		});

		fireEvent.click(screen.getByRole('button', { name: 'Retry database tables' }));
		fireEvent.click(screen.getByRole('button', { name: 'Retry docs' }));

		expect(retryDatabase).toHaveBeenCalledOnce();
		expect(retryDocs).toHaveBeenCalledOnce();
		expect(screen.queryByText('1 feature · 0 tables · 0 docs · 0 files · Strict')).toBeNull();
	});
});

function mockOverview(overrides: Record<string, unknown>) {
	mocks.useQuery.mockReturnValue({ isLoading: false, isError: false, data: { ...overview, ...overrides } });
}

function mockFreeLicense() {
	mocks.useLicenseFeatures.mockReturnValue({ isLoading: false, isError: false, data: { 'user-groups': false } });
}

function mockSsoProviders(
	oidcConfig: typeof oktaConfig | null,
	microsoftConfigured: boolean,
	fallback: unknown = overview,
) {
	mocks.useQuery.mockImplementation((options?: { queryKey?: string[] }) => ({
		isLoading: false,
		isError: false,
		data:
			options?.queryKey?.[0] === 'oidc-config'
				? oidcConfig
				: options?.queryKey?.[0] === 'microsoft-config'
					? microsoftConfigured
					: fallback,
	}));
}

function groupEditorRoute(groupId: string) {
	return { to: '/settings/project/user-groups/$groupId', params: { groupId }, search: { tab: 'features' } };
}

function enableRowLevelSecurity(
	rowSecurityQuery: {
		isLoading: boolean;
		isError: boolean;
		data?: ProjectRowSecurity;
		refetch?: () => unknown;
	} = {
		isLoading: false,
		isError: false,
		data: rowSecurityRegistry,
	},
) {
	mocks.useLicenseFeatures.mockReturnValue({
		isLoading: false,
		isError: false,
		data: { 'user-groups': true, 'row-level-security': true },
	});
	mocks.useQuery.mockImplementation((options?: { queryKey?: string[] }) => ({
		isLoading: false,
		isError: false,
		data:
			options?.queryKey?.[0] === 'row-security'
				? rowSecurityQuery.data
				: options?.queryKey?.[0] === 'oidc-config'
					? null
					: options?.queryKey?.[0] === 'microsoft-config'
						? false
						: overview,
		...(options?.queryKey?.[0] === 'row-security' ? rowSecurityQuery : {}),
	}));
}

function StatefulEditorHarness({ group, initialTab }: { group: UserGroupEditorGroup; initialTab: UserGroupEditorTab }) {
	const [activeTab, setActiveTab] = useState(initialTab);
	return (
		<UserGroupEditor
			group={group}
			activeTab={activeTab}
			onTabChange={setActiveTab}
			onCancelNew={vi.fn()}
			onCreated={vi.fn()}
			onDeleted={vi.fn()}
		/>
	);
}

function selectProjectSharing(optionName: string) {
	fireEvent.keyDown(screen.getByRole('combobox', { name: 'Allow sharing to entire project' }), { key: 'Enter' });
	fireEvent.click(screen.getByRole('option', { name: optionName }));
}

function renderEditor(
	activeTab: UserGroupEditorTab = 'features',
	onTabChange = vi.fn(),
	group: UserGroupEditorGroup | 'new' = analysts,
) {
	return render(createEditor(activeTab, onTabChange, group));
}

function createEditor(
	activeTab: UserGroupEditorTab = 'features',
	onTabChange = vi.fn(),
	group: UserGroupEditorGroup | 'new' = analysts,
) {
	return (
		<UserGroupEditor
			group={group}
			activeTab={activeTab}
			onTabChange={onTabChange}
			onCancelNew={vi.fn()}
			onCreated={vi.fn()}
			onDeleted={vi.fn()}
		/>
	);
}

function renameGroup(name: string) {
	fireEvent.change(screen.getByRole('textbox', { name: 'Group name' }), { target: { value: name } });
}

function renderUserDetail({
	activeTab = 'features',
	...props
}: Partial<ComponentProps<typeof UserGroupUserDetail>> = {}) {
	return render(
		createUserDetail(activeTab, {
			effectiveAccess: {
				...createEffectiveAccess([]),
				databaseAccess: { mode: 'restricted', strict: true, grants: [], patterns: [] },
			},
			...props,
		}),
	);
}

function createUserDetail(
	activeTab: UserGroupUserDetailTab,
	props: Partial<ComponentProps<typeof UserGroupUserDetail>> = {},
) {
	const effectiveAccess = props.effectiveAccess ?? createEffectiveAccess([]);
	return (
		<UserGroupUserDetail
			user={{ ...overview.users[0], role: 'user', status: 'active' }}
			groups={props.groups ?? [allUsers, analysts]}
			memberships={overview.memberships}
			effectiveAccess={effectiveAccess}
			contextObjects={props.contextObjects ?? []}
			docsEntries={props.docsEntries ?? []}
			filesEntries={props.filesEntries ?? []}
			databaseSyncState={props.databaseSyncState ?? 'ready'}
			docsSyncState={props.docsSyncState ?? 'ready'}
			filesSyncState={props.filesSyncState ?? 'ready'}
			databaseCatalogState={props.databaseCatalogState ?? 'ready'}
			docsCatalogState={props.docsCatalogState ?? 'ready'}
			filesCatalogState={props.filesCatalogState ?? 'ready'}
			onRetryDatabaseCatalog={props.onRetryDatabaseCatalog}
			onRetryDocsCatalog={props.onRetryDocsCatalog}
			onRetryFilesCatalog={props.onRetryFilesCatalog}
			projectRowSecurity={props.projectRowSecurity ?? EMPTY_PROJECT_ROW_SECURITY}
			projectColumnSecurity={props.projectColumnSecurity ?? EMPTY_PROJECT_COLUMN_SECURITY}
			securityState={props.securityState ?? 'ready'}
			onRetrySecurity={props.onRetrySecurity}
			semanticLayerMode={props.semanticLayerMode}
			activeTab={activeTab}
			onTabChange={vi.fn()}
		/>
	);
}

function mockQueries(dataByQueryKey: Record<string, unknown>) {
	mocks.useQuery.mockImplementation((options?: { queryKey?: string[] }) => ({
		isLoading: false,
		isError: false,
		isSuccess: true,
		data: dataByQueryKey[options?.queryKey?.[0] ?? ''] ?? overview,
	}));
}

function createMcpServer(name: string, toolNames: string[]): McpServerStatus {
	return {
		name,
		transport: 'http',
		enabled: true,
		discovered: true,
		connectionOk: true,
		oauth: false,
		oauthConnected: false,
		toolCount: toolNames.length,
		enabledToolCount: toolNames.length,
		tools: toolNames.map((toolName) => ({ name: toolName, description: '', enabled: true })),
		specPath: `agent/mcps/${name}`,
	};
}

function createEffectiveAccess(
	rowPolicies: ComponentProps<typeof UserGroupUserDetail>['effectiveAccess']['rowPolicies'],
): ComponentProps<typeof UserGroupUserDetail>['effectiveAccess'] {
	return {
		features: {
			storyCreation: true,
			customStoryCreation: false,
			automationCreation: false,
			personalSkills: false,
			sqlEditor: false,
			storyGuestSharing: false,
		},
		toolCallDensityPolicy: { defaultDensity: 'compact', canChange: true },
		databaseAccess: { mode: 'all', strict: true },
		docsAccess: { mode: 'restricted', grants: [] },
		filesAccess: EMPTY_FILES_CONTEXT_ACCESS,
		mcpAccess: ALL_MCP_ACCESS,
		skillsAccess: ALL_SKILLS_ACCESS,
		preloadedSkills: [],
		columnPolicies: [],
		rowPolicies,
	};
}
