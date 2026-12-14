import fs from 'node:fs';
import path from 'node:path';

import { serializeUserGroupConfig } from '@nao/shared';
import { count, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
	process.env.MODE = 'test';
	process.env.NAO_MODE = 'self-hosted';
});

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const mocks = vi.hoisted(() => ({
	hasFeature: vi.fn(async () => true),
	revokeUnauthorizedProjectWideShares: vi.fn(),
}));

vi.mock('../../src/services/license.service', () => ({
	hasFeature: mocks.hasFeature,
	LICENSE_FEATURES: {
		userGroups: 'user-groups',
		rowLevelSecurity: 'row-level-security',
	},
}));

vi.mock('../../src/services/project-sharing.service', () => ({
	revokeUnauthorizedProjectWideShares: mocks.revokeUnauthorizedProjectWideShares,
}));

vi.mock('../../src/services/warehouse-sql.service', () => ({
	validateWarehouseRowPredicate: vi.fn(),
}));

import { db } from '../../src/db/db';
import {
	activity,
	organization,
	orgMember,
	project,
	projectLlmConfig,
	projectMember,
	user,
	userGroup,
	userGroupMember,
} from '../../src/db/sqlite-schema';
import { __reloadEnvForTesting } from '../../src/env';
import { createProject } from '../../src/queries/project.queries';
import {
	createUserGroup,
	getProjectColumnSecurity,
	getProjectRowSecurity,
	listUserGroups,
	updateUserGroup,
} from '../../src/queries/user-group.queries';
import { parseGroupsConfig } from '../../src/services/groups-config.service';
import {
	applyAllProjectGroupsFiles,
	applyProjectGroupsFile,
	createProjectWithGroupsConfig,
	getGroupsConfigStatus,
	reconcileGroupsMembershipsForUser,
	tryApplyProjectGroupsFile,
	validateNewProjectGroupsFile,
	validateProjectGroupsFile,
} from '../../src/services/groups-config-apply.service';
import { exportGroupsConfig } from '../../src/services/groups-config-export.service';
import { restoreProcessEnvAfterEach } from '../helpers/process-env-snapshot';
import { useTemporaryFolders } from '../helpers/temporary-folders';

const createTemporaryFolder = useTemporaryFolders();
restoreProcessEnvAfterEach({ afterRestore: __reloadEnvForTesting });
const PROJECT_ID = 'groups-config-project';
const USER_ID = 'groups-config-user';
const INVOICES_TABLE = 'database_type: postgres, database: warehouse, schema: finance, table: invoices';

describe('groups config apply', () => {
	let projectPath: string;

	beforeEach(async () => {
		vi.clearAllMocks();
		mocks.hasFeature.mockResolvedValue(true);
		await db.delete(activity);
		await db.delete(project);
		await db.delete(user);
		await db.delete(organization);
		projectPath = createTemporaryFolder('groups-config-');
		await db.insert(organization).values({ id: 'groups-config-org', name: 'Groups Config', slug: 'groups-config' });
		await createProject({
			id: PROJECT_ID,
			orgId: 'groups-config-org',
			name: 'Groups Config',
			type: 'local',
			path: projectPath,
		});
		await db.insert(user).values({ id: USER_ID, name: 'Alice', email: 'alice@example.com' });
		await db.insert(projectMember).values({ projectId: PROJECT_ID, userId: USER_ID, role: 'user' });
	});

	it('adopts an existing UI group, assigns members, and does not reapply an unchanged file', async () => {
		const existingId = 'existing-finance';
		await db.insert(userGroup).values({
			id: existingId,
			projectId: PROJECT_ID,
			name: 'Finance',
			isDefault: false,
		});
		writeGroups(`
groups:
    - id: all_users
    - id: finance
      name: Finance
      list_of_emails: [alice@example.com, pending@example.com]
`);

		expect(await applyProjectGroupsFile(PROJECT_ID, projectPath, USER_ID)).toBe(true);
		expect(await applyProjectGroupsFile(PROJECT_ID, projectPath, USER_ID)).toBe(false);

		const groups = await db.select().from(userGroup).where(eq(userGroup.projectId, PROJECT_ID));
		expect(groups.filter((group) => !group.isDefault)).toEqual([
			expect.objectContaining({
				id: existingId,
				configId: 'finance',
				archivedAt: null,
				memberEmails: ['alice@example.com', 'pending@example.com'],
			}),
		]);
		expect(await db.select().from(userGroupMember)).toEqual([
			expect.objectContaining({ groupId: existingId, userId: USER_ID, provider: 'manual' }),
		]);
		const [{ value: appliedCount }] = await db
			.select({ value: count() })
			.from(activity)
			.where(eq(activity.type, 'user_group.config_applied'));
		expect(appliedCount).toBe(1);
		expect(mocks.revokeUnauthorizedProjectWideShares).toHaveBeenCalledTimes(2);
		await expect(createUserGroup(PROJECT_ID, 'Blocked in code mode')).rejects.toMatchObject({ code: 'FORBIDDEN' });
		const storedFinance = (await listUserGroups(PROJECT_ID)).find((group) => group.id === existingId)!;
		const exportedFinance = parseGroupsConfig(await exportGroupsConfig(PROJECT_ID)).groups[0];
		expect(exportedFinance).toMatchObject({
			name: storedFinance.name,
			memberEmails: storedFinance.memberEmails,
			features: storedFinance.featureGrants,
			databaseAccess: storedFinance.databaseAccess,
			mcpAccess: storedFinance.mcpAccess,
			skillsAccess: storedFinance.skillsAccess,
			rowPolicies: storedFinance.rowPolicies,
			columnPolicies: storedFinance.columnPolicies,
		});

		const pendingUserId = 'pending-user';
		await db.insert(user).values({ id: pendingUserId, name: 'Pending', email: 'pending@example.com' });
		await db.insert(projectMember).values({ projectId: PROJECT_ID, userId: pendingUserId, role: 'user' });
		await reconcileGroupsMembershipsForUser(pendingUserId);
		expect(await db.select().from(userGroupMember).where(eq(userGroupMember.userId, pendingUserId))).toEqual([
			expect.objectContaining({ groupId: existingId, provider: 'manual' }),
		]);

		mocks.hasFeature.mockResolvedValue(false);
		writeGroups(`
groups:
    - id: all_users
    - id: finance
      name: Finance
      list_of_emails: [alice@example.com, pending@example.com, later@example.com]
`);
		await expect(validateProjectGroupsFile(PROJECT_ID, projectPath, true)).resolves.not.toThrow();
		expect(await applyProjectGroupsFile(PROJECT_ID, projectPath, USER_ID)).toBe(true);
	});

	it('exports manual memberships and all files with restricted docs before the project switches to code', async () => {
		const ssoUserId = 'sso-user';
		await db.insert(user).values({ id: ssoUserId, name: 'Bob', email: 'bob@example.com' });
		await db.insert(projectMember).values({ projectId: PROJECT_ID, userId: ssoUserId, role: 'user' });
		await db
			.insert(userGroup)
			.values({ id: 'ui-finance', projectId: PROJECT_ID, name: 'Finance', isDefault: false });
		await db.insert(userGroupMember).values([
			{ groupId: 'ui-finance', userId: USER_ID, provider: 'manual' },
			{ groupId: 'ui-finance', userId: ssoUserId, provider: 'oidc' },
		]);
		const docsAccess = { mode: 'restricted' as const, grants: [{ kind: 'folder' as const, path: 'finance' }] };
		await updateUserGroup(PROJECT_ID, 'ui-finance', {
			featureGrants: [],
			docsAccess,
			filesAccess: { mode: 'all' },
		});

		const exported = parseGroupsConfig(await exportGroupsConfig(PROJECT_ID));

		expect(exported.groups[0]).toMatchObject({
			memberEmails: ['alice@example.com'],
			docsAccess,
			filesAccess: { mode: 'all' },
		});
	});

	it.each([
		['skips projects outside the configured paths', true],
		['applies every project when no path is configured', false],
	])('%s at self-hosted startup', async (_label, configurePath) => {
		delete process.env.NAO_PROJECT_PATHS;
		delete process.env.NAO_DEFAULT_PROJECT_PATH;
		if (configurePath) {
			process.env.NAO_DEFAULT_PROJECT_PATH = projectPath;
			await createProject({
				id: 'stale-project',
				orgId: 'groups-config-org',
				name: 'Stale',
				type: 'local',
				path: createTemporaryFolder('groups-config-stale-'),
			});
			await db
				.update(project)
				.set({ userGroupsConfigAppliedAt: new Date() })
				.where(eq(project.id, 'stale-project'));
		}
		__reloadEnvForTesting();
		writeGroups('groups:\n    - id: all_users\n    - id: finance\n');

		await expect(applyAllProjectGroupsFiles()).resolves.toBeUndefined();
		expect((await listUserGroups(PROJECT_ID)).map((group) => group.configId)).toContain('finance');
	});

	it('skips a managed project whose folder is gone at startup', async () => {
		await db.update(project).set({ userGroupsConfigAppliedAt: new Date() }).where(eq(project.id, PROJECT_ID));
		fs.rmSync(projectPath, { recursive: true, force: true });

		await expect(applyAllProjectGroupsFiles()).resolves.toBeUndefined();
	});

	it('records an invalid file without failing callers that only try to apply it', async () => {
		writeGroups('groups: []\n');

		await expect(tryApplyProjectGroupsFile(PROJECT_ID, projectPath, USER_ID)).resolves.toBeUndefined();
		const [failure] = await db.select().from(activity).where(eq(activity.type, 'user_group.config_failed'));
		expect(failure.errorMessage).toContain('The "all_users" group is required.');
	});

	it.each([
		['still has its file', true, true],
		['no longer has its file', false, false],
	])('reports a past failure of a UI project that %s: %s', async (_label, keepFile, expected) => {
		writeGroups('groups: []\n');
		await tryApplyProjectGroupsFile(PROJECT_ID, projectPath, USER_ID);
		if (!keepFile) {
			fs.rmSync(path.join(projectPath, 'groups.yaml'));
		}

		expect(await getGroupsConfigStatus(PROJECT_ID, projectPath)).toMatchObject({
			mode: 'ui',
			lastAttemptFailed: expected,
		});
	});

	it('rejects a new project with SSO env mappings like an existing one', async () => {
		process.env.OIDC_GROUP_NAO_GROUP_MAPPING = 'finance:*:Finance';
		__reloadEnvForTesting();
		writeGroups('groups:\n    - id: all_users\n');

		await expect(validateNewProjectGroupsFile('groups-config-org', projectPath)).rejects.toThrow(
			'Remove OIDC_GROUP_NAO_GROUP_MAPPING',
		);
	});

	it('keeps a UI group semantic layer mode through export and apply', async () => {
		await db.insert(userGroup).values({
			id: 'existing-finance',
			projectId: PROJECT_ID,
			name: 'Finance',
			isDefault: false,
			featureGrants: serializeUserGroupConfig(
				[],
				{ defaultDensity: 'detailed', canChange: true },
				'inherit',
				false,
				[],
				undefined,
				false,
				'prioritized',
			),
		});
		writeGroups(await exportGroupsConfig(PROJECT_ID));

		await applyProjectGroupsFile(PROJECT_ID, projectPath, USER_ID);

		const finance = (await listUserGroups(PROJECT_ID)).find((group) => group.id === 'existing-finance');
		expect(finance?.semanticLayerMode).toBe('prioritized');
	});

	it('writes the declared protected tables and keeps the last ones when the section is removed', async () => {
		writeInvoicesTable('- region (string)\n- amount (int)\n');
		const groups = `
groups:
    - id: all_users
      access:
          databases: { mode: all }
      policies:
          rows:
              - { ${INVOICES_TABLE}, access: predicate, mode: sql, predicate: WHERE region = 'EMEA' }
          columns:
              - { ${INVOICES_TABLE}, granted_columns: [amount] }
`;
		writeGroups(
			`${groups}protected_tables:\n    rows:\n        - { ${INVOICES_TABLE}, filter_columns: [region] }\n    columns:\n        - { ${INVOICES_TABLE}, hidden_columns: [amount] }\n`,
		);

		await applyProjectGroupsFile(PROJECT_ID, projectPath, USER_ID);

		const identity = { databaseType: 'postgres', database: 'warehouse', schema: 'finance', table: 'invoices' };
		const declared = {
			columnSecurity: { version: 1, tables: [{ ...identity, restrictedColumns: ['amount'] }] },
			rowSecurity: { version: 1, tables: [{ ...identity, constraintColumns: ['region'] }] },
		};
		expect(await getProjectColumnSecurity(PROJECT_ID)).toEqual(declared.columnSecurity);
		expect(await getProjectRowSecurity(PROJECT_ID)).toEqual(declared.rowSecurity);
		expect(parseGroupsConfig(await exportGroupsConfig(PROJECT_ID)).protectedTables).toEqual(declared);

		writeGroups(groups);
		expect(await applyProjectGroupsFile(PROJECT_ID, projectPath, USER_ID)).toBe(true);

		expect(await getProjectColumnSecurity(PROJECT_ID)).toEqual(declared.columnSecurity);
		expect(await getProjectRowSecurity(PROJECT_ID)).toEqual(declared.rowSecurity);
	});

	it.each([
		['accepts policies on a new project that declares their tables', true],
		['rejects policies on a new project that does not', false],
	])('%s', async (_label, declareTables) => {
		writeInvoicesTable('- region (string)\n');
		writeGroups(`
groups:
    - id: all_users
      policies:
          rows:
              - { ${INVOICES_TABLE}, access: full }
${declareTables ? `protected_tables:\n    rows:\n        - { ${INVOICES_TABLE}, filter_columns: [region] }\n` : ''}`);

		const validation = validateNewProjectGroupsFile('groups-config-org', projectPath);

		await (declareTables
			? expect(validation).resolves.toMatchObject({ protectedTables: expect.anything() })
			: expect(validation).rejects.toThrow('Add it to protected_tables.rows'));
	});

	it('archives unlisted groups and reactivates the same row when its id returns', async () => {
		const existingId = 'existing-finance';
		await db.insert(userGroup).values({
			id: existingId,
			projectId: PROJECT_ID,
			name: 'Finance',
			isDefault: false,
		});
		writeGroups('groups:\n    - id: all_users\n');
		await applyProjectGroupsFile(PROJECT_ID, projectPath, USER_ID);
		expect((await db.select().from(userGroup).where(eq(userGroup.id, existingId)))[0].archivedAt).not.toBeNull();

		writeGroups('groups:\n    - id: all_users\n    - id: finance\n      name: Finance\n');
		await applyProjectGroupsFile(PROJECT_ID, projectPath, USER_ID);
		expect(await db.select().from(userGroup).where(eq(userGroup.id, existingId))).toEqual([
			expect.objectContaining({ id: existingId, name: 'Finance', archivedAt: null }),
		]);
	});

	it('creates a new project with its configured groups and environment LLM credentials', async () => {
		process.env.OPENAI_API_KEY = 'sk-test';
		const newProjectId = 'new-groups-config-project';
		await db.insert(orgMember).values({ orgId: 'groups-config-org', userId: USER_ID, role: 'user' });
		const created = await createProjectWithGroupsConfig(
			{
				id: newProjectId,
				orgId: 'groups-config-org',
				name: 'New Groups Config',
				type: 'local',
				path: path.join(projectPath, 'new-project'),
			},
			parseGroupsConfig(`
groups:
    - id: all_users
    - id: finance
      name: Finance
      list_of_emails: [alice@example.com, pending@example.com]
`),
			USER_ID,
		);

		expect(created.id).toBe(newProjectId);
		const groups = await db.select().from(userGroup).where(eq(userGroup.projectId, newProjectId));
		expect(groups).toEqual([
			expect.objectContaining({ isDefault: true, configId: 'all_users' }),
			expect.objectContaining({
				isDefault: false,
				configId: 'finance',
				memberEmails: ['alice@example.com', 'pending@example.com'],
			}),
		]);
		expect(await db.select().from(userGroupMember).where(eq(userGroupMember.groupId, groups[1].id))).toEqual([
			expect.objectContaining({ userId: USER_ID, provider: 'manual' }),
		]);
		expect(await db.select().from(activity).where(eq(activity.projectId, newProjectId))).toEqual([
			expect.objectContaining({ type: 'user_group.config_applied', status: 'completed' }),
		]);
		expect(await db.select().from(projectLlmConfig).where(eq(projectLlmConfig.projectId, newProjectId))).toEqual(
			expect.arrayContaining([expect.objectContaining({ provider: 'openai', credentialSource: 'env' })]),
		);
	});

	function writeGroups(source: string): void {
		fs.writeFileSync(path.join(projectPath, 'groups.yaml'), source);
	}

	function writeInvoicesTable(columnsFile: string): void {
		const tableFolder = path.join(
			projectPath,
			'databases/type=postgres/database=warehouse/schema=finance/table=invoices',
		);
		fs.mkdirSync(tableFolder, { recursive: true });
		fs.writeFileSync(path.join(tableFolder, 'columns.md'), columnsFile);
	}
});
