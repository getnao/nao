import {
	type DatabaseContextAccess,
	DEFAULT_GROUP_SHARE_TARGETS,
	DEFAULT_TOOL_CALL_DENSITY_POLICY,
	type DocsContextAccess,
	EMPTY_DATABASE_CONTEXT_ACCESS,
	EMPTY_DOCS_CONTEXT_ACCESS,
	EMPTY_FILES_CONTEXT_ACCESS,
	EMPTY_MCP_ACCESS,
	EMPTY_SKILLS_ACCESS,
	EMPTY_USER_GROUP_COLUMN_POLICIES,
	EMPTY_USER_GROUP_ROW_POLICIES,
	type FilesContextAccess,
	filterUserGroupColumnPoliciesByDatabaseContext,
	filterUserGroupRowPoliciesByDatabaseContext,
	type GroupShareTargets,
	isSkillGranted,
	type McpAccess,
	parseStoredProjectColumnSecurity,
	parseStoredProjectRowSecurity,
	parseStoredUserGroupColumnPolicies,
	parseStoredUserGroupConfig,
	parseStoredUserGroupContextAccess,
	parseStoredUserGroupRowPolicies,
	parseStoredUserGroupSsoMappings,
	type ProjectColumnSecurity,
	type ProjectRowSecurity,
	type ProjectSharingPermission,
	resolvePreloadedSkills,
	resolveSemanticLayerModeOverride,
	type SemanticLayerMode,
	serializeProjectColumnSecurity,
	serializeProjectRowSecurity,
	serializeUserGroupColumnPolicies,
	serializeUserGroupConfig,
	serializeUserGroupContextAccess,
	serializeUserGroupRowPolicies,
	serializeUserGroupSsoMappings,
	type SkillsAccess,
	type SsoGroupProvider,
	type StoredProjectRowSecurity,
	type ToolCallDensityPolicy,
	unionDatabaseContextAccess,
	unionFileTreeAccess,
	unionMcpAccess,
	unionSkillsAccess,
	USER_GROUP_FEATURES,
	type UserGroupColumnPolicies,
	type UserGroupFeature,
	type UserGroupRowPolicies,
	type UserGroupSsoMappings,
	withSatisfiedFeatureDependencies,
} from '@nao/shared';
import type { LlmModelIdsByConfig } from '@nao/shared/types';
import { and, asc, count, desc, eq, inArray, isNull, ne } from 'drizzle-orm';

import type { DBUserGroup, NewUserGroup } from '../db/abstractSchema';
import s from '../db/abstractSchema';
import { db, type DBExecutor, type DBTransaction } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';
import * as groupsConfigQueries from './groups-config.queries';
import {
	listUsersWithProjectAccess,
	listUsersWithProjectAccessDetails,
	type UserWithProjectAccessDetails,
} from './project.queries';

const USER_GROUP_NAME_CONFLICT_MESSAGE = 'A user group with this name already exists.';
const USER_GROUP_NAME_UNIQUE_CONSTRAINT = 'user_group_project_name_unique';

export interface UserGroup extends Omit<
	DBUserGroup,
	'columnPolicies' | 'contextGrants' | 'featureGrants' | 'rowPolicies' | 'ssoMappings'
> {
	featureGrants: UserGroupFeature[];
	toolCallDensityPolicy: ToolCallDensityPolicy;
	projectSharing: ProjectSharingPermission;
	shareTargets: GroupShareTargets;
	showAllSettings: boolean;
	advancedContextExplorer: boolean;
	preloadedSkills: string[];
	databaseAccess: DatabaseContextAccess;
	docsAccess: DocsContextAccess;
	filesAccess: FilesContextAccess;
	mcpAccess: McpAccess;
	skillsAccess: SkillsAccess;
	ssoMappings: UserGroupSsoMappings;
	columnPolicies: UserGroupColumnPolicies;
	rowPolicies: UserGroupRowPolicies;
	semanticLayerMode: SemanticLayerMode | null;
}

export interface UserGroupOverview {
	users: UserWithProjectAccessDetails[];
	groups: UserGroup[];
	memberships: Array<{ groupId: string; userId: string }>;
	ssoMemberships: Array<{ groupId: string; userId: string; provider: string }>;
}

export interface EffectiveUserGroupAccess {
	groupNames: string[];
	llmConfigIds: string[];
	llmModelIdsByConfig: LlmModelIdsByConfig;
	features: UserGroupFeature[];
	toolCallDensityPolicy: ToolCallDensityPolicy;
	showAllSettings: boolean;
	advancedContextExplorer: boolean;
	databaseAccess: DatabaseContextAccess;
	docsAccess: DocsContextAccess;
	filesAccess: FilesContextAccess;
	mcpAccess: McpAccess;
	skillsAccess: SkillsAccess;
	columnPolicies: UserGroupColumnPolicies[];
	rowPolicies: UserGroupRowPolicies[];
	preloadedSkills: string[];
	semanticLayerModeOverride: SemanticLayerMode | null;
}

interface UserGroupLlmAccess {
	llmConfigIds: string[];
	llmModelIdsByConfig: LlmModelIdsByConfig;
}

export function mergeUserGroupLlmAccess(
	groups: Array<{ llmConfigIds: string[]; llmModelIdsByConfig: LlmModelIdsByConfig }>,
): UserGroupLlmAccess {
	const llmConfigIds = [...new Set(groups.flatMap((group) => group.llmConfigIds))];
	const unrestrictedConfigIds = new Set<string>();
	const merged: LlmModelIdsByConfig = {};
	for (const group of groups) {
		for (const configId of group.llmConfigIds) {
			if (!Object.hasOwn(group.llmModelIdsByConfig, configId)) {
				unrestrictedConfigIds.add(configId);
				delete merged[configId];
				continue;
			}
			if (!unrestrictedConfigIds.has(configId)) {
				merged[configId] = [...new Set([...(merged[configId] ?? []), ...group.llmModelIdsByConfig[configId]])];
			}
		}
	}
	return {
		llmConfigIds,
		llmModelIdsByConfig: normalizeLlmModelIdsByConfig(llmConfigIds, merged),
	};
}

export class UserGroupQueryError extends Error {
	constructor(
		public readonly code: 'NOT_FOUND' | 'BAD_REQUEST' | 'CONFLICT' | 'FORBIDDEN',
		message: string,
	) {
		super(message);
	}
}

export const getUserGroupOverview = async (projectId: string): Promise<UserGroupOverview> => {
	const [users, groups, manualMemberships, ssoMemberships] = await Promise.all([
		listUsersWithProjectAccessDetails(projectId),
		listUserGroups(projectId),
		listUserGroupMemberships(projectId),
		listUserGroupSsoMemberships(projectId),
	]);
	const defaultGroup = groups.find((group) => group.isDefault);
	const defaultMemberships = defaultGroup ? users.map((user) => ({ groupId: defaultGroup.id, userId: user.id })) : [];
	const effectiveUserIds = new Set(users.map((user) => user.id));
	const effectiveMemberships = deduplicateMemberships([
		...defaultMemberships,
		...manualMemberships,
		...ssoMemberships,
	]).filter(({ userId }) => effectiveUserIds.has(userId));

	return {
		users,
		groups,
		memberships: effectiveMemberships,
		ssoMemberships: ssoMemberships.filter(({ userId }) => effectiveUserIds.has(userId)),
	};
};

export const resolveUserGroupAccess = async (
	projectId: string,
	userId: string,
	activeGroupIds?: ReadonlySet<string>,
	impersonatedGroupIds?: readonly string[] | null,
): Promise<EffectiveUserGroupAccess> => {
	const [groups, memberships] = await Promise.all([
		db.select().from(s.userGroup).where(eq(s.userGroup.projectId, projectId)).execute(),
		impersonatedGroupIds
			? impersonatedGroupIds.map((groupId) => ({ groupId, createdAt: new Date(0) }))
			: db
					.select({ groupId: s.userGroupMember.groupId, createdAt: s.userGroupMember.createdAt })
					.from(s.userGroupMember)
					.innerJoin(s.userGroup, eq(s.userGroup.id, s.userGroupMember.groupId))
					.where(and(eq(s.userGroup.projectId, projectId), eq(s.userGroupMember.userId, userId)))
					.execute(),
	]);
	const membershipDates = new Map<string, Date>();
	for (const membership of memberships) {
		const current = membershipDates.get(membership.groupId);
		if (!current || membership.createdAt > current) {
			membershipDates.set(membership.groupId, membership.createdAt);
		}
	}
	const applicableGroups = groups
		.filter(
			(group) =>
				(activeGroupIds === undefined || activeGroupIds.has(group.id)) &&
				(group.isDefault || membershipDates.has(group.id)),
		)
		.map((group) => ({
			...group,
			membershipCreatedAt: membershipDates.get(group.id) ?? null,
			config: parseStoredUserGroupConfig(group.featureGrants, group.isDefault),
			contextAccess: parseStoredUserGroupContextAccess(group.contextGrants, group.isDefault),
			columnPolicies: parseStoredUserGroupColumnPolicies(group.columnPolicies),
		}));
	const grantedFeatures = new Set(applicableGroups.flatMap((group) => group.config.features));
	const defaultGroup = applicableGroups.find((group) => group.isDefault);
	const newestExplicitGroup = applicableGroups
		.filter(
			(
				group,
			): group is typeof group & {
				membershipCreatedAt: Date;
			} => !group.isDefault && group.membershipCreatedAt !== null,
		)
		.sort(
			(left, right) =>
				right.membershipCreatedAt.getTime() - left.membershipCreatedAt.getTime() ||
				left.id.localeCompare(right.id),
		)[0];
	const densitySource = newestExplicitGroup ?? defaultGroup;
	const skillsAccess = unionSkillsAccess(applicableGroups.map((group) => group.contextAccess.skillsAccess));
	const llmAccess = mergeUserGroupLlmAccess(applicableGroups);

	return {
		groupNames: applicableGroups.map((group) => group.name),
		...llmAccess,
		features: withSatisfiedFeatureDependencies(
			USER_GROUP_FEATURES.filter((feature) => grantedFeatures.has(feature)),
		),
		toolCallDensityPolicy: {
			defaultDensity:
				densitySource?.config.toolCallDensity.defaultDensity ?? DEFAULT_TOOL_CALL_DENSITY_POLICY.defaultDensity,
			canChange: applicableGroups.some((group) => group.config.toolCallDensity.canChange),
		},
		showAllSettings: applicableGroups.some((group) => group.config.showAllSettings),
		advancedContextExplorer: applicableGroups.some((group) => group.config.advancedContextExplorer),
		databaseAccess: unionDatabaseContextAccess(applicableGroups.map((group) => group.contextAccess.databaseAccess)),
		docsAccess: unionFileTreeAccess(applicableGroups.map((group) => group.contextAccess.docsAccess)),
		filesAccess: unionFileTreeAccess(applicableGroups.map((group) => group.contextAccess.filesAccess)),
		mcpAccess: unionMcpAccess(applicableGroups.map((group) => group.contextAccess.mcpAccess)),
		skillsAccess,
		columnPolicies: applicableGroups.map((group) =>
			filterUserGroupColumnPoliciesByDatabaseContext(group.columnPolicies, group.contextAccess.databaseAccess),
		),
		rowPolicies: applicableGroups.map((group) =>
			filterUserGroupRowPoliciesByDatabaseContext(
				parseStoredUserGroupRowPolicies(group.rowPolicies),
				group.contextAccess.databaseAccess,
			),
		),
		preloadedSkills: resolvePreloadedSkills(
			applicableGroups.map(({ isDefault, name, config }) => ({
				isDefault,
				name,
				preloadedSkills: config.preloadedSkills.filter((skill) => isSkillGranted(skillsAccess, skill)),
			})),
		),
		semanticLayerModeOverride: resolveSemanticLayerModeOverride(
			applicableGroups.map((group) => group.config.semanticLayerMode),
		),
	};
};

export const getProjectRowSecurity = async (projectId: string): Promise<ProjectRowSecurity> => {
	const [project] = await db
		.select({ rowSecurity: s.project.rowSecurity })
		.from(s.project)
		.where(eq(s.project.id, projectId))
		.limit(1)
		.execute();
	if (!project) {
		throw new UserGroupQueryError('NOT_FOUND', 'Project not found.');
	}
	return parseStoredProjectRowSecurity(project.rowSecurity);
};

export const updateProjectRowSecurity = async (
	projectId: string,
	rowSecurity: ProjectRowSecurity,
): Promise<ProjectRowSecurity> => {
	const normalized = serializeProjectRowSecurity(rowSecurity);
	if (dbConfig.dialect === Dialect.Postgres) {
		await db.transaction((transaction) => updatePostgresProjectRowSecurity(transaction, projectId, normalized));
	} else {
		db.transaction((transaction) => updateSqliteProjectRowSecurity(transaction, projectId, normalized));
	}
	return normalized;
};

export const getProjectColumnSecurity = async (projectId: string): Promise<ProjectColumnSecurity> => {
	const [project] = await db
		.select({ columnSecurity: s.project.columnSecurity })
		.from(s.project)
		.where(eq(s.project.id, projectId))
		.limit(1)
		.execute();
	if (!project) {
		throw new UserGroupQueryError('NOT_FOUND', 'Project not found.');
	}
	return parseStoredProjectColumnSecurity(project.columnSecurity);
};

export const updateProjectColumnSecurity = async (
	projectId: string,
	columnSecurity: ProjectColumnSecurity,
	expectedCurrent?: ProjectColumnSecurity,
): Promise<ProjectColumnSecurity> => {
	const normalized = serializeProjectColumnSecurity(columnSecurity);
	if (dbConfig.dialect === Dialect.Postgres) {
		await db.transaction((transaction) =>
			updatePostgresProjectColumnSecurity(transaction, projectId, normalized, expectedCurrent),
		);
	} else {
		db.transaction((transaction) =>
			updateSqliteProjectColumnSecurity(transaction, projectId, normalized, expectedCurrent),
		);
	}
	return normalized;
};

export const listUserGroups = async (projectId: string): Promise<UserGroup[]> =>
	db
		.select()
		.from(s.userGroup)
		.where(and(eq(s.userGroup.projectId, projectId), isNull(s.userGroup.archivedAt)))
		.orderBy(desc(s.userGroup.isDefault), asc(s.userGroup.name))
		.execute()
		.then((groups) => groups.map(normalizeUserGroup));

export const countCustomUserGroups = async (projectId: string): Promise<number> => {
	const [result] = await db
		.select({ count: count() })
		.from(s.userGroup)
		.where(
			and(eq(s.userGroup.projectId, projectId), eq(s.userGroup.isDefault, false), isNull(s.userGroup.archivedAt)),
		)
		.execute();
	return result?.count ?? 0;
};

export const createUserGroup = async (
	projectId: string,
	name: string,
	featureGrants: UserGroupFeature[] = [],
	toolCallDensityPolicy: ToolCallDensityPolicy = DEFAULT_TOOL_CALL_DENSITY_POLICY,
	databaseAccess: DatabaseContextAccess = EMPTY_DATABASE_CONTEXT_ACCESS,
	docsAccess: DocsContextAccess = EMPTY_DOCS_CONTEXT_ACCESS,
	ssoMappings?: UserGroupSsoMappings,
	rowPolicies: UserGroupRowPolicies = EMPTY_USER_GROUP_ROW_POLICIES,
	filesAccess: FilesContextAccess = EMPTY_FILES_CONTEXT_ACCESS,
	projectSharing: ProjectSharingPermission = 'inherit',
	mcpAccess: McpAccess = EMPTY_MCP_ACCESS,
	showAllSettings = false,
	preloadedSkills: string[] = [],
	skillsAccess: SkillsAccess = EMPTY_SKILLS_ACCESS,
	columnPolicies: UserGroupColumnPolicies = EMPTY_USER_GROUP_COLUMN_POLICIES,
	shareTargets: GroupShareTargets = DEFAULT_GROUP_SHARE_TARGETS,
	advancedContextExplorer = false,
	llmConfigIds: string[] = [],
	llmModelIdsByConfig: LlmModelIdsByConfig = {},
	rowPoliciesRegistry?: ProjectRowSecurity,
	columnPoliciesRegistry?: ProjectColumnSecurity,
	semanticLayerMode: SemanticLayerMode | null = null,
): Promise<UserGroup> => {
	await assertProjectGroupsUiManaged(projectId);
	const expectedRowPoliciesRegistry =
		rowPolicies.policies.length === 0
			? undefined
			: (rowPoliciesRegistry ?? (await getProjectRowSecurity(projectId)));
	const expectedColumnPoliciesRegistry =
		columnPolicies.policies.length === 0
			? undefined
			: (columnPoliciesRegistry ?? (await getProjectColumnSecurity(projectId)));
	const values = createUserGroupValues(
		projectId,
		name,
		featureGrants,
		toolCallDensityPolicy,
		databaseAccess,
		docsAccess,
		ssoMappings,
		rowPolicies,
		filesAccess,
		projectSharing,
		mcpAccess,
		showAllSettings,
		preloadedSkills,
		skillsAccess,
		columnPolicies,
		shareTargets,
		advancedContextExplorer,
		llmConfigIds,
		llmModelIdsByConfig,
		semanticLayerMode,
	);
	const group = await executeUserGroupNameMutation(async () => {
		if (dbConfig.dialect === Dialect.Sqlite) {
			return db.transaction(
				(transaction) => {
					const currentRegistry = getProjectSecurityForUserGroupUpdateSqlite(transaction, projectId);
					assertExpectedSecurityRegistries(
						expectedRowPoliciesRegistry,
						expectedColumnPoliciesRegistry,
						currentRegistry,
					);
					assertNameAvailableSqlite(transaction, projectId, name);
					return transaction.insert(s.userGroup).values(values).returning().get();
				},
				{ behavior: 'immediate' },
			);
		}

		return db.transaction(async (transaction) => {
			const currentRegistry = await lockProjectSecurityForUserGroupUpdate(transaction, projectId);
			assertExpectedSecurityRegistries(
				expectedRowPoliciesRegistry,
				expectedColumnPoliciesRegistry,
				currentRegistry,
			);
			await assertNameAvailable(transaction, projectId, name);
			const [created] = await transaction.insert(s.userGroup).values(values).returning().execute();
			return created;
		});
	});
	return normalizeUserGroup(group);
};

export const createUserGroupWithinLimit = async (
	limit: number,
	projectId: string,
	name: string,
	featureGrants: UserGroupFeature[] = [],
	toolCallDensityPolicy: ToolCallDensityPolicy = DEFAULT_TOOL_CALL_DENSITY_POLICY,
	databaseAccess: DatabaseContextAccess = EMPTY_DATABASE_CONTEXT_ACCESS,
	docsAccess: DocsContextAccess = EMPTY_DOCS_CONTEXT_ACCESS,
	ssoMappings?: UserGroupSsoMappings,
	rowPolicies: UserGroupRowPolicies = EMPTY_USER_GROUP_ROW_POLICIES,
	filesAccess: FilesContextAccess = EMPTY_FILES_CONTEXT_ACCESS,
	projectSharing: ProjectSharingPermission = 'inherit',
	mcpAccess: McpAccess = EMPTY_MCP_ACCESS,
	showAllSettings = false,
	preloadedSkills: string[] = [],
	skillsAccess: SkillsAccess = EMPTY_SKILLS_ACCESS,
	columnPolicies: UserGroupColumnPolicies = EMPTY_USER_GROUP_COLUMN_POLICIES,
	shareTargets: GroupShareTargets = DEFAULT_GROUP_SHARE_TARGETS,
	advancedContextExplorer = false,
	llmConfigIds: string[] = [],
	llmModelIdsByConfig: LlmModelIdsByConfig = {},
	rowPoliciesRegistry?: ProjectRowSecurity,
	columnPoliciesRegistry?: ProjectColumnSecurity,
	semanticLayerMode: SemanticLayerMode | null = null,
): Promise<UserGroup> => {
	await assertProjectGroupsUiManaged(projectId);
	const expectedRowPoliciesRegistry =
		rowPolicies.policies.length === 0
			? undefined
			: (rowPoliciesRegistry ?? (await getProjectRowSecurity(projectId)));
	const expectedColumnPoliciesRegistry =
		columnPolicies.policies.length === 0
			? undefined
			: (columnPoliciesRegistry ?? (await getProjectColumnSecurity(projectId)));
	const values = createUserGroupValues(
		projectId,
		name,
		featureGrants,
		toolCallDensityPolicy,
		databaseAccess,
		docsAccess,
		ssoMappings,
		rowPolicies,
		filesAccess,
		projectSharing,
		mcpAccess,
		showAllSettings,
		preloadedSkills,
		skillsAccess,
		columnPolicies,
		shareTargets,
		advancedContextExplorer,
		llmConfigIds,
		llmModelIdsByConfig,
		semanticLayerMode,
	);
	const group = await executeUserGroupNameMutation(() => {
		if (dbConfig.dialect === Dialect.Sqlite) {
			return db.transaction(
				(transaction) => {
					const currentRegistry = getProjectSecurityForUserGroupUpdateSqlite(transaction, projectId);
					assertExpectedSecurityRegistries(
						expectedRowPoliciesRegistry,
						expectedColumnPoliciesRegistry,
						currentRegistry,
					);
					assertNameAvailableSqlite(transaction, projectId, name);
					const [{ count: existingCount }] = transaction
						.select({ count: count() })
						.from(s.userGroup)
						.where(and(eq(s.userGroup.projectId, projectId), eq(s.userGroup.isDefault, false)))
						.all();
					assertCustomUserGroupLimit(existingCount, limit);
					return transaction.insert(s.userGroup).values(values).returning().get();
				},
				{ behavior: 'immediate' },
			);
		}

		return db.transaction(async (transaction) => {
			const currentRegistry = await lockProjectSecurityForUserGroupUpdate(transaction, projectId);
			assertExpectedSecurityRegistries(
				expectedRowPoliciesRegistry,
				expectedColumnPoliciesRegistry,
				currentRegistry,
			);
			await assertNameAvailable(transaction, projectId, name);
			const [{ count: existingCount }] = await transaction
				.select({ count: count() })
				.from(s.userGroup)
				.where(and(eq(s.userGroup.projectId, projectId), eq(s.userGroup.isDefault, false)))
				.execute();
			assertCustomUserGroupLimit(existingCount, limit);
			const [created] = await transaction.insert(s.userGroup).values(values).returning().execute();
			return created;
		});
	});
	return normalizeUserGroup(group);
};

export const updateUserGroup = async (
	projectId: string,
	groupId: string,
	data: {
		name?: string;
		featureGrants: UserGroupFeature[];
		toolCallDensityPolicy?: ToolCallDensityPolicy;
		showAllSettings?: boolean;
		advancedContextExplorer?: boolean;
		databaseAccess?: DatabaseContextAccess;
		docsAccess?: DocsContextAccess;
		filesAccess?: FilesContextAccess;
		mcpAccess?: McpAccess;
		skillsAccess?: SkillsAccess;
		ssoMappings?: UserGroupSsoMappings;
		columnPolicies?: UserGroupColumnPolicies;
		columnPoliciesRegistry?: ProjectColumnSecurity;
		rowPolicies?: UserGroupRowPolicies;
		rowPoliciesRegistry?: ProjectRowSecurity;
		projectSharing?: ProjectSharingPermission;
		shareTargets?: GroupShareTargets;
		preloadedSkills?: string[];
		llmConfigIds?: string[];
		llmModelIdsByConfig?: LlmModelIdsByConfig;
		semanticLayerMode?: SemanticLayerMode | null;
	},
): Promise<UserGroup> => {
	await assertProjectGroupsUiManaged(projectId);
	const group = await getUserGroup(projectId, groupId);
	const rowPoliciesRegistry =
		data.rowPolicies !== undefined
			? (data.rowPoliciesRegistry ?? (await getProjectRowSecurity(projectId)))
			: undefined;
	const columnPoliciesRegistry =
		data.columnPolicies !== undefined
			? (data.columnPoliciesRegistry ?? (await getProjectColumnSecurity(projectId)))
			: undefined;
	const currentConfig = parseStoredUserGroupConfig(group.featureGrants, group.isDefault);
	const currentContext = parseStoredUserGroupContextAccess(group.contextGrants, group.isDefault);
	const resultingDatabaseAccess = data.databaseAccess ?? currentContext.databaseAccess;
	const resultingRowPolicies = filterUserGroupRowPoliciesByDatabaseContext(
		data.rowPolicies ?? parseStoredUserGroupRowPolicies(group.rowPolicies),
		resultingDatabaseAccess,
	);
	const resultingColumnPolicies = filterUserGroupColumnPoliciesByDatabaseContext(
		data.columnPolicies ?? parseStoredUserGroupColumnPolicies(group.columnPolicies),
		resultingDatabaseAccess,
	);
	if (group.isDefault && data.name !== undefined && data.name !== group.name) {
		throw new UserGroupQueryError('BAD_REQUEST', 'The All Users group cannot be renamed.');
	}
	if (
		group.isDefault &&
		data.ssoMappings !== undefined &&
		isSsoProvisioningConfigured(serializeUserGroupSsoMappings(data.ssoMappings))
	) {
		throw new UserGroupQueryError('BAD_REQUEST', 'The All Users group cannot be mapped to SSO groups.');
	}
	const serializedSsoMappings =
		data.ssoMappings === undefined ? undefined : serializeUserGroupSsoMappings(data.ssoMappings);
	const updateValues = {
		...(data.name === undefined ? {} : { name: data.name }),
		featureGrants: serializeUserGroupConfig(
			data.featureGrants,
			data.toolCallDensityPolicy ?? currentConfig.toolCallDensity,
			data.projectSharing ?? currentConfig.projectSharing,
			data.showAllSettings ?? currentConfig.showAllSettings,
			data.preloadedSkills ?? currentConfig.preloadedSkills,
			data.shareTargets ?? currentConfig.shareTargets,
			data.advancedContextExplorer ?? currentConfig.advancedContextExplorer,
			data.semanticLayerMode === undefined ? currentConfig.semanticLayerMode : data.semanticLayerMode,
		),
		...(data.databaseAccess === undefined &&
		data.docsAccess === undefined &&
		data.filesAccess === undefined &&
		data.mcpAccess === undefined &&
		data.skillsAccess === undefined
			? {}
			: {
					contextGrants: serializeUserGroupContextAccess({
						databaseAccess: data.databaseAccess ?? currentContext.databaseAccess,
						docsAccess: data.docsAccess ?? currentContext.docsAccess,
						filesAccess: data.filesAccess ?? currentContext.filesAccess,
						mcpAccess: data.mcpAccess ?? currentContext.mcpAccess,
						skillsAccess: data.skillsAccess ?? currentContext.skillsAccess,
					}),
				}),
		...(serializedSsoMappings === undefined ? {} : { ssoMappings: serializedSsoMappings }),
		...(data.llmConfigIds === undefined ? {} : { llmConfigIds: [...new Set(data.llmConfigIds)] }),
		...(data.llmModelIdsByConfig === undefined
			? {}
			: {
					llmModelIdsByConfig: normalizeLlmModelIdsByConfig(
						data.llmConfigIds ?? group.llmConfigIds,
						data.llmModelIdsByConfig,
					),
				}),
		columnPolicies: serializeUserGroupColumnPolicies(resultingColumnPolicies),
		rowPolicies: serializeUserGroupRowPolicies(resultingRowPolicies),
		updatedAt: new Date(),
	};
	const updated = await executeUserGroupNameMutation(() => {
		if (dbConfig.dialect === Dialect.Sqlite) {
			return db.transaction(
				(transaction) => {
					const currentRegistry = getProjectSecurityForUserGroupUpdateSqlite(transaction, projectId);
					assertExpectedSecurityRegistries(rowPoliciesRegistry, columnPoliciesRegistry, currentRegistry);
					const lockedGroup = getUserGroupSqlite(transaction, projectId, groupId);
					const lockedConfig = parseStoredUserGroupConfig(lockedGroup.featureGrants, lockedGroup.isDefault);
					const lockedContext = parseStoredUserGroupContextAccess(
						lockedGroup.contextGrants,
						lockedGroup.isDefault,
					);
					const lockedDatabaseAccess = data.databaseAccess ?? lockedContext.databaseAccess;
					const lockedRowPolicies = filterUserGroupRowPoliciesByDatabaseContext(
						data.rowPolicies ?? parseStoredUserGroupRowPolicies(lockedGroup.rowPolicies),
						lockedDatabaseAccess,
					);
					const lockedColumnPolicies = filterUserGroupColumnPoliciesByDatabaseContext(
						data.columnPolicies ?? parseStoredUserGroupColumnPolicies(lockedGroup.columnPolicies),
						lockedDatabaseAccess,
					);
					if (data.name !== undefined && data.name !== lockedGroup.name) {
						assertNameAvailableSqlite(transaction, projectId, data.name, groupId);
					}
					const stored = transaction
						.update(s.userGroup)
						.set({
							...updateValues,
							featureGrants: serializeUserGroupConfig(
								data.featureGrants,
								data.toolCallDensityPolicy ?? lockedConfig.toolCallDensity,
								data.projectSharing ?? lockedConfig.projectSharing,
								data.showAllSettings ?? lockedConfig.showAllSettings,
								data.preloadedSkills ?? lockedConfig.preloadedSkills,
								data.shareTargets ?? lockedConfig.shareTargets,
								data.advancedContextExplorer ?? lockedConfig.advancedContextExplorer,
								data.semanticLayerMode === undefined
									? lockedConfig.semanticLayerMode
									: data.semanticLayerMode,
							),
							...(data.databaseAccess === undefined &&
							data.docsAccess === undefined &&
							data.filesAccess === undefined &&
							data.mcpAccess === undefined &&
							data.skillsAccess === undefined
								? {}
								: {
										contextGrants: serializeUserGroupContextAccess({
											databaseAccess: data.databaseAccess ?? lockedContext.databaseAccess,
											docsAccess: data.docsAccess ?? lockedContext.docsAccess,
											filesAccess: data.filesAccess ?? lockedContext.filesAccess,
											mcpAccess: data.mcpAccess ?? lockedContext.mcpAccess,
											skillsAccess: data.skillsAccess ?? lockedContext.skillsAccess,
										}),
									}),
							columnPolicies: serializeUserGroupColumnPolicies(lockedColumnPolicies),
							rowPolicies: serializeUserGroupRowPolicies(lockedRowPolicies),
						})
						.where(and(eq(s.userGroup.id, groupId), eq(s.userGroup.projectId, projectId)))
						.returning()
						.get();
					const lockedChangedProviders =
						serializedSsoMappings === undefined
							? []
							: getChangedSsoProviders(lockedGroup.ssoMappings, serializedSsoMappings);
					deleteChangedSsoMembershipsSqlite(transaction, groupId, lockedChangedProviders);
					return stored;
				},
				{ behavior: 'immediate' },
			);
		}

		return db.transaction(async (transaction) => {
			const currentRegistry = await lockProjectSecurityForUserGroupUpdate(transaction, projectId);
			if (rowPoliciesRegistry !== undefined) {
				assertRowPoliciesRegistryCurrent(rowPoliciesRegistry, currentRegistry.rowSecurity);
			}
			if (columnPoliciesRegistry !== undefined) {
				assertColumnPoliciesRegistryCurrent(columnPoliciesRegistry, currentRegistry.columnSecurity);
			}
			const lockedGroup = await getUserGroup(projectId, groupId, transaction);
			const lockedContext = parseStoredUserGroupContextAccess(lockedGroup.contextGrants, lockedGroup.isDefault);
			const lockedDatabaseAccess = data.databaseAccess ?? lockedContext.databaseAccess;
			const lockedRowPolicies = filterUserGroupRowPoliciesByDatabaseContext(
				data.rowPolicies ?? parseStoredUserGroupRowPolicies(lockedGroup.rowPolicies),
				lockedDatabaseAccess,
			);
			const lockedColumnPolicies = filterUserGroupColumnPoliciesByDatabaseContext(
				data.columnPolicies ?? parseStoredUserGroupColumnPolicies(lockedGroup.columnPolicies),
				lockedDatabaseAccess,
			);
			if (data.name !== undefined && data.name !== lockedGroup.name) {
				await assertNameAvailable(transaction, projectId, data.name, groupId);
			}
			const [stored] = await transaction
				.update(s.userGroup)
				.set({
					...updateValues,
					columnPolicies: serializeUserGroupColumnPolicies(lockedColumnPolicies),
					rowPolicies: serializeUserGroupRowPolicies(lockedRowPolicies),
				})
				.where(and(eq(s.userGroup.id, groupId), eq(s.userGroup.projectId, projectId)))
				.returning()
				.execute();
			const lockedChangedProviders =
				serializedSsoMappings === undefined
					? []
					: getChangedSsoProviders(lockedGroup.ssoMappings, serializedSsoMappings);
			await deleteChangedSsoMembershipsPostgres(transaction, groupId, lockedChangedProviders);
			return stored;
		});
	});
	return normalizeUserGroup(updated);
};

export const updateUserGroupLlmAccess = async (
	projectId: string,
	groupId: string,
	llmConfigIds: string[],
	llmModelIdsByConfig: LlmModelIdsByConfig,
): Promise<UserGroup> => {
	const uniqueConfigIds = [...new Set(llmConfigIds)];
	const [updated] = await db
		.update(s.userGroup)
		.set({
			llmConfigIds: uniqueConfigIds,
			llmModelIdsByConfig: normalizeLlmModelIdsByConfig(uniqueConfigIds, llmModelIdsByConfig),
			updatedAt: new Date(),
		})
		.where(and(eq(s.userGroup.id, groupId), eq(s.userGroup.projectId, projectId)))
		.returning()
		.execute();
	if (!updated) {
		throw new UserGroupQueryError('NOT_FOUND', 'User group not found.');
	}
	return normalizeUserGroup(updated);
};

export const deleteUserGroup = async (projectId: string, groupId: string): Promise<void> => {
	await assertProjectGroupsUiManaged(projectId);
	const group = await getUserGroup(projectId, groupId);
	if (group.isDefault) {
		throw new UserGroupQueryError('BAD_REQUEST', 'The All Users group cannot be deleted.');
	}
	await db
		.delete(s.userGroup)
		.where(and(eq(s.userGroup.id, groupId), eq(s.userGroup.projectId, projectId), isNull(s.userGroup.archivedAt)))
		.execute();
};

export const listUserGroupMemberships = async (
	projectId: string,
): Promise<Array<{ groupId: string; userId: string }>> =>
	db
		.select({
			groupId: s.userGroupMember.groupId,
			userId: s.userGroupMember.userId,
		})
		.from(s.userGroupMember)
		.innerJoin(s.userGroup, eq(s.userGroup.id, s.userGroupMember.groupId))
		.where(and(eq(s.userGroup.projectId, projectId), eq(s.userGroupMember.provider, 'manual')))
		.execute();

export const listUserGroupSsoMemberships = async (
	projectId: string,
): Promise<Array<{ groupId: string; userId: string; provider: string }>> =>
	db
		.select({
			groupId: s.userGroupMember.groupId,
			userId: s.userGroupMember.userId,
			provider: s.userGroupMember.provider,
		})
		.from(s.userGroupMember)
		.innerJoin(s.userGroup, eq(s.userGroup.id, s.userGroupMember.groupId))
		.where(and(eq(s.userGroup.projectId, projectId), ne(s.userGroupMember.provider, 'manual')))
		.execute();

export const validateAssignableUserGroupIds = async (projectId: string, groupIds: string[]): Promise<string[]> => {
	const uniqueGroupIds = [...new Set(groupIds)];
	if (uniqueGroupIds.length === 0) {
		return [];
	}

	const groups = await db
		.select({ id: s.userGroup.id, isDefault: s.userGroup.isDefault })
		.from(s.userGroup)
		.where(and(eq(s.userGroup.projectId, projectId), inArray(s.userGroup.id, uniqueGroupIds)))
		.execute();
	const groupsById = new Map(groups.map((group) => [group.id, group]));
	if (uniqueGroupIds.some((groupId) => !groupsById.has(groupId) || groupsById.get(groupId)?.isDefault)) {
		throw new UserGroupQueryError('BAD_REQUEST', 'One or more user groups cannot be assigned to this user.');
	}

	return uniqueGroupIds;
};

export const addUserGroupMemberships = async (
	groupIds: string[],
	userId: string,
	executor: DBExecutor = db,
): Promise<void> => {
	const uniqueGroupIds = [...new Set(groupIds)];
	if (uniqueGroupIds.length === 0) {
		return;
	}
	await executor
		.insert(s.userGroupMember)
		.values(uniqueGroupIds.map((groupId) => ({ groupId, userId, provider: 'manual' as const })))
		.onConflictDoNothing()
		.execute();
};

export const setUserGroupMembership = async (
	projectId: string,
	groupId: string,
	userId: string,
	isMember: boolean,
): Promise<void> => {
	await setUserGroupMemberships(projectId, groupId, [userId], isMember);
};

export const setUserGroupMemberships = async (
	projectId: string,
	groupId: string,
	userIds: string[],
	isMember: boolean,
): Promise<void> => {
	await assertProjectGroupsUiManaged(projectId);
	const uniqueUserIds = [...new Set(userIds)];
	const group = await getUserGroup(projectId, groupId);
	if (group.isDefault) {
		throw new UserGroupQueryError('BAD_REQUEST', 'Membership in All Users cannot be changed.');
	}
	const effectiveUserIds = new Set((await listUsersWithProjectAccess(projectId)).map((user) => user.id));
	if (uniqueUserIds.some((userId) => !effectiveUserIds.has(userId))) {
		throw new UserGroupQueryError(
			'BAD_REQUEST',
			uniqueUserIds.length === 1
				? 'This user does not have access to the project.'
				: 'One or more users do not have access to the project.',
		);
	}
	if (uniqueUserIds.length === 0) {
		return;
	}

	if (isMember) {
		await db
			.insert(s.userGroupMember)
			.values(uniqueUserIds.map((userId) => ({ groupId, userId, provider: 'manual' as const })))
			.onConflictDoNothing()
			.execute();
		return;
	}
	await db
		.delete(s.userGroupMember)
		.where(
			and(
				eq(s.userGroupMember.groupId, groupId),
				inArray(s.userGroupMember.userId, uniqueUserIds),
				eq(s.userGroupMember.provider, 'manual'),
			),
		)
		.execute();
};

const getUserGroup = async (projectId: string, groupId: string, executor: DBExecutor = db): Promise<DBUserGroup> => {
	const [group] = await executor
		.select()
		.from(s.userGroup)
		.where(and(eq(s.userGroup.id, groupId), eq(s.userGroup.projectId, projectId), isNull(s.userGroup.archivedAt)))
		.limit(1)
		.execute();
	if (!group) {
		throw new UserGroupQueryError('NOT_FOUND', 'User group not found.');
	}
	return group;
};

function getUserGroupSqlite(transaction: DBTransaction, projectId: string, groupId: string): DBUserGroup {
	const [group] = transaction
		.select()
		.from(s.userGroup)
		.where(and(eq(s.userGroup.id, groupId), eq(s.userGroup.projectId, projectId), isNull(s.userGroup.archivedAt)))
		.limit(1)
		.all();
	if (!group) {
		throw new UserGroupQueryError('NOT_FOUND', 'User group not found.');
	}
	return group;
}

const assertNameAvailable = async (
	executor: DBExecutor,
	projectId: string,
	name: string,
	excludedGroupId?: string,
): Promise<void> => {
	const groups = await executor
		.select({ id: s.userGroup.id, name: s.userGroup.name })
		.from(s.userGroup)
		.where(eq(s.userGroup.projectId, projectId))
		.execute();
	assertNameAvailableInGroups(groups, name, excludedGroupId);
};

function assertNameAvailableSqlite(
	transaction: DBTransaction,
	projectId: string,
	name: string,
	excludedGroupId?: string,
): void {
	const groups = transaction
		.select({ id: s.userGroup.id, name: s.userGroup.name })
		.from(s.userGroup)
		.where(eq(s.userGroup.projectId, projectId))
		.all();
	assertNameAvailableInGroups(groups, name, excludedGroupId);
}

function assertNameAvailableInGroups(
	groups: Array<{ id: string; name: string }>,
	name: string,
	excludedGroupId?: string,
): void {
	const normalizedName = name.toLowerCase();
	if (groups.some((group) => group.id !== excludedGroupId && group.name.toLowerCase() === normalizedName)) {
		throw new UserGroupQueryError('CONFLICT', USER_GROUP_NAME_CONFLICT_MESSAGE);
	}
}

function createUserGroupValues(
	projectId: string,
	name: string,
	featureGrants: UserGroupFeature[],
	toolCallDensityPolicy: ToolCallDensityPolicy,
	databaseAccess: DatabaseContextAccess,
	docsAccess: DocsContextAccess,
	ssoMappings?: UserGroupSsoMappings,
	rowPolicies: UserGroupRowPolicies = EMPTY_USER_GROUP_ROW_POLICIES,
	filesAccess: FilesContextAccess = EMPTY_FILES_CONTEXT_ACCESS,
	projectSharing: ProjectSharingPermission = 'inherit',
	mcpAccess: McpAccess = EMPTY_MCP_ACCESS,
	showAllSettings = false,
	preloadedSkills: string[] = [],
	skillsAccess: SkillsAccess = EMPTY_SKILLS_ACCESS,
	columnPolicies: UserGroupColumnPolicies = EMPTY_USER_GROUP_COLUMN_POLICIES,
	shareTargets: GroupShareTargets = DEFAULT_GROUP_SHARE_TARGETS,
	advancedContextExplorer = false,
	llmConfigIds: string[] = [],
	llmModelIdsByConfig: LlmModelIdsByConfig = {},
	semanticLayerMode: SemanticLayerMode | null = null,
): NewUserGroup {
	const filteredRowPolicies = filterUserGroupRowPoliciesByDatabaseContext(rowPolicies, databaseAccess);
	const filteredColumnPolicies = filterUserGroupColumnPoliciesByDatabaseContext(columnPolicies, databaseAccess);
	return {
		projectId,
		name,
		featureGrants: serializeUserGroupConfig(
			featureGrants,
			toolCallDensityPolicy,
			projectSharing,
			showAllSettings,
			preloadedSkills,
			shareTargets,
			advancedContextExplorer,
			semanticLayerMode,
		),
		contextGrants: serializeUserGroupContextAccess({
			databaseAccess,
			docsAccess,
			filesAccess,
			mcpAccess,
			skillsAccess,
		}),
		ssoMappings: serializeUserGroupSsoMappings(ssoMappings),
		columnPolicies: serializeUserGroupColumnPolicies(filteredColumnPolicies),
		rowPolicies: serializeUserGroupRowPolicies(filteredRowPolicies),
		llmConfigIds: [...new Set(llmConfigIds)],
		llmModelIdsByConfig: normalizeLlmModelIdsByConfig(llmConfigIds, llmModelIdsByConfig),
		isDefault: false,
	};
}

function assertCustomUserGroupLimit(existingCount: number, limit: number): void {
	if (existingCount >= limit) {
		throw new UserGroupQueryError(
			'FORBIDDEN',
			`Free projects can create up to ${limit} custom user groups. Enterprise enables unlimited groups.`,
		);
	}
}

async function lockProjectSecurityForUserGroupUpdate(
	transaction: DBTransaction,
	projectId: string,
): Promise<{ columnSecurity: ProjectColumnSecurity; rowSecurity: ProjectRowSecurity }> {
	const query = transaction
		.select({
			id: s.project.id,
			columnSecurity: s.project.columnSecurity,
			rowSecurity: s.project.rowSecurity,
		})
		.from(s.project)
		.where(eq(s.project.id, projectId))
		.limit(1);
	const [project] = await (query as typeof query & { for(strength: 'update'): typeof query }).for('update').execute();
	assertProjectExists(project);
	return {
		columnSecurity: parseStoredProjectColumnSecurity(project.columnSecurity),
		rowSecurity: parseStoredProjectRowSecurity(project.rowSecurity),
	};
}

function getProjectSecurityForUserGroupUpdateSqlite(
	transaction: DBTransaction,
	projectId: string,
): { columnSecurity: ProjectColumnSecurity; rowSecurity: ProjectRowSecurity } {
	const [project] = transaction
		.select({
			id: s.project.id,
			columnSecurity: s.project.columnSecurity,
			rowSecurity: s.project.rowSecurity,
		})
		.from(s.project)
		.where(eq(s.project.id, projectId))
		.limit(1)
		.all();
	assertProjectExists(project);
	return {
		columnSecurity: parseStoredProjectColumnSecurity(project.columnSecurity),
		rowSecurity: parseStoredProjectRowSecurity(project.rowSecurity),
	};
}

function assertExpectedSecurityRegistries(
	expectedRowSecurity: ProjectRowSecurity | undefined,
	expectedColumnSecurity: ProjectColumnSecurity | undefined,
	current: { columnSecurity: ProjectColumnSecurity; rowSecurity: ProjectRowSecurity },
): void {
	if (expectedRowSecurity !== undefined) {
		assertRowPoliciesRegistryCurrent(expectedRowSecurity, current.rowSecurity);
	}
	if (expectedColumnSecurity !== undefined) {
		assertColumnPoliciesRegistryCurrent(expectedColumnSecurity, current.columnSecurity);
	}
}

function assertRowPoliciesRegistryCurrent(expected: ProjectRowSecurity, current: ProjectRowSecurity): void {
	if (JSON.stringify(serializeProjectRowSecurity(expected)) !== JSON.stringify(current)) {
		throw new UserGroupQueryError(
			'CONFLICT',
			'Project row security changed while this user group was being updated. Review the current registry and try again.',
		);
	}
}

function assertColumnPoliciesRegistryCurrent(expected: ProjectColumnSecurity, current: ProjectColumnSecurity): void {
	if (JSON.stringify(serializeProjectColumnSecurity(expected)) !== JSON.stringify(current)) {
		throw new UserGroupQueryError(
			'CONFLICT',
			'Project column security changed while this user group was being updated. Review the current registry and try again.',
		);
	}
}

export function getChangedSsoProviders(
	currentMappings: DBUserGroup['ssoMappings'],
	nextMappings: ReturnType<typeof serializeUserGroupSsoMappings>,
): SsoGroupProvider[] {
	const current = parseStoredUserGroupSsoMappings(currentMappings).providers;
	return (['oidc', 'microsoft'] as const).filter(
		(provider) => !haveSameIdentifiers(current[provider], nextMappings.providers[provider]),
	);
}

function haveSameIdentifiers(left: string[], right: string[]): boolean {
	return left.length === right.length && left.every((identifier) => right.includes(identifier));
}

function normalizeLlmModelIdsByConfig(
	llmConfigIds: readonly string[],
	llmModelIdsByConfig: LlmModelIdsByConfig,
): LlmModelIdsByConfig {
	const assignedConfigIds = new Set(llmConfigIds);
	return Object.fromEntries(
		Object.entries(llmModelIdsByConfig)
			.filter(([configId]) => assignedConfigIds.has(configId))
			.map(([configId, modelIds]) => [configId, [...new Set(modelIds)]]),
	);
}

function isSsoProvisioningConfigured(mappings: ReturnType<typeof serializeUserGroupSsoMappings>): boolean {
	return (
		(mappings.defaultProjectRole !== null && mappings.defaultProjectRole !== undefined) ||
		Object.values(mappings.providers).some((identifiers) => identifiers.length > 0)
	);
}

function deleteChangedSsoMembershipsSqlite(
	transaction: DBTransaction,
	groupId: string,
	providers: SsoGroupProvider[],
): void {
	if (providers.length === 0) {
		return;
	}
	transaction
		.delete(s.userGroupMember)
		.where(and(eq(s.userGroupMember.groupId, groupId), inArray(s.userGroupMember.provider, providers)))
		.run();
}

async function deleteChangedSsoMembershipsPostgres(
	transaction: DBTransaction,
	groupId: string,
	providers: SsoGroupProvider[],
): Promise<void> {
	if (providers.length === 0) {
		return;
	}
	await transaction
		.delete(s.userGroupMember)
		.where(and(eq(s.userGroupMember.groupId, groupId), inArray(s.userGroupMember.provider, providers)))
		.execute();
}

const executeUserGroupNameMutation = async <T>(operation: () => Promise<T> | T): Promise<T> => {
	try {
		return await operation();
	} catch (error) {
		if (isUserGroupNameUniqueViolation(error)) {
			throw new UserGroupQueryError('CONFLICT', USER_GROUP_NAME_CONFLICT_MESSAGE);
		}
		throw error;
	}
};

function isUserGroupNameUniqueViolation(error: unknown): boolean {
	const databaseError = error instanceof Error && error.cause ? error.cause : error;
	if (!databaseError || typeof databaseError !== 'object') {
		return false;
	}
	const { code, constraint_name: constraintName, errno, message } = databaseError as Record<string, unknown>;
	return (
		(code === '23505' &&
			typeof constraintName === 'string' &&
			constraintName === USER_GROUP_NAME_UNIQUE_CONSTRAINT) ||
		((code === 'SQLITE_CONSTRAINT_UNIQUE' || errno === 2067) &&
			typeof message === 'string' &&
			message.includes('UNIQUE constraint failed: user_group.project_id, user_group.name'))
	);
}

function normalizeUserGroup(group: DBUserGroup): UserGroup {
	const config = parseStoredUserGroupConfig(group.featureGrants, group.isDefault);
	const contextAccess = parseStoredUserGroupContextAccess(group.contextGrants, group.isDefault);
	return {
		id: group.id,
		projectId: group.projectId,
		name: group.name,
		isDefault: group.isDefault,
		configId: group.configId,
		archivedAt: group.archivedAt,
		memberEmails: group.memberEmails,
		createdAt: group.createdAt,
		updatedAt: group.updatedAt,
		llmConfigIds: group.llmConfigIds,
		llmModelIdsByConfig: group.llmModelIdsByConfig,
		featureGrants: config.features,
		toolCallDensityPolicy: config.toolCallDensity,
		projectSharing: config.projectSharing,
		shareTargets: config.shareTargets,
		showAllSettings: config.showAllSettings,
		advancedContextExplorer: config.advancedContextExplorer,
		preloadedSkills: config.preloadedSkills,
		semanticLayerMode: config.semanticLayerMode,
		databaseAccess: contextAccess.databaseAccess,
		docsAccess: contextAccess.docsAccess,
		filesAccess: contextAccess.filesAccess,
		mcpAccess: contextAccess.mcpAccess,
		skillsAccess: contextAccess.skillsAccess,
		ssoMappings: parseStoredUserGroupSsoMappings(group.ssoMappings),
		columnPolicies: parseStoredUserGroupColumnPolicies(group.columnPolicies),
		rowPolicies: parseStoredUserGroupRowPolicies(group.rowPolicies),
	};
}

function rowSecurityIdentityKey(identity: {
	databaseType: string;
	database: string;
	schema: string;
	table: string;
}): string {
	return [identity.databaseType, identity.database, identity.schema, identity.table].join('\0');
}

async function updatePostgresProjectRowSecurity(
	transaction: DBTransaction,
	projectId: string,
	rowSecurity: ProjectRowSecurity,
): Promise<void> {
	const projectQuery = transaction
		.select({ id: s.project.id, rowSecurity: s.project.rowSecurity })
		.from(s.project)
		.where(eq(s.project.id, projectId))
		.limit(1);
	const [project] = await (projectQuery as typeof projectQuery & { for(strength: 'update'): typeof projectQuery })
		.for('update')
		.execute();
	assertProjectExists(project);
	const groups = await transaction
		.select({ id: s.userGroup.id, rowPolicies: s.userGroup.rowPolicies })
		.from(s.userGroup)
		.where(eq(s.userGroup.projectId, projectId))
		.execute();
	for (const group of groups) {
		const rowPolicies = pruneInvalidRowPolicies(group.rowPolicies, project.rowSecurity, rowSecurity);
		if (rowPolicies) {
			await transaction
				.update(s.userGroup)
				.set({ rowPolicies, updatedAt: new Date() })
				.where(eq(s.userGroup.id, group.id))
				.execute();
		}
	}
	await transaction
		.update(s.project)
		.set({ rowSecurity, updatedAt: new Date() })
		.where(eq(s.project.id, projectId))
		.execute();
}

function updateSqliteProjectRowSecurity(
	transaction: DBExecutor,
	projectId: string,
	rowSecurity: ProjectRowSecurity,
): void {
	const [project] = transaction
		.select({ id: s.project.id, rowSecurity: s.project.rowSecurity })
		.from(s.project)
		.where(eq(s.project.id, projectId))
		.limit(1)
		.all();
	assertProjectExists(project);
	const groups = transaction
		.select({ id: s.userGroup.id, rowPolicies: s.userGroup.rowPolicies })
		.from(s.userGroup)
		.where(eq(s.userGroup.projectId, projectId))
		.all();
	for (const group of groups) {
		const rowPolicies = pruneInvalidRowPolicies(group.rowPolicies, project.rowSecurity, rowSecurity);
		if (rowPolicies) {
			transaction
				.update(s.userGroup)
				.set({ rowPolicies, updatedAt: new Date() })
				.where(eq(s.userGroup.id, group.id))
				.run();
		}
	}
	transaction.update(s.project).set({ rowSecurity, updatedAt: new Date() }).where(eq(s.project.id, projectId)).run();
}

function pruneInvalidRowPolicies(
	storedPolicies: DBUserGroup['rowPolicies'],
	storedProjectRowSecurity: StoredProjectRowSecurity,
	rowSecurity: ProjectRowSecurity,
): UserGroupRowPolicies | null {
	const current = parseStoredUserGroupRowPolicies(storedPolicies);
	const previousTables = new Map(
		parseStoredProjectRowSecurity(storedProjectRowSecurity).tables.map((table) => [
			rowSecurityIdentityKey(table),
			table.constraintColumns,
		]),
	);
	const registeredTables = new Map(
		rowSecurity.tables.map((table) => [rowSecurityIdentityKey(table), table.constraintColumns]),
	);
	const policies = current.policies.filter((policy) => {
		const key = rowSecurityIdentityKey(policy);
		const constraintColumns = registeredTables.get(key);
		if (!constraintColumns) {
			return false;
		}
		const previousConstraintColumns = previousTables.get(key);
		const removedConstraintColumn =
			previousConstraintColumns === undefined ||
			previousConstraintColumns.some((column) => !constraintColumns.includes(column));
		if (policy.access === 'full' || !removedConstraintColumn) {
			return true;
		}
		return policy.mode === 'guided' && policy.conditions.every(({ column }) => constraintColumns.includes(column));
	});
	return policies.length === current.policies.length ? null : serializeUserGroupRowPolicies({ version: 1, policies });
}

async function updatePostgresProjectColumnSecurity(
	transaction: DBTransaction,
	projectId: string,
	columnSecurity: ProjectColumnSecurity,
	expectedCurrent?: ProjectColumnSecurity,
): Promise<void> {
	const projectQuery = transaction
		.select({ id: s.project.id, columnSecurity: s.project.columnSecurity })
		.from(s.project)
		.where(eq(s.project.id, projectId))
		.limit(1);
	const [project] = await (projectQuery as typeof projectQuery & { for(strength: 'update'): typeof projectQuery })
		.for('update')
		.execute();
	assertProjectExists(project);
	assertProjectColumnSecurityCurrent(expectedCurrent, parseStoredProjectColumnSecurity(project.columnSecurity));
	const groups = await transaction
		.select({ id: s.userGroup.id, columnPolicies: s.userGroup.columnPolicies })
		.from(s.userGroup)
		.where(eq(s.userGroup.projectId, projectId))
		.execute();
	for (const group of groups) {
		const columnPolicies = pruneInvalidColumnPolicies(group.columnPolicies, columnSecurity);
		if (columnPolicies) {
			await transaction
				.update(s.userGroup)
				.set({ columnPolicies, updatedAt: new Date() })
				.where(eq(s.userGroup.id, group.id))
				.execute();
		}
	}
	await transaction
		.update(s.project)
		.set({ columnSecurity, updatedAt: new Date() })
		.where(eq(s.project.id, projectId))
		.execute();
}

function updateSqliteProjectColumnSecurity(
	transaction: DBExecutor,
	projectId: string,
	columnSecurity: ProjectColumnSecurity,
	expectedCurrent?: ProjectColumnSecurity,
): void {
	const [project] = transaction
		.select({ id: s.project.id, columnSecurity: s.project.columnSecurity })
		.from(s.project)
		.where(eq(s.project.id, projectId))
		.limit(1)
		.all();
	assertProjectExists(project);
	assertProjectColumnSecurityCurrent(expectedCurrent, parseStoredProjectColumnSecurity(project.columnSecurity));
	const groups = transaction
		.select({ id: s.userGroup.id, columnPolicies: s.userGroup.columnPolicies })
		.from(s.userGroup)
		.where(eq(s.userGroup.projectId, projectId))
		.all();
	for (const group of groups) {
		const columnPolicies = pruneInvalidColumnPolicies(group.columnPolicies, columnSecurity);
		if (columnPolicies) {
			transaction
				.update(s.userGroup)
				.set({ columnPolicies, updatedAt: new Date() })
				.where(eq(s.userGroup.id, group.id))
				.run();
		}
	}
	transaction
		.update(s.project)
		.set({ columnSecurity, updatedAt: new Date() })
		.where(eq(s.project.id, projectId))
		.run();
}

function pruneInvalidColumnPolicies(
	storedPolicies: DBUserGroup['columnPolicies'],
	columnSecurity: ProjectColumnSecurity,
): UserGroupColumnPolicies | null {
	const current = parseStoredUserGroupColumnPolicies(storedPolicies);
	const registeredTables = new Map(
		columnSecurity.tables.map((table) => [columnSecurityIdentityKey(table), new Set(table.restrictedColumns)]),
	);
	const policies = current.policies.flatMap((policy) => {
		const registeredColumns = registeredTables.get(columnSecurityIdentityKey(policy));
		if (!registeredColumns) {
			return [];
		}
		const grantedColumns = policy.grantedColumns.filter((column) => registeredColumns.has(column));
		return grantedColumns.length === 0 ? [] : [{ ...policy, grantedColumns }];
	});
	const normalized = serializeUserGroupColumnPolicies({ version: 1, policies });
	return JSON.stringify(normalized) === JSON.stringify(current) ? null : normalized;
}

function assertProjectColumnSecurityCurrent(
	expected: ProjectColumnSecurity | undefined,
	current: ProjectColumnSecurity,
): void {
	if (
		expected !== undefined &&
		JSON.stringify(serializeProjectColumnSecurity(expected)) !==
			JSON.stringify(serializeProjectColumnSecurity(current))
	) {
		throw new UserGroupQueryError(
			'CONFLICT',
			'Sensitive fields changed while they were being edited. Review the current settings and try again.',
		);
	}
}

function assertProjectExists(project: { id: string } | undefined): asserts project is { id: string } {
	if (!project) {
		throw new UserGroupQueryError('NOT_FOUND', 'Project not found.');
	}
}

function columnSecurityIdentityKey(identity: {
	databaseType: string;
	database: string;
	schema: string;
	table: string;
}): string {
	return [identity.databaseType, identity.database, identity.schema, identity.table].join('\0');
}

function deduplicateMemberships(
	memberships: Array<{ groupId: string; userId: string }>,
): Array<{ groupId: string; userId: string }> {
	return [
		...new Map(memberships.map(({ groupId, userId }) => [`${groupId}:${userId}`, { groupId, userId }])).values(),
	];
}

export async function listUserIdsInGroups(groupIds: string[], executor: DBExecutor = db): Promise<string[]> {
	if (groupIds.length === 0) {
		return [];
	}
	const rows = await selectUserIdsInGroups(groupIds, executor).execute();
	return rows.map((row) => row.userId);
}

export function listUserIdsInGroupsSqlite(groupIds: string[], transaction: DBTransaction): string[] {
	if (groupIds.length === 0) {
		return [];
	}
	return selectUserIdsInGroups(groupIds, transaction)
		.all()
		.map((row) => row.userId);
}

function selectUserIdsInGroups(groupIds: string[], executor: DBExecutor) {
	return executor
		.selectDistinct({ userId: s.userGroupMember.userId })
		.from(s.userGroupMember)
		.where(inArray(s.userGroupMember.groupId, groupIds));
}

export type CustomUserGroupSummary = { id: string; projectId: string; createdAt: Date };

export async function listCustomUserGroupSummaries(projectId: string): Promise<CustomUserGroupSummary[]> {
	return db
		.select({ id: s.userGroup.id, projectId: s.userGroup.projectId, createdAt: s.userGroup.createdAt })
		.from(s.userGroup)
		.where(
			and(eq(s.userGroup.projectId, projectId), eq(s.userGroup.isDefault, false), isNull(s.userGroup.archivedAt)),
		)
		.execute();
}

/** Every custom group of the projects where the user belongs to one, the only kind of group a plan can lock. */
export async function listCustomUserGroupSummariesAroundMember(userId: string): Promise<CustomUserGroupSummary[]> {
	const memberProjectIds = db
		.selectDistinct({ projectId: s.userGroup.projectId })
		.from(s.userGroupMember)
		.innerJoin(s.userGroup, eq(s.userGroup.id, s.userGroupMember.groupId))
		.where(and(eq(s.userGroupMember.userId, userId), eq(s.userGroup.isDefault, false)));
	return db
		.select({ id: s.userGroup.id, projectId: s.userGroup.projectId, createdAt: s.userGroup.createdAt })
		.from(s.userGroup)
		.where(
			and(
				inArray(s.userGroup.projectId, memberProjectIds),
				eq(s.userGroup.isDefault, false),
				isNull(s.userGroup.archivedAt),
			),
		)
		.execute();
}

async function assertProjectGroupsUiManaged(projectId: string): Promise<void> {
	if (await groupsConfigQueries.isGroupsConfigManaged(projectId)) {
		throw new UserGroupQueryError(
			'FORBIDDEN',
			'This project manages user groups in groups.yaml. Edit and deploy that file instead.',
		);
	}
}
