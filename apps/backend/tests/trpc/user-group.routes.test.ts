import {
	DEFAULT_GROUP_SHARE_TARGETS,
	EMPTY_FILES_CONTEXT_ACCESS,
	EMPTY_MCP_ACCESS,
	EMPTY_SKILLS_ACCESS,
	EMPTY_USER_GROUP_COLUMN_POLICIES,
	MAX_PRELOADED_SKILLS,
} from '@nao/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestCaller } from '../helpers/trpc-caller';

const mocks = vi.hoisted(() => ({
	assertShareableUserGroupIds: vi.fn(),
	assertUserGroupManageable: vi.fn(),
	createUserGroup: vi.fn(),
	createUserGroupWithinLimit: vi.fn(),
	deleteUserGroup: vi.fn(),
	getUserGroupOverview: vi.fn(),
	getDatabaseContextCatalog: vi.fn(),
	getDocsContextCatalog: vi.fn(),
	getFilesContextCatalog: vi.fn(),
	getProjectLlmConfigs: vi.fn(),
	listEffectiveEntraUserGroupMappings: vi.fn(),
	listEffectiveOidcUserGroupMappings: vi.fn(),
	getProjectColumnSecurity: vi.fn(),
	getProjectRowSecurity: vi.fn(),
	getShareAudience: vi.fn(),
	getUserRoleInProject: vi.fn(),
	hasFeature: vi.fn(),
	invalidateProjectViewerCaches: vi.fn(),
	isGroupsConfigManaged: vi.fn(),
	listUserGroups: vi.fn(),
	listActiveUserGroups: vi.fn(),
	listFolderNamesOnlyOwnedByGroup: vi.fn(),
	listGroupFolderIds: vi.fn(),
	previewProjectWideShareRevocation: vi.fn(),
	revokeUnauthorizedProjectWideShares: vi.fn(),
	env: { BETTER_AUTH_URL: 'http://localhost:5005/' } as Record<string, string | undefined>,
	resolveUserGroupAccess: vi.fn(),
	role: 'admin' as 'admin' | 'user' | 'viewer',
	setGroupBudget: vi.fn(),
	setGroupSharedBudget: vi.fn(),
	setGroupTeamFolders: vi.fn(async () => []),
	setUserGroupMembership: vi.fn(),
	setUserGroupMemberships: vi.fn(),
	updateUserGroup: vi.fn(),
	updateUserGroupLlmAccess: vi.fn(),
	updateProjectColumnSecurity: vi.fn(),
	updateProjectRowSecurity: vi.fn(),
	validateWarehouseRowPredicate: vi.fn(),
	UserGroupQueryError: class UserGroupQueryError extends Error {
		constructor(
			public readonly code: 'NOT_FOUND' | 'BAD_REQUEST' | 'CONFLICT' | 'FORBIDDEN',
			message: string,
		) {
			super(message);
		}
	},
}));

vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/utils/logger', () => import('../helpers/logger-mock'));
vi.mock('../../src/env', () => ({ env: mocks.env, isCloudBillingEnabled: () => false }));
vi.mock('../../src/agents/user-rules', () => ({
	getDatabaseContextCatalog: mocks.getDatabaseContextCatalog,
}));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectByUserId: vi.fn(async () => ({ id: 'project-id', name: 'Project', path: '/project' })),
	getUserRoleInProject: mocks.getUserRoleInProject,
}));
vi.mock('../../src/queries/project-llm-config.queries', () => ({
	getProjectLlmConfigs: mocks.getProjectLlmConfigs,
}));
vi.mock('../../src/queries/story-viewer-data-cache.queries', () => ({
	invalidateProjectViewerCaches: mocks.invalidateProjectViewerCaches,
}));
vi.mock('../../src/queries/groups-config.queries', () => ({
	isGroupsConfigManaged: mocks.isGroupsConfigManaged,
}));
vi.mock('../../src/queries/user-group.queries', () => ({
	UserGroupQueryError: mocks.UserGroupQueryError,
	createUserGroup: mocks.createUserGroup,
	createUserGroupWithinLimit: mocks.createUserGroupWithinLimit,
	deleteUserGroup: mocks.deleteUserGroup,
	getUserGroupOverview: mocks.getUserGroupOverview,
	getProjectColumnSecurity: mocks.getProjectColumnSecurity,
	getProjectRowSecurity: mocks.getProjectRowSecurity,
	listUserGroups: mocks.listUserGroups,
	resolveUserGroupAccess: mocks.resolveUserGroupAccess,
	setUserGroupMembership: mocks.setUserGroupMembership,
	setUserGroupMemberships: mocks.setUserGroupMemberships,
	updateUserGroup: mocks.updateUserGroup,
	updateUserGroupLlmAccess: mocks.updateUserGroupLlmAccess,
	updateProjectColumnSecurity: mocks.updateProjectColumnSecurity,
	updateProjectRowSecurity: mocks.updateProjectRowSecurity,
}));
vi.mock('../../src/queries/story-folder.queries', () => ({
	TeamFolderError: class TeamFolderError extends Error {},
	listFolderNamesOnlyOwnedByGroup: mocks.listFolderNamesOnlyOwnedByGroup,
	listGroupFolderIds: mocks.listGroupFolderIds,
	setGroupTeamFolders: mocks.setGroupTeamFolders,
	withProjectFolderLock: (_projectId: string, work: () => Promise<unknown>) => work(),
}));
vi.mock('../../src/services/license.service', () => ({
	hasFeature: mocks.hasFeature,
	LICENSE_FEATURES: {
		rowLevelSecurity: 'row-level-security',
		sso: 'sso',
		userBudget: 'user-budget',
		userGroups: 'user-groups',
	},
}));
vi.mock('../../src/services/member-budget.service', () => ({
	setGroupBudget: mocks.setGroupBudget,
	setGroupSharedBudget: mocks.setGroupSharedBudget,
}));
vi.mock('../../src/services/shareable-user-groups.service', () => ({
	assertShareableUserGroupIds: mocks.assertShareableUserGroupIds,
}));
vi.mock('../../src/services/project-sharing.service', () => ({
	getShareAudience: mocks.getShareAudience,
	previewProjectWideShareRevocation: mocks.previewProjectWideShareRevocation,
	revokeUnauthorizedProjectWideShares: mocks.revokeUnauthorizedProjectWideShares,
}));
vi.mock('../../src/services/sso-user-group-mapping.service', () => ({
	listEffectiveOidcUserGroupMappings: mocks.listEffectiveOidcUserGroupMappings,
	listEffectiveEntraUserGroupMappings: mocks.listEffectiveEntraUserGroupMappings,
}));
vi.mock('../../src/services/user-group-availability.service', () => ({
	assertUserGroupManageable: mocks.assertUserGroupManageable,
	getAvailableUserGroupOverview: mocks.getUserGroupOverview,
	listActiveUserGroups: mocks.listActiveUserGroups,
	resolveAvailableUserGroupAccess: mocks.resolveUserGroupAccess,
}));
vi.mock('../../src/services/file-tree-catalog.service', () => ({
	getDocsContextCatalog: mocks.getDocsContextCatalog,
	getFilesContextCatalog: mocks.getFilesContextCatalog,
}));
vi.mock('../../src/services/sso-group-mapping.service', () => ({
	isOrganizationRoleMappingActive: vi.fn(async () => false),
}));
vi.mock('../../src/services/warehouse-sql.service', () => ({
	validateWarehouseRowPredicate: mocks.validateWarehouseRowPredicate,
}));

import { TeamFolderError } from '../../src/queries/story-folder.queries';
import { router } from '../../src/trpc/trpc';
import { userGroupRoutes } from '../../src/trpc/user-group.routes';
import { logger } from '../../src/utils/logger';

const testRouter = router(userGroupRoutes);
const caller = createTestCaller(testRouter);
const ORDERS_POLICY_TABLE = { databaseType: 'duckdb', database: 'sales', schema: 'main', table: 'orders' };
const ORDERS_TABLE = { ...ORDERS_POLICY_TABLE, constraintColumns: ['tenant_id'] };
const RESTRICTED_DATABASE_ACCESS = { mode: 'restricted', strict: false, grants: [], patterns: [] };
const RESTRICTED_DOCS_ACCESS = { mode: 'restricted', grants: [] };
const DETAILED_DENSITY_POLICY = { defaultDensity: 'detailed', canChange: true } as const;
const COMPACT_DENSITY_POLICY = { defaultDensity: 'compact', canChange: false } as const;

beforeEach(() => {
	vi.clearAllMocks();
	mocks.env.OIDC_GROUP_NAO_GROUP_MAPPING = undefined;
	mocks.env.AZURE_AD_GROUP_NAO_GROUP_MAPPING = undefined;
	mocks.role = 'admin';
	mocks.listFolderNamesOnlyOwnedByGroup.mockResolvedValue([]);
	mocks.getUserRoleInProject.mockImplementation(async (_projectId, userId) =>
		userId === 'target-user-id' ? 'viewer' : mocks.role,
	);
	mocks.hasFeature.mockResolvedValue(true);
	mocks.isGroupsConfigManaged.mockResolvedValue(false);
	mocks.getUserGroupOverview.mockResolvedValue({ users: [], groups: [], memberships: [] });
	mocks.getDatabaseContextCatalog.mockReturnValue({ syncState: 'ready', objects: [] });
	mocks.getDocsContextCatalog.mockReturnValue({ syncState: 'ready', entries: [] });
	mocks.getFilesContextCatalog.mockReturnValue({ syncState: 'ready', entries: [] });
	mocks.getProjectColumnSecurity.mockResolvedValue({ version: 1, tables: [] });
	mocks.getProjectRowSecurity.mockResolvedValue({ version: 1, tables: [] });
	mocks.getProjectLlmConfigs.mockResolvedValue([]);
	mocks.listEffectiveOidcUserGroupMappings.mockResolvedValue([]);
	mocks.listEffectiveEntraUserGroupMappings.mockResolvedValue([]);
	mocks.updateProjectColumnSecurity.mockImplementation(async (_projectId, value) => value);
	mocks.updateProjectRowSecurity.mockImplementation(async (_projectId, value) => value);
	mocks.validateWarehouseRowPredicate.mockImplementation(async (predicate) => predicate);
	mocks.resolveUserGroupAccess.mockResolvedValue({
		features: ['storyCreation'],
		databaseAccess: RESTRICTED_DATABASE_ACCESS,
		docsAccess: RESTRICTED_DOCS_ACCESS,
		columnPolicies: [{ version: 1, policies: [] }],
		rowPolicies: [{ version: 1, policies: [] }],
		toolCallDensityPolicy: COMPACT_DENSITY_POLICY,
	});
	mocks.createUserGroup.mockResolvedValue({ id: 'group-id', name: 'Analysts' });
	mocks.createUserGroupWithinLimit.mockResolvedValue({ id: 'group-id', name: 'Analysts' });
});

describe('user group routes', () => {
	it('allows unlicensed row-security table removals', async () => {
		const customers = { ...ORDERS_TABLE, table: 'customers' };
		mocks.hasFeature.mockResolvedValue(false);
		mocks.getProjectRowSecurity.mockResolvedValue({ version: 1, tables: [ORDERS_TABLE, customers] });
		mocks.getDatabaseContextCatalog.mockReturnValue({
			syncState: 'ready',
			objects: [{ ...ORDERS_TABLE, columns: ORDERS_TABLE.constraintColumns }],
		});

		await expect(caller.updateRowSecurity({ version: 1, tables: [ORDERS_TABLE] })).resolves.toEqual({
			version: 1,
			tables: [ORDERS_TABLE],
		});
		expect(mocks.updateProjectRowSecurity).toHaveBeenCalledWith('project-id', {
			version: 1,
			tables: [ORDERS_TABLE],
		});
		expect(mocks.invalidateProjectViewerCaches).toHaveBeenCalledWith('project-id');
	});

	it('rejects unlicensed row-security table additions', async () => {
		mocks.hasFeature.mockResolvedValue(false);

		await expect(
			caller.updateRowSecurity({
				version: 1,
				tables: [ORDERS_TABLE],
			}),
		).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		expect(mocks.updateProjectRowSecurity).not.toHaveBeenCalled();
	});

	it('rejects unlicensed row-security constraint column changes', async () => {
		mocks.hasFeature.mockResolvedValue(false);
		mocks.getProjectRowSecurity.mockResolvedValue({ version: 1, tables: [ORDERS_TABLE] });

		await expect(
			caller.updateRowSecurity({
				version: 1,
				tables: [{ ...ORDERS_TABLE, constraintColumns: ['region'] }],
			}),
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.updateProjectRowSecurity).not.toHaveBeenCalled();
	});

	it('rejects security registry edits once groups.yaml manages the project', async () => {
		mocks.isGroupsConfigManaged.mockResolvedValue(true);

		await expect(caller.updateRowSecurity({ version: 1, tables: [] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(caller.updateColumnSecurity({ version: 1, tables: [] })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		expect(mocks.updateProjectRowSecurity).not.toHaveBeenCalled();
		expect(mocks.updateProjectColumnSecurity).not.toHaveBeenCalled();
	});

	it('limits project constraint columns to the FastAPI maximum', async () => {
		await expect(
			caller.updateRowSecurity({
				version: 1,
				tables: [
					{
						...ORDERS_TABLE,
						constraintColumns: Array.from({ length: 257 }, (_, index) => `column_${index}`),
					},
				],
			}),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		expect(mocks.updateProjectRowSecurity).not.toHaveBeenCalled();
	});

	it('rejects project row security tables outside the synced catalog', async () => {
		await expect(
			caller.updateRowSecurity({
				version: 1,
				tables: [ORDERS_TABLE],
			}),
		).rejects.toMatchObject({
			code: 'BAD_REQUEST',
			message: 'Table main.orders is not in the synced catalog.',
		});
		expect(mocks.updateProjectRowSecurity).not.toHaveBeenCalled();
	});

	it('validates and saves project column restrictions from the synced catalog', async () => {
		const orders = {
			databaseType: 'duckdb',
			database: 'sales',
			schema: 'main',
			table: 'orders',
		};
		mocks.getDatabaseContextCatalog.mockReturnValue({
			syncState: 'ready',
			objects: [{ ...orders, columns: ['id', 'email'] }],
		});

		await expect(
			caller.updateColumnSecurity({
				version: 1,
				tables: [{ ...orders, restrictedColumns: ['email'] }],
			}),
		).resolves.toEqual({
			version: 1,
			tables: [{ ...orders, restrictedColumns: ['email'] }],
		});
		expect(mocks.updateProjectColumnSecurity).toHaveBeenCalledWith('project-id', {
			version: 1,
			tables: [{ ...orders, restrictedColumns: ['email'] }],
		});
	});

	it('passes the expected column registry revision into updates', async () => {
		const orders = {
			databaseType: 'duckdb',
			database: 'sales',
			schema: 'main',
			table: 'orders',
		};
		const expectedCurrent = {
			version: 1 as const,
			tables: [{ ...orders, restrictedColumns: ['cost'] }],
		};
		const next = {
			version: 1 as const,
			tables: [{ ...orders, restrictedColumns: ['cost', 'margin'] }],
		};
		mocks.getProjectColumnSecurity.mockResolvedValue(expectedCurrent);
		mocks.getDatabaseContextCatalog.mockReturnValue({
			syncState: 'ready',
			objects: [{ ...orders, columns: ['cost', 'margin'] }],
		});

		await caller.updateColumnSecurity({ ...next, expectedCurrent });
		expect(mocks.invalidateProjectViewerCaches).toHaveBeenCalledWith('project-id');

		expect(mocks.updateProjectColumnSecurity).toHaveBeenCalledWith('project-id', next, expectedCurrent);
	});

	it('allows unlicensed column-security removal but rejects new restrictions', async () => {
		const orders = {
			databaseType: 'duckdb',
			database: 'sales',
			schema: 'main',
			table: 'orders',
			restrictedColumns: ['email'],
		};
		const customers = { ...orders, table: 'customers' };
		mocks.hasFeature.mockResolvedValue(false);
		mocks.getProjectColumnSecurity.mockResolvedValue({ version: 1, tables: [orders, customers] });
		mocks.getDatabaseContextCatalog.mockReturnValue({
			syncState: 'ready',
			objects: [{ ...orders, columns: ['email'] }],
		});

		await expect(caller.updateColumnSecurity({ version: 1, tables: [orders] })).resolves.toEqual({
			version: 1,
			tables: [orders],
		});
		await expect(
			caller.updateColumnSecurity({
				version: 1,
				tables: [{ ...orders, restrictedColumns: ['email', 'phone'] }],
			}),
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
	});

	it('allows removals while preserving another unchanged table missing from the catalog', async () => {
		const orders = {
			databaseType: 'duckdb',
			database: 'sales',
			schema: 'main',
			table: 'orders',
			restrictedColumns: ['cost'],
		};
		const customers = { ...orders, table: 'customers' };
		mocks.getProjectColumnSecurity.mockResolvedValue({ version: 1, tables: [orders, customers] });

		await expect(caller.updateColumnSecurity({ version: 1, tables: [customers] })).resolves.toEqual({
			version: 1,
			tables: [customers],
		});
		expect(mocks.updateProjectColumnSecurity).toHaveBeenCalledWith('project-id', {
			version: 1,
			tables: [customers],
		});
	});

	it('allows one unavailable column to be removed while preserving another', async () => {
		const orders = {
			databaseType: 'duckdb',
			database: 'sales',
			schema: 'main',
			table: 'orders',
		};
		mocks.getProjectColumnSecurity.mockResolvedValue({
			version: 1,
			tables: [{ ...orders, restrictedColumns: ['legacy_cost', 'legacy_margin'] }],
		});
		mocks.getDatabaseContextCatalog.mockReturnValue({
			syncState: 'ready',
			objects: [{ ...orders, columns: ['id'] }],
		});

		await expect(
			caller.updateColumnSecurity({
				version: 1,
				tables: [{ ...orders, restrictedColumns: ['legacy_margin'] }],
			}),
		).resolves.toEqual({
			version: 1,
			tables: [{ ...orders, restrictedColumns: ['legacy_margin'] }],
		});
	});

	it('requires group table access before granting a restricted column', async () => {
		const orders = {
			databaseType: 'duckdb',
			database: 'sales',
			schema: 'main',
			table: 'orders',
		};
		const columnPolicies = {
			version: 1 as const,
			policies: [{ ...orders, grantedColumns: ['email'] }],
		};
		mocks.getProjectColumnSecurity.mockResolvedValue({
			version: 1,
			tables: [{ ...orders, restrictedColumns: ['email'] }],
		});

		await expect(
			caller.update({
				groupId: 'group-id',
				featureGrants: [],
				toolCallDensityPolicy: { defaultDensity: 'detailed', canChange: true },
				databaseAccess: { mode: 'restricted', strict: true, grants: [], patterns: [] },
				columnPolicies,
			}),
		).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('without access') });

		await caller.update({
			groupId: 'group-id',
			featureGrants: [],
			toolCallDensityPolicy: { defaultDensity: 'detailed', canChange: true },
			databaseAccess: { mode: 'all', strict: true },
			columnPolicies,
		});
		expect(mocks.updateUserGroup).toHaveBeenCalledWith(
			'project-id',
			'group-id',
			expect.objectContaining({
				columnPolicies,
				columnPoliciesRegistry: {
					version: 1,
					tables: [{ ...orders, restrictedColumns: ['email'] }],
				},
			}),
		);
	});

	it('passes the validated column registry into group creation', async () => {
		const orders = {
			databaseType: 'duckdb',
			database: 'sales',
			schema: 'main',
			table: 'orders',
		};
		const registry = {
			version: 1 as const,
			tables: [{ ...orders, restrictedColumns: ['cost'] }],
		};
		mocks.getProjectColumnSecurity.mockResolvedValue(registry);

		await caller.create({
			name: 'Analysts',
			databaseAccess: { mode: 'all', strict: true },
			columnPolicies: {
				version: 1,
				policies: [{ ...orders, grantedColumns: ['cost'] }],
			},
		});

		const call = mocks.createUserGroup.mock.calls[0];
		expect(call[14]).toEqual({
			version: 1,
			policies: [{ ...orders, grantedColumns: ['cost'] }],
		});
		expect(call.at(-1)).toEqual(registry);
	});

	it('rejects unlicensed group creates and updates with row policies before mutation', async () => {
		mocks.hasFeature.mockResolvedValue(false);
		const rowPolicies = {
			version: 1 as const,
			policies: [{ ...ORDERS_POLICY_TABLE, access: 'full' as const }],
		};

		await expect(caller.create({ name: 'Analysts', rowPolicies })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		await expect(
			caller.update({
				groupId: 'group-id',
				featureGrants: [],
				toolCallDensityPolicy: DETAILED_DENSITY_POLICY,
				rowPolicies,
			}),
		).rejects.toMatchObject({ code: 'FORBIDDEN' });

		expect(mocks.createUserGroup).not.toHaveBeenCalled();
		expect(mocks.createUserGroupWithinLimit).not.toHaveBeenCalled();
		expect(mocks.updateUserGroup).not.toHaveBeenCalled();
	});

	it('rejects unlicensed MCP restrictions but lets admins keep or lift them', async () => {
		mocks.hasFeature.mockResolvedValue(false);
		const githubOnly = { mode: 'restricted' as const, grants: [{ kind: 'server' as const, server: 'github' }] };
		mocks.listUserGroups.mockResolvedValue([{ id: 'group-id', mcpAccess: githubOnly }]);
		const update = (mcpAccess: typeof githubOnly | { mode: 'all' }) =>
			caller.update({
				groupId: 'group-id',
				featureGrants: [],
				toolCallDensityPolicy: { defaultDensity: 'detailed', canChange: true },
				mcpAccess,
			});

		await expect(caller.create({ name: 'Analysts', mcpAccess: githubOnly })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		await expect(update(EMPTY_MCP_ACCESS as typeof githubOnly)).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.createUserGroupWithinLimit).not.toHaveBeenCalled();
		expect(mocks.updateUserGroup).not.toHaveBeenCalled();

		await update(githubOnly);
		await update({ mode: 'all' });
		await caller.create({ name: 'Analysts' });
		expect(mocks.updateUserGroup).toHaveBeenNthCalledWith(
			1,
			'project-id',
			'group-id',
			expect.objectContaining({ mcpAccess: githubOnly }),
		);
		expect(mocks.updateUserGroup).toHaveBeenNthCalledWith(
			2,
			'project-id',
			'group-id',
			expect.objectContaining({ mcpAccess: { mode: 'all' } }),
		);
		expect(mocks.createUserGroupWithinLimit).toHaveBeenCalledTimes(1);
	});

	it('rejects unlicensed skill restrictions but lets admins keep or lift them', async () => {
		mocks.hasFeature.mockResolvedValue(false);
		const revenueOnly = { mode: 'restricted' as const, skills: ['revenue'] };
		mocks.listUserGroups.mockResolvedValue([{ id: 'group-id', skillsAccess: revenueOnly }]);
		const update = (skillsAccess: typeof revenueOnly | { mode: 'all' }) =>
			caller.update({
				groupId: 'group-id',
				featureGrants: [],
				toolCallDensityPolicy: { defaultDensity: 'detailed', canChange: true },
				skillsAccess,
			});

		await expect(caller.create({ name: 'Analysts', skillsAccess: revenueOnly })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		await expect(update({ mode: 'restricted', skills: [] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.createUserGroupWithinLimit).not.toHaveBeenCalled();
		expect(mocks.updateUserGroup).not.toHaveBeenCalled();

		await update(revenueOnly);
		await update({ mode: 'all' });
		expect(mocks.updateUserGroup).toHaveBeenNthCalledWith(
			1,
			'project-id',
			'group-id',
			expect.objectContaining({ skillsAccess: revenueOnly }),
		);
		expect(mocks.updateUserGroup).toHaveBeenNthCalledWith(
			2,
			'project-id',
			'group-id',
			expect.objectContaining({ skillsAccess: { mode: 'all' } }),
		);
	});

	it('passes semantic layer overrides through group updates and accepts project default', async () => {
		const update = (semanticLayerMode: 'exclusive' | null) =>
			caller.update({
				groupId: 'group-id',
				featureGrants: [],
				toolCallDensityPolicy: DETAILED_DENSITY_POLICY,
				semanticLayerMode,
			});

		await update('exclusive');
		await update(null);

		expect(mocks.updateUserGroup).toHaveBeenNthCalledWith(
			1,
			'project-id',
			'group-id',
			expect.objectContaining({ semanticLayerMode: 'exclusive' }),
		);
		expect(mocks.updateUserGroup).toHaveBeenNthCalledWith(
			2,
			'project-id',
			'group-id',
			expect.objectContaining({ semanticLayerMode: null }),
		);
	});

	it('rejects unlicensed team folders but lets admins keep or remove them', async () => {
		mocks.hasFeature.mockResolvedValue(false);
		mocks.listGroupFolderIds.mockResolvedValue(['board', 'finance']);
		const update = (storyFolderIds: string[]) =>
			caller.update({
				groupId: 'group-id',
				featureGrants: [],
				toolCallDensityPolicy: DETAILED_DENSITY_POLICY,
				storyFolderIds,
			});

		await expect(caller.create({ name: 'Analysts', storyFolderIds: ['board'] })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		await expect(update(['board', 'sales'])).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.createUserGroupWithinLimit).not.toHaveBeenCalled();
		expect(mocks.updateUserGroup).not.toHaveBeenCalled();

		await update(['board']);
		expect(mocks.setGroupTeamFolders).toHaveBeenCalledWith('project-id', 'group-id', ['board'], {
			id: expect.any(String),
			isAdmin: true,
		});
	});

	it.each([
		{ case: 'removes it again', removalFails: false },
		{ case: 'still reports why its folders failed when it cannot be removed', removalFails: true },
	])('a new group whose team folders cannot be saved $case', async ({ removalFails }) => {
		mocks.setGroupTeamFolders.mockRejectedValueOnce(
			new TeamFolderError('Only active public folders can be team folders.'),
		);
		if (removalFails) {
			mocks.deleteUserGroup.mockRejectedValueOnce(new Error('Database unavailable.'));
		}

		await expect(
			caller.create({ name: 'Analysts', storyFolderIds: ['archived'], budgetLimitUsd: 50 }),
		).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Only active public folders can be team folders.' });
		expect(mocks.deleteUserGroup).toHaveBeenCalledWith('project-id', 'group-id');
		expect(mocks.setGroupBudget).not.toHaveBeenCalled();
		expect(logger.error).toHaveBeenCalledTimes(removalFails ? 1 : 0);
	});

	it('refuses team folders for a group stories cannot be shared with, like All users', async () => {
		mocks.hasFeature.mockResolvedValue(true);
		mocks.listGroupFolderIds.mockResolvedValue([]);
		mocks.assertShareableUserGroupIds.mockRejectedValueOnce(
			new Error('One or more user groups cannot be shared with.'),
		);

		await expect(
			caller.update({
				groupId: 'all-users-id',
				featureGrants: [],
				toolCallDensityPolicy: DETAILED_DENSITY_POLICY,
				storyFolderIds: ['board'],
			}),
		).rejects.toThrow('cannot be shared with');
		expect(mocks.assertShareableUserGroupIds).toHaveBeenCalledWith('project-id', ['all-users-id']);
		expect(mocks.updateUserGroup).not.toHaveBeenCalled();
	});

	it('allows group edits after a registry update prunes removed-table policies', async () => {
		const customersPolicy = { ...ORDERS_POLICY_TABLE, table: 'customers', access: 'full' as const };
		let storedPolicies = {
			version: 1 as const,
			policies: [
				{
					...ORDERS_POLICY_TABLE,
					access: 'predicate' as const,
					mode: 'guided' as const,
					combinator: 'and' as const,
					conditions: [{ column: 'tenant_id', operator: 'equals' as const, value: '7' }],
				},
				customersPolicy,
			],
		};
		mocks.getDatabaseContextCatalog.mockReturnValue({
			syncState: 'ready',
			objects: [{ ...ORDERS_TABLE, columns: ORDERS_TABLE.constraintColumns }],
		});
		mocks.updateProjectRowSecurity.mockImplementation(async (_projectId, registry) => {
			storedPolicies = {
				version: 1,
				policies: storedPolicies.policies.filter((policy) =>
					registry.tables.some(
						(table) =>
							table.databaseType === policy.databaseType &&
							table.database === policy.database &&
							table.schema === policy.schema &&
							table.table === policy.table,
					),
				),
			};
			mocks.getProjectRowSecurity.mockResolvedValue(registry);
			return registry;
		});

		await caller.updateRowSecurity({ version: 1, tables: [ORDERS_TABLE] });
		mocks.invalidateProjectViewerCaches.mockClear();
		await caller.update({
			groupId: 'group-id',
			featureGrants: ['storyCreation'],
			toolCallDensityPolicy: COMPACT_DENSITY_POLICY,
			rowPolicies: storedPolicies,
		});

		expect(storedPolicies.policies).toHaveLength(1);
		expect(storedPolicies.policies[0]).toMatchObject({ table: 'orders' });
		expect(mocks.updateUserGroup).toHaveBeenCalledWith(
			'project-id',
			'group-id',
			expect.objectContaining({
				featureGrants: ['storyCreation'],
				rowPolicies: storedPolicies,
				rowPoliciesRegistry: { version: 1, tables: [ORDERS_TABLE] },
			}),
		);
		expect(mocks.invalidateProjectViewerCaches).toHaveBeenCalledWith('project-id');
	});

	it('rejects group row policies for tables outside the project registry', async () => {
		await expect(
			caller.update({
				groupId: 'group-id',
				featureGrants: [],
				toolCallDensityPolicy: COMPACT_DENSITY_POLICY,
				rowPolicies: {
					version: 1,
					policies: [{ ...ORDERS_POLICY_TABLE, access: 'full' }],
				},
			}),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		expect(mocks.updateUserGroup).not.toHaveBeenCalled();
	});

	it.each([
		['and', '("tenant_id" = 7 AND "tenant_id" > 2)'],
		['or', '("tenant_id" = 7 OR "tenant_id" > 2)'],
	] as const)('validates guided %s conditions in the SQL guard before saving', async (combinator, compiled) => {
		mockOrdersRowSecurity();

		await caller.update({
			groupId: 'group-id',
			featureGrants: [],
			toolCallDensityPolicy: COMPACT_DENSITY_POLICY,
			rowPolicies: {
				version: 1,
				policies: [
					{
						...ORDERS_POLICY_TABLE,
						access: 'predicate',
						mode: 'guided',
						combinator,
						conditions: [
							{ column: 'tenant_id', operator: 'equals', value: '7' },
							{ column: 'tenant_id', operator: 'greater-than', value: '2' },
						],
					},
				],
			},
		});

		expect(mocks.validateWarehouseRowPredicate).toHaveBeenCalledWith(compiled, ['tenant_id'], 'duckdb');
		expect(mocks.updateUserGroup).toHaveBeenCalledWith(
			'project-id',
			'group-id',
			expect.objectContaining({
				rowPolicies: expect.objectContaining({
					policies: [
						expect.objectContaining({
							mode: 'guided',
							combinator,
							conditions: [
								{ column: 'tenant_id', operator: 'equals', value: '7' },
								{ column: 'tenant_id', operator: 'greater-than', value: '2' },
							],
						}),
					],
				}),
			}),
		);
	});

	it('validates and stores normalized manual SQL predicates', async () => {
		mockOrdersRowSecurity();
		mocks.validateWarehouseRowPredicate.mockResolvedValue('"tenant_id" = 7');

		await updateWithSql('WHERE tenant_id=7');

		expect(mocks.validateWarehouseRowPredicate).toHaveBeenCalledWith('tenant_id=7', ['tenant_id'], 'duckdb');
		expect(mocks.updateUserGroup).toHaveBeenCalledWith(
			'project-id',
			'group-id',
			expect.objectContaining({
				rowPolicies: {
					version: 1,
					policies: [
						expect.objectContaining({
							access: 'predicate',
							mode: 'sql',
							predicate: 'WHERE "tenant_id" = 7',
						}),
					],
				},
			}),
		);
	});

	it.each([
		[{ column: 'tenant_id', operator: 'equals', attribute: 'tenants' }, true],
		[{ column: 'tenant_id', operator: 'equals', attribute: 'tenants', value: '7' }, false],
		[{ column: 'tenant_id', operator: 'is-null', attribute: 'tenants' }, false],
		[{ column: 'tenant_id', operator: 'equals', attribute: 'Tenants' }, false],
	] as const)('saves guided condition %j: %s', async (condition, isAccepted) => {
		mockOrdersRowSecurity();
		const update = caller.update({
			groupId: 'group-id',
			featureGrants: [],
			toolCallDensityPolicy: COMPACT_DENSITY_POLICY,
			rowPolicies: {
				version: 1,
				policies: [
					{
						...ORDERS_POLICY_TABLE,
						access: 'predicate',
						mode: 'guided',
						combinator: 'and',
						conditions: [condition],
					},
				],
			},
		});

		if (!isAccepted) {
			await expect(update).rejects.toMatchObject({ code: 'BAD_REQUEST' });
			return;
		}
		await update;
		expect(mocks.validateWarehouseRowPredicate).toHaveBeenCalledWith(
			`("tenant_id" = 'sample')`,
			['tenant_id'],
			'duckdb',
		);
		expect(mocks.updateUserGroup).toHaveBeenCalledWith(
			'project-id',
			'group-id',
			expect.objectContaining({
				rowPolicies: {
					version: 1,
					policies: [expect.objectContaining({ mode: 'guided', conditions: [condition] })],
				},
			}),
		);
	});

	it('validates SQL templates with sample values and stores the template', async () => {
		mockOrdersRowSecurity();
		mocks.validateWarehouseRowPredicate.mockResolvedValue('"tenant_id" IN (\'sample\')');

		await updateWithSql('WHERE tenant_id IN ({{user.tenants}})');

		expect(mocks.validateWarehouseRowPredicate).toHaveBeenCalledWith(
			"tenant_id IN ('sample')",
			['tenant_id'],
			'duckdb',
		);
		expect(mocks.updateUserGroup).toHaveBeenCalledWith(
			'project-id',
			'group-id',
			expect.objectContaining({
				rowPolicies: {
					version: 1,
					policies: [expect.objectContaining({ predicate: 'WHERE tenant_id IN ({{user.tenants}})' })],
				},
			}),
		);
	});

	it.each(['tenant_id = 7', ' ', 'WHERE', ' where   '])(
		'rejects bare or incomplete manual SQL predicate %j before validation',
		async (predicate) => {
			await expect(updateWithSql(predicate)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
			expect(mocks.validateWarehouseRowPredicate).not.toHaveBeenCalled();
			expect(mocks.updateUserGroup).not.toHaveBeenCalled();
		},
	);

	it('rejects full queries in manual SQL mode', async () => {
		mockOrdersRowSecurity();
		mocks.validateWarehouseRowPredicate.mockRejectedValue(new Error('Subqueries are not allowed.'));

		await expect(updateWithSql('WHERE EXISTS (SELECT 1 FROM orders)')).rejects.toMatchObject({
			code: 'BAD_REQUEST',
			message: 'Subqueries are not allowed.',
		});
		expect(mocks.validateWarehouseRowPredicate).toHaveBeenCalledWith(
			'EXISTS (SELECT 1 FROM orders)',
			['tenant_id'],
			'duckdb',
		);
		expect(mocks.updateUserGroup).not.toHaveBeenCalled();
	});

	it('rejects mode-less predicate request shapes', async () => {
		const identity = { ...ORDERS_POLICY_TABLE, access: 'predicate' };
		for (const policy of [
			{ ...identity, conditions: [{ column: 'tenant_id', operator: 'equals', value: '7' }] },
			{ ...identity, predicate: 'tenant_id = 7' },
		]) {
			await expect(
				caller.update({
					groupId: 'group-id',
					featureGrants: [],
					toolCallDensityPolicy: COMPACT_DENSITY_POLICY,
					rowPolicies: { version: 1, policies: [policy] },
				} as never),
			).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		}
		expect(mocks.updateUserGroup).not.toHaveBeenCalled();
	});

	it('rejects condition columns outside the table registry', async () => {
		mockOrdersRowSecurity();

		await expect(
			updateWithConditions([{ column: 'region', operator: 'equals', value: 'west' }]),
		).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Invalid filter column for main.orders.' });
		expect(mocks.validateWarehouseRowPredicate).not.toHaveBeenCalled();
		expect(mocks.updateUserGroup).not.toHaveBeenCalled();
	});

	it('rejects empty and malformed condition values', async () => {
		await expect(updateWithConditions([])).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		await expect(
			updateWithConditions([{ column: 'tenant_id', operator: 'equals', value: ' ' }]),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		await expect(
			updateWithConditions([{ column: 'tenant_id', operator: 'is-one-of', value: '1, ,2' }]),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		await expect(
			updateWithConditions([{ column: 'tenant_id', operator: 'is-null', value: '1' }]),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		expect(mocks.updateUserGroup).not.toHaveBeenCalled();
	});

	it('returns the overview without an unlimited-groups license', async () => {
		mocks.hasFeature.mockResolvedValue(false);

		await expect(caller.overview()).resolves.toEqual({ users: [], groups: [], memberships: [] });
		expect(mocks.getUserGroupOverview).toHaveBeenCalledWith('project-id');
		expect(mocks.hasFeature).not.toHaveBeenCalled();
	});

	it('requires a project admin', async () => {
		mocks.role = 'user';

		await expect(caller.overview()).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.hasFeature).not.toHaveBeenCalled();
	});

	it('returns project-scoped effective OIDC env mappings to licensed admins', async () => {
		mocks.env.OIDC_GROUP_NAO_GROUP_MAPPING = 'finance:*:Analysts';
		mocks.listEffectiveOidcUserGroupMappings.mockResolvedValue([
			{ identifier: 'finance', targetGroupId: 'analysts-id', targetGroupName: 'Analysts' },
		]);

		await expect(caller.effectiveOidcEnvMappings()).resolves.toEqual([
			{ identifier: 'finance', targetGroupId: 'analysts-id', targetGroupName: 'Analysts' },
		]);
		expect(mocks.hasFeature).toHaveBeenCalledWith('sso');
		expect(mocks.listEffectiveOidcUserGroupMappings).toHaveBeenCalledWith('project-id', [
			{ oidcGroup: 'finance', projectScope: '*', naoUserGroup: 'analysts' },
		]);
	});

	it('fails safely when OIDC env mapping visibility is unavailable', async () => {
		mocks.hasFeature.mockResolvedValue(false);
		await expect(caller.effectiveOidcEnvMappings()).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.listEffectiveOidcUserGroupMappings).not.toHaveBeenCalled();

		mocks.hasFeature.mockResolvedValue(true);
		mocks.env.OIDC_GROUP_NAO_GROUP_MAPPING = 'invalid';
		await expect(caller.effectiveOidcEnvMappings()).rejects.toMatchObject({
			code: 'INTERNAL_SERVER_ERROR',
		});
		expect(mocks.listEffectiveOidcUserGroupMappings).not.toHaveBeenCalled();

		mocks.role = 'user';
		mocks.env.OIDC_GROUP_NAO_GROUP_MAPPING = undefined;
		await expect(caller.effectiveOidcEnvMappings()).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.hasFeature).toHaveBeenCalledTimes(2);
	});

	it('returns project-scoped effective Entra env mappings to licensed admins', async () => {
		const groupId = 'a0b1c2d3-e4f5-6789-abcd-ef0123456789';
		mocks.env.AZURE_AD_GROUP_NAO_GROUP_MAPPING = `${groupId}:*:Analysts`;
		mocks.listEffectiveEntraUserGroupMappings.mockResolvedValue([
			{ identifier: groupId, targetGroupId: 'analysts-id', targetGroupName: 'Analysts' },
		]);

		await expect(caller.effectiveMicrosoftEnvMappings()).resolves.toEqual([
			{ identifier: groupId, targetGroupId: 'analysts-id', targetGroupName: 'Analysts' },
		]);
		expect(mocks.listEffectiveEntraUserGroupMappings).toHaveBeenCalledWith('project-id', [
			{ entraGroupId: groupId, projectScope: '*', naoUserGroup: 'analysts' },
		]);
	});

	it('validates feature keys and creates a group with unlimited entitlement', async () => {
		await expect(caller.create({ name: 'Analysts', featureGrants: ['unknown'] as never })).rejects.toMatchObject({
			code: 'BAD_REQUEST',
		});

		await caller.create({
			name: ' Analysts ',
			featureGrants: ['storyCreation', 'storyCreation'],
			toolCallDensityPolicy: COMPACT_DENSITY_POLICY,
		});

		expect(mocks.hasFeature).toHaveBeenCalledWith('user-groups', { projectId: 'project-id' });
		expect(mocks.createUserGroupWithinLimit).not.toHaveBeenCalled();
		expect(mocks.createUserGroup).toHaveBeenCalledWith(
			'project-id',
			'Analysts',
			['storyCreation'],
			COMPACT_DENSITY_POLICY,
			RESTRICTED_DATABASE_ACCESS,
			RESTRICTED_DOCS_ACCESS,
			undefined,
			undefined,
			EMPTY_FILES_CONTEXT_ACCESS,
			'inherit',
			EMPTY_MCP_ACCESS,
			false,
			[],
			EMPTY_SKILLS_ACCESS,
			EMPTY_USER_GROUP_COLUMN_POLICIES,
			DEFAULT_GROUP_SHARE_TARGETS,
			false,
			[],
			{},
		);
	});

	it('creates free custom groups through the atomic limit query', async () => {
		mocks.hasFeature.mockResolvedValue(false);

		await expect(caller.create({ name: 'Group' })).resolves.toEqual({
			id: 'group-id',
			name: 'Analysts',
		});
		expect(mocks.createUserGroupWithinLimit).toHaveBeenCalledWith(
			3,
			'project-id',
			'Group',
			[],
			DETAILED_DENSITY_POLICY,
			RESTRICTED_DATABASE_ACCESS,
			RESTRICTED_DOCS_ACCESS,
			undefined,
			undefined,
			EMPTY_FILES_CONTEXT_ACCESS,
			'inherit',
			EMPTY_MCP_ACCESS,
			false,
			[],
			EMPTY_SKILLS_ACCESS,
			EMPTY_USER_GROUP_COLUMN_POLICIES,
			DEFAULT_GROUP_SHARE_TARGETS,
			false,
			[],
			{},
		);
		expect(mocks.createUserGroup).not.toHaveBeenCalled();
	});

	it('blocks a forged fourth custom group without unlimited entitlement', async () => {
		mocks.hasFeature.mockResolvedValue(false);
		mocks.createUserGroupWithinLimit.mockRejectedValue(
			new mocks.UserGroupQueryError(
				'FORBIDDEN',
				'Free projects can create up to 3 custom user groups. Enterprise enables unlimited groups.',
			),
		);

		await expect(caller.create({ name: 'Fourth group' })).rejects.toMatchObject({
			code: 'FORBIDDEN',
			message: 'Free projects can create up to 3 custom user groups. Enterprise enables unlimited groups.',
		});
		expect(mocks.createUserGroup).not.toHaveBeenCalled();
		expect(mocks.createUserGroupWithinLimit).toHaveBeenCalledOnce();
	});

	it('normalizes provider-specific SSO mappings on create', async () => {
		await caller.create({
			name: 'Analysts',
			ssoMappings: {
				version: 1,
				providers: {
					oidc: [' Finance ', 'finance', 'DATA'],
					microsoft: [' A0B1C2D3-E4F5-6789-ABCD-EF0123456789 ', 'a0b1c2d3-e4f5-6789-abcd-ef0123456789'],
				},
				defaultProjectRole: 'context_admin',
			},
		});

		expect(mocks.createUserGroup).toHaveBeenCalledWith(
			'project-id',
			'Analysts',
			[],
			DETAILED_DENSITY_POLICY,
			RESTRICTED_DATABASE_ACCESS,
			RESTRICTED_DOCS_ACCESS,
			{
				version: 1,
				providers: {
					oidc: ['finance', 'data'],
					microsoft: ['a0b1c2d3-e4f5-6789-abcd-ef0123456789'],
				},
				defaultProjectRole: 'context_admin',
			},
			undefined,
			EMPTY_FILES_CONTEXT_ACCESS,
			'inherit',
			EMPTY_MCP_ACCESS,
			false,
			[],
			EMPTY_SKILLS_ACCESS,
			EMPTY_USER_GROUP_COLUMN_POLICIES,
			DEFAULT_GROUP_SHARE_TARGETS,
			false,
			[],
			{},
		);
	});

	it('rejects invalid Microsoft Entra group object IDs', async () => {
		await expect(
			caller.create({
				name: 'Analysts',
				ssoMappings: {
					version: 1,
					providers: { oidc: [], microsoft: ['not-a-guid'] },
				},
			}),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		expect(mocks.createUserGroup).not.toHaveBeenCalled();
	});

	it('normalizes database access on create', async () => {
		mocks.getDatabaseContextCatalog.mockReturnValue({
			syncState: 'ready',
			objects: [{ databaseType: 'postgres', database: 'app', schema: 'public', table: 'orders' }],
		});
		await caller.create({
			name: 'Analysts',
			databaseAccess: {
				mode: 'restricted',
				strict: false,
				grants: [
					{ kind: 'schema', databaseType: 'POSTGRES', database: 'app', schema: 'public' },
					{ kind: 'schema', databaseType: 'postgres', database: 'app', schema: 'public' },
				],
			},
		});

		expect(mocks.createUserGroup).toHaveBeenCalledWith(
			'project-id',
			'Analysts',
			[],
			DETAILED_DENSITY_POLICY,
			{
				mode: 'restricted',
				strict: false,
				grants: [{ kind: 'schema', databaseType: 'postgres', database: 'app', schema: 'public' }],
				patterns: [],
			},
			RESTRICTED_DOCS_ACCESS,
			undefined,
			undefined,
			EMPTY_FILES_CONTEXT_ACCESS,
			'inherit',
			EMPTY_MCP_ACCESS,
			false,
			[],
			EMPTY_SKILLS_ACCESS,
			EMPTY_USER_GROUP_COLUMN_POLICIES,
			DEFAULT_GROUP_SHARE_TARGETS,
			false,
			[],
			{},
		);
	});

	it('normalizes and persists patterns even when they have no current matches', async () => {
		await caller.create({
			name: 'Analysts',
			databaseAccess: {
				mode: 'restricted',
				strict: false,
				grants: [],
				patterns: [' Future.* ', 'future.*', 'sales.customer_*'],
			},
		});

		expect(mocks.createUserGroup).toHaveBeenCalledWith(
			'project-id',
			'Analysts',
			[],
			DETAILED_DENSITY_POLICY,
			{ mode: 'restricted', strict: false, grants: [], patterns: ['future.*', 'sales.customer_*'] },
			RESTRICTED_DOCS_ACCESS,
			undefined,
			undefined,
			EMPTY_FILES_CONTEXT_ACCESS,
			'inherit',
			EMPTY_MCP_ACCESS,
			false,
			[],
			EMPTY_SKILLS_ACCESS,
			EMPTY_USER_GROUP_COLUMN_POLICIES,
			DEFAULT_GROUP_SHARE_TARGETS,
			false,
			[],
			{},
		);
	});

	it('bounds pattern count and length', async () => {
		await expect(
			caller.create({
				name: 'Analysts',
				databaseAccess: { mode: 'restricted', grants: [], patterns: Array.from({ length: 201 }, () => 'x') },
			}),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		await expect(
			caller.create({
				name: 'Analysts',
				databaseAccess: { mode: 'restricted', grants: [], patterns: ['x'.repeat(256)] },
			}),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
	});

	it('rejects malformed docs grants and bounds their size', async () => {
		await expect(
			caller.create({
				name: 'Analysts',
				docsAccess: { mode: 'restricted', grants: [{ kind: 'file', path: '../secret.md' }] },
			}),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		await expect(
			caller.create({
				name: 'Analysts',
				docsAccess: {
					mode: 'restricted',
					grants: Array.from({ length: 10_001 }, (_, index) => ({
						kind: 'file' as const,
						path: `${index}.md`,
					})),
				},
			}),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
	});

	it('accepts unavailable database and docs grants so they remain removable', async () => {
		await caller.create({
			name: 'Analysts',
			databaseAccess: {
				mode: 'restricted',
				grants: [
					{
						kind: 'table',
						databaseType: 'postgres',
						database: 'app',
						schema: 'public',
						table: 'missing',
					},
				],
				patterns: [],
			},
			docsAccess: { mode: 'restricted', grants: [{ kind: 'file', path: 'deleted.md' }] },
		});
		expect(mocks.createUserGroup).toHaveBeenCalledWith(
			'project-id',
			'Analysts',
			[],
			DETAILED_DENSITY_POLICY,
			{
				mode: 'restricted',
				strict: true,
				grants: [
					{
						kind: 'table',
						databaseType: 'postgres',
						database: 'app',
						schema: 'public',
						table: 'missing',
					},
				],
				patterns: [],
			},
			{ mode: 'restricted', grants: [{ kind: 'file', path: 'deleted.md' }] },
			undefined,
			undefined,
			EMPTY_FILES_CONTEXT_ACCESS,
			'inherit',
			EMPTY_MCP_ACCESS,
			false,
			[],
			EMPTY_SKILLS_ACCESS,
			EMPTY_USER_GROUP_COLUMN_POLICIES,
			DEFAULT_GROUP_SHARE_TARGETS,
			false,
			[],
			{},
		);
	});

	it('rejects invalid density policies', async () => {
		await expect(
			caller.create({
				name: 'Analysts',
				featureGrants: [],
				toolCallDensityPolicy: {
					defaultDensity: 'condensed',
					canChange: true,
				},
			} as never),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		await expect(
			caller.create({
				name: 'Analysts',
				featureGrants: [],
				toolCallDensityPolicy: {
					defaultDensity: 'compact',
					canChange: 'yes',
				},
			} as never),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		expect(mocks.createUserGroup).not.toHaveBeenCalled();
	});

	it('updates feature grants and density policy together', async () => {
		mocks.hasFeature.mockResolvedValue(false);
		await caller.update({
			groupId: 'group-id',
			name: 'Analysts',
			featureGrants: ['automationCreation'],
			toolCallDensityPolicy: DETAILED_DENSITY_POLICY,
		});

		expect(mocks.updateUserGroup).toHaveBeenCalledWith('project-id', 'group-id', {
			name: 'Analysts',
			featureGrants: ['automationCreation'],
			toolCallDensityPolicy: DETAILED_DENSITY_POLICY,
		});
		expect(mocks.hasFeature).not.toHaveBeenCalled();
	});

	it('updates only the assigned LLM credentials', async () => {
		mocks.getProjectLlmConfigs.mockResolvedValue([{ id: 'credential-a' }, { id: 'credential-b' }]);
		mocks.updateUserGroupLlmAccess.mockResolvedValue({ id: 'group-id' });

		await expect(
			caller.updateLlmAccess({
				groupId: 'group-id',
				llmConfigIds: ['credential-a', 'credential-b'],
				llmModelIdsByConfig: { 'credential-a': ['model-a', 'model-a'] },
			}),
		).resolves.toEqual({ id: 'group-id' });

		expect(mocks.updateUserGroupLlmAccess).toHaveBeenCalledWith(
			'project-id',
			'group-id',
			['credential-a', 'credential-b'],
			{ 'credential-a': ['model-a'] },
		);
		expect(mocks.updateUserGroup).not.toHaveBeenCalled();
	});

	it('rejects model restrictions for an unassigned credential', async () => {
		await expect(
			caller.updateLlmAccess({
				groupId: 'group-id',
				llmConfigIds: ['credential-a'],
				llmModelIdsByConfig: { 'credential-b': ['model-b'] },
			}),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });

		expect(mocks.updateUserGroupLlmAccess).not.toHaveBeenCalled();
	});

	it('saves share targets without the group itself or groups that are not active custom groups', async () => {
		mocks.listActiveUserGroups.mockResolvedValue([
			{ id: 'all-users', isDefault: true },
			{ id: 'group-id', isDefault: false },
			{ id: 'client-b', isDefault: false },
		]);

		await caller.update({
			groupId: 'group-id',
			featureGrants: [],
			toolCallDensityPolicy: { defaultDensity: 'detailed', canChange: true },
			shareTargets: { includeOwnGroup: false, groupIds: ['client-b', 'group-id', 'all-users', 'unknown'] },
		});

		expect(mocks.updateUserGroup).toHaveBeenCalledWith(
			'project-id',
			'group-id',
			expect.objectContaining({ shareTargets: { includeOwnGroup: false, groupIds: ['client-b'] } }),
		);
	});

	it('saves the project sharing permission and unshares project-wide content no longer allowed', async () => {
		await caller.update({
			groupId: 'group-id',
			featureGrants: [],
			toolCallDensityPolicy: { defaultDensity: 'detailed', canChange: true },
			projectSharing: 'blocked',
		});

		expect(mocks.updateUserGroup).toHaveBeenCalledWith(
			'project-id',
			'group-id',
			expect.objectContaining({ projectSharing: 'blocked' }),
		);
		expect(mocks.revokeUnauthorizedProjectWideShares).toHaveBeenCalledWith('project-id');
	});

	it('unshares project-wide content no longer allowed after membership changes and group deletion', async () => {
		await caller.setMembership({ groupId: 'group-id', userId: 'target-user-id', isMember: false });
		expect(mocks.setUserGroupMembership).toHaveBeenCalled();
		expect(mocks.invalidateProjectViewerCaches).toHaveBeenCalledWith('project-id');
		expect(mocks.revokeUnauthorizedProjectWideShares).toHaveBeenCalledWith('project-id');

		mocks.revokeUnauthorizedProjectWideShares.mockClear();
		await caller.delete({ groupId: 'group-id' });
		expect(mocks.deleteUserGroup).toHaveBeenCalledWith('project-id', 'group-id');
		expect(mocks.invalidateProjectViewerCaches).toHaveBeenCalledWith('project-id');
		expect(mocks.revokeUnauthorizedProjectWideShares).toHaveBeenCalledWith('project-id');
	});

	it('creates and updates groups with their trimmed preloaded skills', async () => {
		await caller.create({ name: 'Finance', preloadedSkills: [' revenue-recognition '] });
		await caller.update({
			groupId: 'group-id',
			featureGrants: [],
			toolCallDensityPolicy: { defaultDensity: 'detailed', canChange: true },
			preloadedSkills: [' churn '],
		});

		expect(mocks.createUserGroup.mock.calls[0][12]).toEqual(['revenue-recognition']);
		expect(mocks.updateUserGroup).toHaveBeenCalledWith(
			'project-id',
			'group-id',
			expect.objectContaining({ preloadedSkills: ['churn'] }),
		);
	});

	it('rejects more preloaded skills than the limit', async () => {
		const preloadedSkills = Array.from({ length: MAX_PRELOADED_SKILLS + 1 }, (_, index) => `skill-${index}`);

		await expect(caller.create({ name: 'Finance', preloadedSkills })).rejects.toThrow();
		expect(mocks.createUserGroup).not.toHaveBeenCalled();
	});

	it('creates groups with their project sharing permission', async () => {
		await caller.create({ name: 'Client A', projectSharing: 'blocked' });

		expect(mocks.createUserGroup).toHaveBeenCalledWith(
			'project-id',
			'Client A',
			[],
			expect.anything(),
			expect.anything(),
			expect.anything(),
			undefined,
			undefined,
			expect.anything(),
			'blocked',
			EMPTY_MCP_ACCESS,
			false,
			[],
			EMPTY_SKILLS_ACCESS,
			EMPTY_USER_GROUP_COLUMN_POLICIES,
			DEFAULT_GROUP_SHARE_TARGETS,
			false,
			[],
			{},
		);
	});

	it('previews the shares unshared by a project sharing change for admins only', async () => {
		mocks.previewProjectWideShareRevocation.mockResolvedValue({ chatCount: 2, storyCount: 1 });

		await expect(
			caller.previewProjectSharingRevocation({ groupId: 'group-id', projectSharing: 'blocked' }),
		).resolves.toEqual({ chatCount: 2, storyCount: 1 });
		expect(mocks.previewProjectWideShareRevocation).toHaveBeenCalledWith('project-id', 'group-id', 'blocked');

		mocks.role = 'user';
		await expect(
			caller.previewProjectSharingRevocation({ groupId: 'group-id', projectSharing: 'blocked' }),
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
	});

	it('tells members whether they can share with the entire project', async () => {
		mocks.role = 'user';
		mocks.getShareAudience.mockResolvedValue({
			canShareToProject: false,
			memberIds: new Set(['user-id']),
			groupIds: new Set(['client-a']),
		});

		await expect(caller.projectSharingAccess()).resolves.toEqual({ canShareToProject: false });
		expect(mocks.getShareAudience).toHaveBeenCalledWith('project-id', 'user-id');
	});

	it('deletes groups and changes memberships without unlimited entitlement', async () => {
		mocks.hasFeature.mockResolvedValue(false);

		await caller.delete({ groupId: 'group-id' });
		await caller.setMembership({ groupId: 'group-id', userId: 'target-user-id', isMember: true });

		expect(mocks.deleteUserGroup).toHaveBeenCalledWith('project-id', 'group-id');
		expect(mocks.setUserGroupMembership).toHaveBeenCalledWith('project-id', 'group-id', 'target-user-id', true);
		expect(mocks.hasFeature).not.toHaveBeenCalled();
	});

	it('keeps a group that is the only one with access to a team folder', async () => {
		mocks.listFolderNamesOnlyOwnedByGroup.mockResolvedValue(['Board']);

		await expect(caller.delete({ groupId: 'group-id' })).rejects.toMatchObject({
			code: 'BAD_REQUEST',
			message: expect.stringContaining('"Board"'),
		});
		expect(mocks.deleteUserGroup).not.toHaveBeenCalled();
	});

	it.each([
		[
			'update',
			() =>
				caller.update({
					groupId: 'locked-id',
					featureGrants: [],
					toolCallDensityPolicy: DETAILED_DENSITY_POLICY,
				}),
		],
		['delete', () => caller.delete({ groupId: 'locked-id' })],
		[
			'setMembership',
			() =>
				caller.setMembership({
					groupId: 'locked-id',
					userId: 'target-user-id',
					isMember: true,
				}),
		],
		[
			'setMemberships',
			() =>
				caller.setMemberships({
					groupId: 'locked-id',
					userIds: ['target-user-id'],
					isMember: true,
				}),
		],
	])('rejects %s for a suspended group', async (_operation, call) => {
		mocks.assertUserGroupManageable.mockRejectedValueOnce(
			new mocks.UserGroupQueryError('FORBIDDEN', 'Upgrade to Enterprise to reactivate this saved group.'),
		);

		await expect(call()).rejects.toMatchObject({
			code: 'FORBIDDEN',
			message: 'Upgrade to Enterprise to reactivate this saved group.',
		});
		expect(mocks.updateUserGroup).not.toHaveBeenCalled();
		expect(mocks.deleteUserGroup).not.toHaveBeenCalled();
		expect(mocks.setUserGroupMembership).not.toHaveBeenCalled();
		expect(mocks.setUserGroupMemberships).not.toHaveBeenCalled();
	});

	it('changes memberships for several users at once and unshares content no longer allowed', async () => {
		await caller.setMemberships({
			groupId: 'group-id',
			userIds: ['first-user-id', 'second-user-id'],
			isMember: true,
		});

		expect(mocks.setUserGroupMemberships).toHaveBeenCalledWith(
			'project-id',
			'group-id',
			['first-user-id', 'second-user-id'],
			true,
		);
		expect(mocks.invalidateProjectViewerCaches).toHaveBeenCalledWith('project-id');
		expect(mocks.revokeUnauthorizedProjectWideShares).toHaveBeenCalledWith('project-id');
	});

	it('rejects bulk membership changes for non-admins or without users', async () => {
		await expect(caller.setMemberships({ groupId: 'group-id', userIds: [], isMember: true })).rejects.toMatchObject(
			{ code: 'BAD_REQUEST' },
		);

		mocks.role = 'user';
		await expect(
			caller.setMemberships({ groupId: 'group-id', userIds: ['first-user-id'], isMember: true }),
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.setUserGroupMemberships).not.toHaveBeenCalled();
	});

	it('preserves database access when update omits it', async () => {
		await caller.update({
			groupId: 'group-id',
			featureGrants: [],
			toolCallDensityPolicy: DETAILED_DENSITY_POLICY,
		});

		expect(mocks.updateUserGroup).toHaveBeenCalledWith('project-id', 'group-id', {
			name: undefined,
			featureGrants: [],
			toolCallDensityPolicy: DETAILED_DENSITY_POLICY,
		});
	});

	it('returns a fresh admin context catalog', async () => {
		mocks.hasFeature.mockResolvedValue(false);
		mocks.getDatabaseContextCatalog.mockReturnValue({
			syncState: 'ready',
			objects: [{ databaseType: 'postgres', database: 'app', schema: 'public', table: 'users' }],
		});

		await expect(caller.contextCatalog()).resolves.toEqual({
			syncState: 'ready',
			objects: [{ databaseType: 'postgres', database: 'app', schema: 'public', table: 'users' }],
		});
		expect(mocks.getDatabaseContextCatalog).toHaveBeenCalledWith('/project', { fresh: true });
		expect(mocks.hasFeature).not.toHaveBeenCalled();
	});

	it('returns an independent admin docs catalog', async () => {
		mocks.hasFeature.mockResolvedValue(false);
		mocks.getDocsContextCatalog.mockReturnValue({
			syncState: 'ready',
			entries: [{ kind: 'file', path: 'finance/kpis.md' }],
		});

		await expect(caller.docsContextCatalog()).resolves.toEqual({
			syncState: 'ready',
			entries: [{ kind: 'file', path: 'finance/kpis.md' }],
		});
		expect(mocks.getDocsContextCatalog).toHaveBeenCalledWith('/project');
		expect(mocks.hasFeature).not.toHaveBeenCalled();
	});

	it('returns an independent admin project files catalog', async () => {
		mocks.hasFeature.mockResolvedValue(false);
		mocks.getFilesContextCatalog.mockReturnValue({
			syncState: 'ready',
			entries: [{ kind: 'folder', path: 'models' }],
		});

		await expect(caller.filesContextCatalog()).resolves.toEqual({
			syncState: 'ready',
			entries: [{ kind: 'folder', path: 'models' }],
		});
		expect(mocks.getFilesContextCatalog).toHaveBeenCalledWith('/project');
		expect(mocks.hasFeature).not.toHaveBeenCalled();
	});

	it('returns effective access for a project user to admins', async () => {
		await expect(caller.effectiveAccessForUser({ userId: 'target-user-id' })).resolves.toEqual({
			features: {
				storyCreation: true,
				customStoryCreation: false,
				automationCreation: false,
				personalSkills: false,
				sqlEditor: false,
			},
			toolCallDensityPolicy: COMPACT_DENSITY_POLICY,
			canSeeAdvancedSettings: false,
			canUseAdvancedContextExplorer: false,
			databaseAccess: RESTRICTED_DATABASE_ACCESS,
			docsAccess: RESTRICTED_DOCS_ACCESS,
			rowPolicies: [{ version: 1, policies: [] }],
		});
		expect(mocks.getUserRoleInProject).toHaveBeenCalledWith('project-id', 'target-user-id');
		expect(mocks.resolveUserGroupAccess).toHaveBeenCalledWith('project-id', 'target-user-id');
	});

	it('rejects effective access for a user outside the project', async () => {
		mocks.getUserRoleInProject.mockImplementation(async (_projectId, userId) =>
			userId === 'missing-user-id' ? null : mocks.role,
		);

		await expect(caller.effectiveAccessForUser({ userId: 'missing-user-id' })).rejects.toMatchObject({
			code: 'NOT_FOUND',
			message: 'This user does not have access to the project.',
		});
		expect(mocks.resolveUserGroupAccess).not.toHaveBeenCalled();
	});

	it('requires an admin for arbitrary-user effective access', async () => {
		mocks.role = 'user';
		await expect(caller.effectiveAccessForUser({ userId: 'target-user-id' })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});

		mocks.role = 'admin';
		mocks.hasFeature.mockResolvedValue(false);
		await expect(caller.effectiveAccessForUser({ userId: 'target-user-id' })).resolves.toBeDefined();
		expect(mocks.hasFeature).not.toHaveBeenCalled();
	});

	it('returns enforced effective access without unlimited entitlement', async () => {
		mocks.role = 'viewer';
		mocks.hasFeature.mockResolvedValue(false);

		await expect(caller.effectiveAccess()).resolves.toEqual({
			features: {
				storyCreation: true,
				customStoryCreation: false,
				automationCreation: false,
				personalSkills: false,
				sqlEditor: false,
			},
			toolCallDensityPolicy: COMPACT_DENSITY_POLICY,
			canSeeAdvancedSettings: false,
			canUseAdvancedContextExplorer: false,
			databaseAccess: RESTRICTED_DATABASE_ACCESS,
			docsAccess: RESTRICTED_DOCS_ACCESS,
		});
		expect(mocks.resolveUserGroupAccess).toHaveBeenCalledWith('project-id', 'user-id');
		expect(mocks.hasFeature).not.toHaveBeenCalled();
	});
});

describe('user group budget', () => {
	it('saves the budgets of a new group with the group itself', async () => {
		await caller.create({ name: 'Analysts', budgetLimitUsd: 300, sharedBudgetLimitUsd: 2000 });

		expect(mocks.setGroupBudget).toHaveBeenCalledWith('project-id', 'group-id', 300);
		expect(mocks.setGroupSharedBudget).toHaveBeenCalledWith('project-id', 'group-id', 2000);
	});

	it('keeps budgets, team folders and LLM access editable when groups.yaml manages the project', async () => {
		mocks.isGroupsConfigManaged.mockResolvedValue(true);
		mocks.getProjectLlmConfigs.mockResolvedValue([{ id: 'credential-a' }]);
		mocks.listGroupFolderIds.mockResolvedValue(['board', 'finance']);

		await caller.updateLocalSettings({ groupId: 'group-id', budgetLimitUsd: 300, storyFolderIds: ['board'] });
		await caller.updateLlmAccess({ groupId: 'group-id', llmConfigIds: ['credential-a'] });

		expect(mocks.setGroupBudget).toHaveBeenCalledWith('project-id', 'group-id', 300);
		expect(mocks.setGroupTeamFolders).toHaveBeenCalledWith('project-id', 'group-id', ['board'], {
			id: 'user-id',
			isAdmin: true,
		});
		expect(mocks.updateUserGroupLlmAccess).toHaveBeenCalledWith('project-id', 'group-id', ['credential-a'], {});
	});

	it('leaves the group budget untouched when no limit is sent', async () => {
		await caller.update({
			groupId: 'group-id',
			featureGrants: [],
			toolCallDensityPolicy: COMPACT_DENSITY_POLICY,
		});

		expect(mocks.setGroupBudget).not.toHaveBeenCalled();
	});

	it.each(['budgetLimitUsd', 'sharedBudgetLimitUsd'] as const)(
		'rejects a %s without the license before creating the group',
		async (budgetField) => {
			mocks.hasFeature.mockImplementation(async (feature) => feature !== 'user-budget');

			await expect(caller.create({ name: 'Analysts', [budgetField]: 300 })).rejects.toMatchObject({
				code: 'FORBIDDEN',
			});
			expect(mocks.createUserGroup).not.toHaveBeenCalled();
			expect(mocks.setGroupBudget).not.toHaveBeenCalled();
			expect(mocks.setGroupSharedBudget).not.toHaveBeenCalled();
		},
	);
});

function updateWithConditions(conditions: Array<{ column: string; operator: string; value?: string }>) {
	return caller.update({
		groupId: 'group-id',
		featureGrants: [],
		toolCallDensityPolicy: COMPACT_DENSITY_POLICY,
		rowPolicies: {
			version: 1,
			policies: [
				{
					...ORDERS_POLICY_TABLE,
					access: 'predicate',
					mode: 'guided',
					combinator: 'and',
					conditions,
				},
			],
		},
	} as never);
}

function updateWithSql(predicate: string) {
	return caller.update({
		groupId: 'group-id',
		featureGrants: [],
		toolCallDensityPolicy: COMPACT_DENSITY_POLICY,
		rowPolicies: {
			version: 1,
			policies: [
				{
					...ORDERS_POLICY_TABLE,
					access: 'predicate',
					mode: 'sql',
					predicate,
				},
			],
		},
	});
}

function mockOrdersRowSecurity(): void {
	mocks.getProjectRowSecurity.mockResolvedValue({ version: 1, tables: [ORDERS_TABLE] });
}
