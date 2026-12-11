import {
	ALL_DATABASE_CONTEXT_ACCESS,
	ALL_DOCS_CONTEXT_ACCESS,
	ALL_FILES_CONTEXT_ACCESS,
	ALL_MCP_ACCESS,
	ALL_SKILLS_ACCESS,
	type CustomBoundarySet,
	DEFAULT_TOOL_CALL_DENSITY_POLICY,
	DEFAULT_USER_GROUP_FEATURES,
	DEFAULT_USER_GROUP_NAME,
	type DefaultModelSettings,
	type MapSettings,
	serializeUserGroupConfig,
	serializeUserGroupContextAccess,
	SYSTEM_EXAMPLE_PROJECT_ID,
} from '@nao/shared';
import { DEFAULT_DATE_FORMAT_SETTINGS, type DisplaySettings } from '@nao/shared/date';
import type { SidebarMenu } from '@nao/shared/sidebar-menu';
import type { LlmAccessMode, UpdatedAtFilter, UserRole } from '@nao/shared/types';
import {
	and,
	asc,
	desc,
	eq,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	lte,
	ne,
	notExists,
	or,
	type SQL,
	sql,
} from 'drizzle-orm';

import type { AgentSettings, DBProject, DBProjectMember, NewProject, NewProjectMember } from '../db/abstractSchema';
import s from '../db/abstractSchema';
import { db, type DBExecutor, type DBTransaction, type Lockable } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';
import { env, isCloud } from '../env';
import { getActiveProjectPaths, isSelfHostedMultiProjectEnabled } from '../services/multi-project.service';
import type { ListProjectChatsResponse, ProjectChatsFacetKey, UserWithRole } from '../types/project';
import { HandlerError } from '../utils/error';
import { toContainsLikePattern } from '../utils/like-pattern';
import { isOpenProject } from '../utils/open-projects';
import { getDefaultProjectPath } from '../utils/project-paths';
import { createCostLookup, TOTAL_COST_EXPR } from './usage.queries';
import { userHasPassword, userMemberStatus } from './user.queries';
import { getImpersonatedGroupIds } from './user-group-impersonation.queries';

export interface UserProjectWithRole {
	project: DBProject;
	userRole: UserRole;
}

export type ProjectAccessSource = 'project' | 'organization' | 'both';

export interface UserWithProjectAccessDetails extends UserWithRole {
	source: ProjectAccessSource;
	hasPassword: boolean;
}

export const getProjectByPath = async (path: string): Promise<DBProject | null> => {
	const [project] = await db.select().from(s.project).where(eq(s.project.path, path)).execute();
	return project ?? null;
};

export const getProjectById = async (id: string): Promise<DBProject | null> => {
	const [project] = await db.select().from(s.project).where(eq(s.project.id, id)).execute();
	return project ?? null;
};

export const listProjectIds = async (): Promise<string[]> => {
	const projects = await db.select({ id: s.project.id }).from(s.project).execute();
	return projects.map((project) => project.id);
};

export const getProjectByOrgAndName = async (orgId: string, name: string): Promise<DBProject | null> => {
	const [project] = await db
		.select()
		.from(s.project)
		.where(and(eq(s.project.orgId, orgId), eq(s.project.name, name)))
		.execute();
	return project ?? null;
};

export const organizationHasProjects = async (orgId: string): Promise<boolean> => {
	const [project] = await db
		.select({ id: s.project.id })
		.from(s.project)
		.where(eq(s.project.orgId, orgId))
		.limit(1)
		.execute();
	return Boolean(project);
};

/**
 * Renames the project unless another project of its organization already uses the name.
 * On Postgres the organization row lock serializes concurrent renames; on SQLite the
 * conditional update is atomic on its own.
 */
export const renameProject = async (projectId: string, orgId: string | null, name: string): Promise<boolean> =>
	dbConfig.dialect === Dialect.Postgres
		? db.transaction((tx) => renameProjectIfNameAvailable(tx, projectId, orgId, name))
		: renameProjectIfNameAvailable(db, projectId, orgId, name);

export const touchProjectUpdatedAt = async (projectId: string): Promise<void> => {
	await db.update(s.project).set({ updatedAt: new Date() }).where(eq(s.project.id, projectId)).execute();
};

export const recordProjectDeployment = async (projectId: string, deployedAt: Date): Promise<void> => {
	await db.update(s.project).set({ deployedAt }).where(eq(s.project.id, projectId)).execute();
};

export const getProjectMemoryEnabled = async (projectId: string): Promise<boolean> => {
	const [project] = await db
		.select({ agentSettings: s.project.agentSettings })
		.from(s.project)
		.where(eq(s.project.id, projectId))
		.execute();
	return project?.agentSettings?.memoryEnabled ?? true;
};

export const setProjectMemoryEnabled = async (projectId: string, memoryEnabled: boolean): Promise<void> => {
	await updateAgentSettings(projectId, { memoryEnabled });
};

export const createProject = async (project: NewProject, transaction?: DBTransaction): Promise<DBProject> => {
	if (isCloud && !project.orgId) {
		throw new Error('Cloud projects must belong to an organization.');
	}
	return transaction
		? createProjectWithDefaultGroup(project, transaction)
		: db.transaction((tx) => createProjectWithDefaultGroup(project, tx));
};

export const deleteProject = async (projectId: string): Promise<void> => {
	await db.delete(s.project).where(eq(s.project.id, projectId)).execute();
};

export const updateProjectDeactivatedAt = async (projectId: string, deactivatedAt: Date | null): Promise<void> => {
	await db.update(s.project).set({ deactivatedAt }).where(eq(s.project.id, projectId)).execute();
};

/** A cloud project is deactivated from the backoffice, on its own or through its organization. */
export const isProjectDeactivated = async (projectId: string): Promise<boolean> => {
	if (env.NAO_MODE !== 'cloud') {
		return false;
	}
	const [project] = await db
		.select({ id: s.project.id })
		.from(s.project)
		.leftJoin(s.organization, eq(s.organization.id, s.project.orgId))
		.where(
			and(
				eq(s.project.id, projectId),
				or(isNotNull(s.project.deactivatedAt), isNotNull(s.organization.deactivatedAt)),
			),
		)
		.limit(1)
		.execute();
	return Boolean(project);
};

export const getProjectMember = async (projectId: string, userId: string): Promise<DBProjectMember | null> => {
	const [member] = await db
		.select()
		.from(s.projectMember)
		.where(and(eq(s.projectMember.projectId, projectId), eq(s.projectMember.userId, userId)))
		.execute();
	return member ?? null;
};

export const addProjectMember = async (
	member: NewProjectMember,
	executor: DBExecutor = db,
): Promise<DBProjectMember> => {
	const [created] = await executor.insert(s.projectMember).values(member).returning().execute();
	return created;
};

export const removeProjectMember = async (projectId: string, userId: string): Promise<void> => {
	await db
		.delete(s.projectMember)
		.where(and(eq(s.projectMember.projectId, projectId), eq(s.projectMember.userId, userId)))
		.execute();
};

export const updateProjectMemberRole = async (projectId: string, userId: string, newRole: UserRole): Promise<void> => {
	await db
		.update(s.projectMember)
		.set({ role: newRole })
		.where(and(eq(s.projectMember.projectId, projectId), eq(s.projectMember.userId, userId)))
		.execute();
};

export const listProjectMembershipsForUser = async (
	userId: string,
): Promise<Array<{ projectId: string; projectPath: string | null; role: UserRole }>> => {
	return db
		.select({
			projectId: s.projectMember.projectId,
			projectPath: s.project.path,
			role: s.projectMember.role,
		})
		.from(s.projectMember)
		.innerJoin(s.project, eq(s.project.id, s.projectMember.projectId))
		.where(eq(s.projectMember.userId, userId))
		.execute();
};

/** `includeInactive` also returns deactivated projects and self-hosted ones the instance no longer serves, for cleanups. */
export type ListUserProjectsOptions = { includeInactive?: boolean };

export const listUserProjectsWithRoles = async (
	userId: string,
	{ includeInactive = false }: ListUserProjectsOptions = {},
): Promise<UserProjectWithRole[]> => {
	const results = await db
		.select({
			project: s.project,
			userRole: sql<UserRole>`coalesce(${s.projectMember.role}, ${s.orgMember.role}, 'viewer')`,
		})
		.from(s.project)
		.leftJoin(s.projectMember, and(eq(s.projectMember.projectId, s.project.id), eq(s.projectMember.userId, userId)))
		.leftJoin(s.orgMember, and(eq(s.orgMember.orgId, s.project.orgId), eq(s.orgMember.userId, userId)))
		.where(
			and(
				ne(s.project.id, SYSTEM_EXAMPLE_PROJECT_ID),
				or(eq(s.projectMember.userId, userId), eq(s.orgMember.userId, userId)),
				includeInactive ? undefined : await activeProjectsFilter(),
			),
		)
		.orderBy(asc(s.project.name))
		.execute();
	return results;
};

async function activeProjectsFilter(): Promise<SQL | undefined> {
	return and(notDeactivatedProjectsFilter(), await selfHostedServedProjectsFilter());
}

function notDeactivatedProjectsFilter(): SQL | undefined {
	return and(
		isNull(s.project.deactivatedAt),
		notExists(
			db
				.select({ id: s.organization.id })
				.from(s.organization)
				.where(and(eq(s.organization.id, s.project.orgId), isNotNull(s.organization.deactivatedAt))),
		),
	);
}

/**
 * Self-hosted instances only list the projects they currently serve, so projects whose path was
 * removed, or that a lapsed multi-project license no longer covers, stay hidden.
 */
async function selfHostedServedProjectsFilter(): Promise<SQL | undefined> {
	if (isCloud) {
		return undefined;
	}
	const activeProjectPaths = await getActiveProjectPaths();
	return activeProjectPaths.length > 0 ? inArray(s.project.path, activeProjectPaths) : undefined;
}

export const listUserProjects = async (userId: string, options?: ListUserProjectsOptions): Promise<DBProject[]> => {
	const results = await listUserProjectsWithRoles(userId, options);
	return results.map((r) => r.project);
};

/** An admin impersonating user groups acts as a regular member until they stop. */
export const getUserRoleInProject = async (projectId: string, userId: string): Promise<UserRole | null> => {
	const role = await getActualUserRoleInProject(projectId, userId);
	if (role === 'admin' && (await getImpersonatedGroupIds(projectId, userId))) {
		return 'user';
	}
	return role;
};

export const getActualUserRoleInProject = async (projectId: string, userId: string): Promise<UserRole | null> => {
	const [row] = await db
		.select({
			projectDeactivatedAt: s.project.deactivatedAt,
			orgDeactivatedAt: s.organization.deactivatedAt,
			projectRole: s.projectMember.role,
			orgRole: s.orgMember.role,
		})
		.from(s.project)
		.leftJoin(s.organization, eq(s.organization.id, s.project.orgId))
		.leftJoin(s.projectMember, and(eq(s.projectMember.projectId, s.project.id), eq(s.projectMember.userId, userId)))
		.leftJoin(s.orgMember, and(eq(s.orgMember.orgId, s.project.orgId), eq(s.orgMember.userId, userId)))
		.where(eq(s.project.id, projectId))
		.limit(1)
		.execute();

	if (!row) {
		return isOpenProject(projectId) ? 'viewer' : null;
	}
	if (env.NAO_MODE === 'cloud' && (row.projectDeactivatedAt || row.orgDeactivatedAt)) {
		return null;
	}
	if (row.projectRole) {
		return row.projectRole;
	}
	if (isOpenProject(projectId)) {
		return 'viewer';
	}
	return row.orgRole ?? null;
};

export const listProjectMembersWithRoles = async (projectId: string): Promise<UserWithRole[]> => {
	const results = await db
		.select({
			id: s.user.id,
			name: s.user.name,
			email: s.user.email,
			role: s.projectMember.role,
			status: userMemberStatus,
		})
		.from(s.user)
		.innerJoin(s.projectMember, eq(s.projectMember.userId, s.user.id))
		.where(eq(s.projectMember.projectId, projectId))
		.execute();

	return results;
};

export const listUsersWithProjectAccess = async (projectId: string): Promise<UserWithRole[]> => {
	const project = await getProjectById(projectId);
	const results = await db
		.select({
			id: s.user.id,
			name: s.user.name,
			email: s.user.email,
			role: sql<UserRole>`coalesce(${s.projectMember.role}, ${s.orgMember.role})`,
			status: userMemberStatus,
		})
		.from(s.user)
		.leftJoin(s.projectMember, and(eq(s.projectMember.userId, s.user.id), eq(s.projectMember.projectId, projectId)))
		.leftJoin(s.orgMember, and(eq(s.orgMember.userId, s.user.id), eq(s.orgMember.orgId, project?.orgId ?? '')))
		.where(or(isNotNull(s.projectMember.userId), isNotNull(s.orgMember.userId)))
		.execute();

	return results;
};

export const listUsersWithProjectAccessDetails = async (projectId: string): Promise<UserWithProjectAccessDetails[]> => {
	const project = await getProjectById(projectId);
	const results = await db
		.select({
			id: s.user.id,
			name: s.user.name,
			email: s.user.email,
			role: sql<UserRole>`coalesce(${s.projectMember.role}, ${s.orgMember.role})`,
			status: userMemberStatus,
			source: sql<ProjectAccessSource>`case
				when ${s.projectMember.userId} is not null and ${s.orgMember.userId} is not null then 'both'
				when ${s.projectMember.userId} is not null then 'project'
				else 'organization'
			end`,
			hasPassword: userHasPassword,
		})
		.from(s.user)
		.leftJoin(s.projectMember, and(eq(s.projectMember.userId, s.user.id), eq(s.projectMember.projectId, projectId)))
		.leftJoin(s.orgMember, and(eq(s.orgMember.userId, s.user.id), eq(s.orgMember.orgId, project?.orgId ?? '')))
		.where(or(isNotNull(s.projectMember.userId), isNotNull(s.orgMember.userId)))
		.execute();

	return results;
};

export const listProjectFolders = async ({ servedOnly = false } = {}): Promise<{ id: string; path: string }[]> => {
	const projects = await db
		.select({ id: s.project.id, path: s.project.path })
		.from(s.project)
		.where(
			and(
				isNotNull(s.project.path),
				notDeactivatedProjectsFilter(),
				servedOnly ? await selfHostedServedProjectsFilter() : undefined,
			),
		)
		.execute();
	return projects.flatMap(({ id, path }) => (path ? [{ id, path }] : []));
};

/** The folders of the projects still in service: background jobs leave deactivated projects untouched. */
export const listActiveProjectFolders = async (): Promise<{ id: string; path: string }[]> => {
	return listProjectFolders();
};

export const getDefaultProject = async (): Promise<DBProject | null> => {
	const projectPath = getDefaultProjectPath();
	if (projectPath) {
		return getProjectByPath(projectPath);
	}

	const [project] = await db.select().from(s.project).limit(1).execute();
	return project ?? null;
};

/**
 * Resolves the user's selected project and effective role (including deactivation checks and self-hosted admin
 * group impersonation) in a single targeted query when `selectedProjectId` is supplied, falling back to listing
 * accessible projects only when no project is selected or the selected one is inaccessible.
 */
export const getProjectWithRoleForUser = async (
	userId: string,
	selectedProjectId?: string | null,
	{ fallbackWhenInaccessible = true }: { fallbackWhenInaccessible?: boolean } = {},
): Promise<UserProjectWithRole | null> => {
	if (isCloud || (await isSelfHostedMultiProjectEnabled())) {
		if (selectedProjectId) {
			if (selectedProjectId !== SYSTEM_EXAMPLE_PROJECT_ID) {
				const selected = await getAccessibleProjectWithRoleById(userId, selectedProjectId);
				if (selected || !fallbackWhenInaccessible) {
					return selected;
				}
			} else if (!fallbackWhenInaccessible) {
				return null;
			}
		}
		const projects = await listUserProjectsWithRoles(userId);
		const chosen = projects.find((entry) => entry.project.path === getDefaultProjectPath()) ?? projects[0] ?? null;
		if (!chosen) {
			return null;
		}
		if (!isCloud && chosen.userRole === 'admin' && (await getImpersonatedGroupIds(chosen.project.id, userId))) {
			return { project: chosen.project, userRole: 'user' };
		}
		return chosen;
	}

	return getDefaultProjectWithRoleForUser(userId);
};

/**
 * A selected project the user cannot access is swapped for their default one, so a stale selection still
 * loads the app. A write must not follow that swap: `fallbackWhenInaccessible: false` answers null instead.
 */
export const getProjectByUserId = async (
	userId: string,
	selectedProjectId?: string | null,
	options: { fallbackWhenInaccessible?: boolean } = {},
): Promise<DBProject | null> => {
	const result = await getProjectWithRoleForUser(userId, selectedProjectId, options);
	return result?.project ?? null;
};

async function getAccessibleProjectWithRoleById(
	userId: string,
	projectId: string,
): Promise<UserProjectWithRole | null> {
	const servedFilter = await selfHostedServedProjectsFilter();
	const base = db
		.select({
			project: s.project,
			projectRole: s.projectMember.role,
			orgRole: s.orgMember.role,
			impersonatedGroupIds: isCloud ? sql<string[] | null>`null` : s.userGroupImpersonation.groupIds,
		})
		.from(s.project)
		.leftJoin(s.organization, eq(s.organization.id, s.project.orgId))
		.leftJoin(s.projectMember, and(eq(s.projectMember.projectId, s.project.id), eq(s.projectMember.userId, userId)))
		.leftJoin(s.orgMember, and(eq(s.orgMember.orgId, s.project.orgId), eq(s.orgMember.userId, userId)));

	const query = isCloud
		? base
		: base.leftJoin(
				s.userGroupImpersonation,
				and(eq(s.userGroupImpersonation.projectId, s.project.id), eq(s.userGroupImpersonation.userId, userId)),
			);

	const [row] = await query
		.where(
			and(
				eq(s.project.id, projectId),
				ne(s.project.id, SYSTEM_EXAMPLE_PROJECT_ID),
				isNull(s.project.deactivatedAt),
				isNull(s.organization.deactivatedAt),
				or(isNotNull(s.projectMember.userId), isNotNull(s.orgMember.userId)),
				servedFilter,
			),
		)
		.limit(1)
		.execute();

	if (!row) {
		return null;
	}
	const rawRole: UserRole = row.projectRole ?? row.orgRole ?? 'viewer';
	const userRole: UserRole = !isCloud && rawRole === 'admin' && row.impersonatedGroupIds ? 'user' : rawRole;
	return { project: row.project, userRole };
}

async function getDefaultProjectWithRoleForUser(userId: string): Promise<UserProjectWithRole | null> {
	const projectPath = getDefaultProjectPath();
	const [row] = await db
		.select({
			project: s.project,
			projectRole: s.projectMember.role,
			orgRole: s.orgMember.role,
			orgDeactivatedAt: s.organization.deactivatedAt,
			impersonatedGroupIds: s.userGroupImpersonation.groupIds,
		})
		.from(s.project)
		.leftJoin(s.organization, eq(s.organization.id, s.project.orgId))
		.leftJoin(s.projectMember, and(eq(s.projectMember.projectId, s.project.id), eq(s.projectMember.userId, userId)))
		.leftJoin(s.orgMember, and(eq(s.orgMember.orgId, s.project.orgId), eq(s.orgMember.userId, userId)))
		.leftJoin(
			s.userGroupImpersonation,
			and(eq(s.userGroupImpersonation.projectId, s.project.id), eq(s.userGroupImpersonation.userId, userId)),
		)
		.where(projectPath ? eq(s.project.path, projectPath) : undefined)
		.limit(1)
		.execute();

	if (!row) {
		return null;
	}
	if (env.NAO_MODE === 'cloud' && (row.project.deactivatedAt || row.orgDeactivatedAt)) {
		return null;
	}
	const rawRole: UserRole | null =
		row.projectRole ?? (isOpenProject(row.project.id) ? 'viewer' : (row.orgRole ?? null));
	if (!rawRole) {
		return null;
	}
	const userRole: UserRole = rawRole === 'admin' && row.impersonatedGroupIds ? 'user' : rawRole;
	return { project: row.project, userRole };
}

export const checkProjectHasMoreThanOneAdmin = async (projectId: string): Promise<boolean> => {
	const userWithRoles = await listProjectMembersWithRoles(projectId);
	const nbAdmin = userWithRoles.filter((u) => u.role === 'admin').length;
	return nbAdmin > 1;
};

export const getAgentSettings = async (projectId: string): Promise<AgentSettings | null> => {
	const project = await getProjectById(projectId);
	return project?.agentSettings ?? null;
};

export const updateAgentSettings = async (projectId: string, settings: AgentSettings): Promise<AgentSettings> => {
	const current = (await getAgentSettings(projectId)) ?? {};
	const next: AgentSettings = {
		...current,
		...settings,
		experimental: {
			...current.experimental,
			...settings.experimental,
		},
		webSearch: {
			...current.webSearch,
			...settings.webSearch,
		},
		subagent: {
			...current.subagent,
			...settings.subagent,
		},
	};
	await db.update(s.project).set({ agentSettings: next }).where(eq(s.project.id, projectId)).execute();
	return next;
};

export const getDisabledMcpServers = async (projectId: string): Promise<string[]> => {
	const project = await getProjectById(projectId);
	return project?.disabledMcpServers ?? [];
};

export const setMcpServerEnabled = async (
	projectId: string,
	serverName: string,
	enabled: boolean,
): Promise<string[]> => {
	const current = await getDisabledMcpServers(projectId);
	const next = enabled ? current.filter((name) => name !== serverName) : [...new Set([...current, serverName])];
	await db.update(s.project).set({ disabledMcpServers: next }).where(eq(s.project.id, projectId)).execute();
	return next;
};

export const getDisabledMcpTools = async (projectId: string): Promise<string[]> => {
	const project = await getProjectById(projectId);
	return project?.disabledMcpTools ?? [];
};

/** `toolKey` is `${serverName}/${toolName}`. */
export const setMcpToolEnabled = async (projectId: string, toolKey: string, enabled: boolean): Promise<string[]> => {
	const current = await getDisabledMcpTools(projectId);
	const next = enabled ? current.filter((key) => key !== toolKey) : [...new Set([...current, toolKey])];
	await db.update(s.project).set({ disabledMcpTools: next }).where(eq(s.project.id, projectId)).execute();
	return next;
};

/** Bulk variant of `setMcpToolEnabled`. Each `toolKey` is `${serverName}/${toolName}`. */
export const setMcpToolsEnabled = async (
	projectId: string,
	toolKeys: string[],
	enabled: boolean,
): Promise<string[]> => {
	const current = await getDisabledMcpTools(projectId);
	const keys = new Set(toolKeys);
	const next = enabled ? current.filter((key) => !keys.has(key)) : [...new Set([...current, ...toolKeys])];
	await db.update(s.project).set({ disabledMcpTools: next }).where(eq(s.project.id, projectId)).execute();
	return next;
};

export const getDisplaySettings = async (projectId: string): Promise<DisplaySettings> => {
	const project = await getProjectById(projectId);
	const stored = project?.displaySettings ?? {};
	return {
		dateFormat: stored.dateFormat ?? { ...DEFAULT_DATE_FORMAT_SETTINGS },
	};
};

export const updateDisplaySettings = async (projectId: string, settings: DisplaySettings): Promise<DisplaySettings> => {
	const current = await getDisplaySettings(projectId);
	const next: DisplaySettings = {
		...current,
		...settings,
		dateFormat: settings.dateFormat ?? current.dateFormat,
	};
	await db.update(s.project).set({ displaySettings: next }).where(eq(s.project.id, projectId)).execute();
	return next;
};

export const getDefaultModelSettings = async (projectId: string): Promise<DefaultModelSettings | null> => {
	const project = await getProjectById(projectId);
	return project?.defaultModels ?? null;
};

/** Keeps the last reset of the users' picked models, which only `resetPinnedChatModels` changes. */
export const updateDefaultModelSettings = async (
	projectId: string,
	settings: DefaultModelSettings,
): Promise<DefaultModelSettings> => {
	const current = await getDefaultModelSettings(projectId);
	const next: DefaultModelSettings = { ...settings, pinsResetAt: current?.pinsResetAt };
	await db.update(s.project).set({ defaultModels: next }).where(eq(s.project.id, projectId)).execute();
	return next;
};

export const resetPinnedChatModels = async (projectId: string): Promise<DefaultModelSettings> => {
	const current = await getDefaultModelSettings(projectId);
	const next: DefaultModelSettings = { mode: 'single', ...current, pinsResetAt: new Date().toISOString() };
	await db.update(s.project).set({ defaultModels: next }).where(eq(s.project.id, projectId)).execute();
	return next;
};

export const updateLlmAccessMode = async (projectId: string, llmAccessMode: LlmAccessMode): Promise<LlmAccessMode> => {
	await db.update(s.project).set({ llmAccessMode }).where(eq(s.project.id, projectId)).execute();
	return llmAccessMode;
};

export const getMapSettings = async (projectId: string): Promise<MapSettings> => {
	const project = await getProjectById(projectId);
	return project?.mapSettings ?? {};
};

export const getMenuSettings = async (projectId: string): Promise<SidebarMenu | null> => {
	const project = await getProjectById(projectId);
	return project?.menuSettings ?? null;
};

export const updateMenuSettings = async (projectId: string, menuSettings: SidebarMenu | null): Promise<void> => {
	await db.update(s.project).set({ menuSettings }).where(eq(s.project.id, projectId)).execute();
};

export const getCustomBoundaries = async (projectId: string): Promise<CustomBoundarySet[]> => {
	const settings = await getMapSettings(projectId);
	return settings.customBoundaries ?? [];
};

export interface CustomBoundaryChange {
	boundaries: CustomBoundarySet[];
	previous: CustomBoundarySet | undefined;
}

export const addCustomBoundary = async (
	projectId: string,
	boundary: CustomBoundarySet,
): Promise<CustomBoundarySet[]> => {
	const { after } = await mutateCustomBoundaries(projectId, (current) => {
		if (current.some((b) => b.key === boundary.key)) {
			throw new Error(`A boundary set with key "${boundary.key}" already exists.`);
		}
		return [...current, boundary];
	});
	return after;
};

export const updateCustomBoundary = async (
	projectId: string,
	key: string,
	patch: Partial<CustomBoundarySet>,
): Promise<CustomBoundaryChange> => {
	const { before, after } = await mutateCustomBoundaries(projectId, (current) => {
		if (patch.key && patch.key !== key && current.some((b) => b.key === patch.key)) {
			throw new Error(`A boundary set with key "${patch.key}" already exists.`);
		}
		return current.map((b) => (b.key === key ? { ...b, ...patch } : b));
	});
	return { boundaries: after, previous: before.find((b) => b.key === key) };
};

export const deleteCustomBoundary = async (projectId: string, key: string): Promise<CustomBoundaryChange> => {
	const { before, after } = await mutateCustomBoundaries(projectId, (current) =>
		current.filter((b) => b.key !== key),
	);
	return { boundaries: after, previous: before.find((b) => b.key === key) };
};

const mutateCustomBoundaries = async (
	projectId: string,
	transform: (current: CustomBoundarySet[]) => CustomBoundarySet[],
): Promise<{ before: CustomBoundarySet[]; after: CustomBoundarySet[] }> =>
	db.transaction(async (tx) => {
		const base = tx
			.select({ mapSettings: s.project.mapSettings })
			.from(s.project)
			.where(eq(s.project.id, projectId));
		const [row] = await lockForUpdate(base).execute();
		const settings = row?.mapSettings ?? {};
		const before = settings.customBoundaries ?? [];
		const after = transform(before);
		await tx
			.update(s.project)
			.set({ mapSettings: { ...settings, customBoundaries: after } })
			.where(eq(s.project.id, projectId))
			.execute();
		return { before, after };
	});

const lockForUpdate = <Query extends { execute(): unknown }>(query: Query): Query =>
	dbConfig.dialect === Dialect.Postgres ? (query as Query & Lockable<Query>).for('update') : query;

const renameProjectIfNameAvailable = async (
	executor: DBExecutor,
	projectId: string,
	orgId: string | null,
	name: string,
): Promise<boolean> => {
	let nameAvailable: SQL | undefined;
	if (orgId) {
		await lockForUpdate(
			executor.select({ id: s.organization.id }).from(s.organization).where(eq(s.organization.id, orgId)),
		).execute();
		nameAvailable = notExists(
			executor
				.select({ id: s.project.id })
				.from(s.project)
				.where(and(eq(s.project.orgId, orgId), eq(s.project.name, name), ne(s.project.id, projectId))),
		);
	}
	const renamed = await executor
		.update(s.project)
		.set({ name })
		.where(and(eq(s.project.id, projectId), nameAvailable))
		.returning({ id: s.project.id })
		.execute();
	return renamed.length > 0;
};

export const createProjectWithDefaultGroup = (
	project: NewProject,
	transaction: DBTransaction,
	defaultGroupId?: string,
): DBProject | Promise<DBProject> =>
	dbConfig.dialect === Dialect.Postgres
		? createPostgresProjectWithDefaultGroup(project, transaction, defaultGroupId)
		: createSqliteProjectWithDefaultGroup(project, transaction, defaultGroupId);

function createSqliteProjectWithDefaultGroup(
	project: NewProject,
	transaction: DBTransaction,
	defaultGroupId?: string,
): DBProject {
	const [created] = transaction.insert(s.project).values(project).returning().all();
	transaction.insert(s.userGroup).values(defaultUserGroupValues(created.id, defaultGroupId)).run();
	return created;
}

const createPostgresProjectWithDefaultGroup = async (
	project: NewProject,
	transaction: DBTransaction,
	defaultGroupId?: string,
): Promise<DBProject> => {
	const [created] = await transaction.insert(s.project).values(project).returning().execute();
	await transaction.insert(s.userGroup).values(defaultUserGroupValues(created.id, defaultGroupId)).execute();
	return created;
};

const defaultUserGroupValues = (projectId: string, id?: string) => ({
	...(id ? { id } : {}),
	projectId,
	name: DEFAULT_USER_GROUP_NAME,
	isDefault: true,
	featureGrants: serializeUserGroupConfig(
		DEFAULT_USER_GROUP_FEATURES,
		DEFAULT_TOOL_CALL_DENSITY_POLICY,
		'inherit',
		true,
	),
	contextGrants: serializeUserGroupContextAccess({
		databaseAccess: ALL_DATABASE_CONTEXT_ACCESS,
		docsAccess: ALL_DOCS_CONTEXT_ACCESS,
		filesAccess: ALL_FILES_CONTEXT_ACCESS,
		mcpAccess: ALL_MCP_ACCESS,
		skillsAccess: ALL_SKILLS_ACCESS,
	}),
});

export const getEnvVars = async (projectId: string): Promise<Record<string, string>> => {
	const project = await getProjectById(projectId);
	return (project?.envVars as Record<string, string>) ?? {};
};

export const getProjectEnvVarsByIdentity = async (
	projectId: string,
	orgId: string | null,
): Promise<Record<string, string> | null> => {
	const [project] = await db
		.select({ envVars: s.project.envVars })
		.from(s.project)
		.where(and(eq(s.project.id, projectId), orgId === null ? isNull(s.project.orgId) : eq(s.project.orgId, orgId)))
		.limit(1)
		.execute();
	return project?.envVars ?? null;
};

export const updateEnvVars = async (projectId: string, envVars: Record<string, string>): Promise<void> => {
	await db.update(s.project).set({ envVars }).where(eq(s.project.id, projectId)).execute();
};

export const retrieveProjectById = async (projectId: string): Promise<DBProject> => {
	const project = await getProjectById(projectId);
	if (!project) {
		throw new HandlerError('NOT_FOUND', `Project not found: ${projectId}`);
	}
	if (!project.path) {
		throw new HandlerError('BAD_REQUEST', `Project path not configured: ${projectId}`);
	}
	return project;
};

const toUtcDayStart = (isoDate: string): Date => {
	const [y, m, d] = isoDate.split('-').map(Number);
	return new Date(Date.UTC(y, m - 1, d));
};

const toUtcDayEnd = (isoDate: string): Date => {
	const [y, m, d] = isoDate.split('-').map(Number);
	return new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));
};

const buildMemberJoin = (projectId: string) =>
	and(eq(s.projectMember.userId, s.user.id), eq(s.projectMember.projectId, projectId));

const feedbackTextAggregateExpr = () =>
	dbConfig.dialect === Dialect.Postgres
		? sql<string>`coalesce(string_agg(case when ${s.messageFeedback.vote} = 'down' then ${s.messageFeedback.explanation} end, ' '), '')`
		: sql<string>`coalesce(group_concat(case when ${s.messageFeedback.vote} = 'down' then ${s.messageFeedback.explanation} end, ' '), '')`;

const METRIC_FILTER_KEYS = new Set<ProjectChatsFacetKey>(['source', 'toolState', 'feedback']);
const METRIC_SORT_KEYS = new Set(['numberOfMessages', 'totalTokens', 'totalCost', 'feedback', 'toolState']);

export const listProjectChats = async (
	projectId: string,
	opts?: {
		page?: number;
		pageSize?: number;
		search?: string;
		author?: string;
		messageCount?: { min?: number; max?: number };
		filters?: { id: ProjectChatsFacetKey; values: string[] }[];
		updatedAtFilter?: UpdatedAtFilter;
		sorting?: { id: string; desc?: boolean }[];
	},
): Promise<ListProjectChatsResponse> => {
	const page = Math.max(0, opts?.page ?? 0);
	const pageSize = Math.min(100, Math.max(1, opts?.pageSize ?? 30));
	const search = opts?.search?.trim() ?? '';
	const author = opts?.author?.trim() ?? '';
	const messageCount = opts?.messageCount;
	const filters = (opts?.filters ?? []).filter((f) => f.values?.length);
	const updatedAtFilter = opts?.updatedAtFilter;
	const sorting = opts?.sorting ?? [];

	const baseChatWhereClauses: SQL<unknown>[] = [eq(s.chat.projectId, projectId), isNull(s.chat.deletedAt)];
	if (updatedAtFilter) {
		if (updatedAtFilter.mode === 'single') {
			baseChatWhereClauses.push(gte(s.chat.updatedAt, toUtcDayStart(updatedAtFilter.value)));
			baseChatWhereClauses.push(lte(s.chat.updatedAt, toUtcDayEnd(updatedAtFilter.value)));
		} else {
			baseChatWhereClauses.push(gte(s.chat.updatedAt, toUtcDayStart(updatedAtFilter.start)));
			baseChatWhereClauses.push(lte(s.chat.updatedAt, toUtcDayEnd(updatedAtFilter.end)));
		}
	}

	const canUsePageFastPath =
		!search &&
		messageCount?.min === undefined &&
		messageCount?.max === undefined &&
		!filters.some((f) => METRIC_FILTER_KEYS.has(f.id)) &&
		!sorting.some((srt) => METRIC_SORT_KEYS.has(srt.id));

	if (canUsePageFastPath) {
		return listProjectChatsFastPath({
			projectId,
			page,
			pageSize,
			author,
			filters,
			sorting,
			baseChatWhereClauses,
		});
	}

	return listProjectChatsWithCtes({
		projectId,
		page,
		pageSize,
		search,
		author,
		messageCount,
		filters,
		sorting,
		baseChatWhereClauses,
	});
};

async function listProjectChatsFastPath(args: {
	projectId: string;
	page: number;
	pageSize: number;
	author: string;
	filters: { id: ProjectChatsFacetKey; values: string[] }[];
	sorting: { id: string; desc?: boolean }[];
	baseChatWhereClauses: SQL<unknown>[];
}): Promise<ListProjectChatsResponse> {
	const { projectId, page, pageSize, author, filters, sorting, baseChatWhereClauses } = args;
	const filterWhereClauses = buildBaseProjectChatFilters(author, filters);
	const baseWhere = and(...baseChatWhereClauses) as SQL<unknown>;
	const where = and(...baseChatWhereClauses, ...filterWhereClauses) as SQL<unknown>;
	const projectMemberJoin = buildMemberJoin(projectId);
	const orderBy = buildBasicProjectChatsOrderBy(sorting);

	const [costLookup, pageRows, [{ total }], facets] = await Promise.all([
		createCostLookup(projectId),
		db
			.select({
				chatId: s.chat.id,
				updatedAt: s.chat.updatedAt,
				userId: s.user.id,
				userName: s.user.name,
				userRole: sql<UserRole | null>`coalesce(${s.projectMember.role}, 'Former member')`.as('userRole'),
				title: s.chat.title,
			})
			.from(s.chat)
			.innerJoin(s.user, eq(s.chat.userId, s.user.id))
			.leftJoin(s.projectMember, projectMemberJoin)
			.where(where)
			.orderBy(...orderBy)
			.limit(pageSize)
			.offset(page * pageSize)
			.execute(),
		db
			.select({ total: sql<number>`count(*)`.as('total') })
			.from(s.chat)
			.innerJoin(s.user, eq(s.chat.userId, s.user.id))
			.leftJoin(s.projectMember, projectMemberJoin)
			.where(where)
			.execute(),
		loadProjectChatsFacetsFast(projectId, baseWhere, baseChatWhereClauses),
	]);

	if (pageRows.length === 0) {
		return { chats: [], total: Number(total ?? 0), facets };
	}

	const pageChatIds = pageRows.map((row) => row.chatId);
	const rankedPageSources = db.$with('ranked_page_sources').as(
		db
			.select({
				chatId: s.chatMessage.chatId,
				source: s.chatMessage.source,
				rn: sql<number>`row_number() over (partition by ${s.chatMessage.chatId} order by ${s.chatMessage.createdAt} asc)`.as(
					'rn',
				),
			})
			.from(s.chatMessage)
			.where(
				and(
					inArray(s.chatMessage.chatId, pageChatIds),
					eq(s.chatMessage.role, 'user'),
					isNull(s.chatMessage.supersededAt),
				),
			),
	);

	const [msgRows, managedRows, feedbackRows, toolRows, sourceRows] = await Promise.all([
		db
			.select({
				chatId: s.chatMessage.chatId,
				numberOfMessages: sql<number>`count(*)`.as('number_of_messages'),
				totalTokens: sql<number>`coalesce(sum(${s.chatMessage.totalTokens}), 0)`.as('total_tokens'),
				cacheReadTokens: sql<number>`coalesce(sum(${s.chatMessage.inputCacheReadTokens}), 0)`.as(
					'cache_read_tokens',
				),
				byokCost:
					sql<number>`coalesce(sum(case when ${s.chatMessage.llmProvider} <> ${'nao'} then ${TOTAL_COST_EXPR} else 0 end), 0)`.as(
						'byok_cost',
					),
			})
			.from(s.chatMessage)
			.leftJoin(costLookup.table, costLookup.joinCondition)
			.where(and(inArray(s.chatMessage.chatId, pageChatIds), isNull(s.chatMessage.supersededAt)))
			.groupBy(s.chatMessage.chatId)
			.execute(),
		db
			.select({
				chatId: s.managedAiUsage.chatId,
				managedCost: sql<number>`coalesce(sum(${s.managedAiUsage.customerChargeMicroUsd}), 0) / 1000000.0`.as(
					'managed_cost',
				),
			})
			.from(s.managedAiUsage)
			.where(and(inArray(s.managedAiUsage.chatId, pageChatIds), eq(s.managedAiUsage.isManaged, true)))
			.groupBy(s.managedAiUsage.chatId)
			.execute(),
		db
			.select({
				chatId: s.chatMessage.chatId,
				upvotes: sql<number>`sum(case when ${s.messageFeedback.vote} = 'up' then 1 else 0 end)`.as('upvotes'),
				downvotes: sql<number>`sum(case when ${s.messageFeedback.vote} = 'down' then 1 else 0 end)`.as(
					'downvotes',
				),
				feedbackText: feedbackTextAggregateExpr().as('feedback_text'),
			})
			.from(s.messageFeedback)
			.innerJoin(s.chatMessage, eq(s.chatMessage.id, s.messageFeedback.messageId))
			.where(and(inArray(s.chatMessage.chatId, pageChatIds), isNull(s.chatMessage.supersededAt)))
			.groupBy(s.chatMessage.chatId)
			.execute(),
		db
			.select({
				chatId: s.chatMessage.chatId,
				toolErrorCount:
					sql<number>`sum(case when ${s.messagePart.toolState} = 'output-error' then 1 else 0 end)`.as(
						'tool_error_count',
					),
				toolAvailableCount:
					sql<number>`sum(case when ${s.messagePart.toolState} = 'output-available' then 1 else 0 end)`.as(
						'tool_available_count',
					),
			})
			.from(s.messagePart)
			.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
			.where(
				and(
					inArray(s.chatMessage.chatId, pageChatIds),
					isNull(s.chatMessage.supersededAt),
					inArray(s.messagePart.toolState, ['output-error', 'output-available']),
				),
			)
			.groupBy(s.chatMessage.chatId)
			.execute(),
		db
			.with(rankedPageSources)
			.select({ chatId: rankedPageSources.chatId, source: rankedPageSources.source })
			.from(rankedPageSources)
			.where(eq(rankedPageSources.rn, 1))
			.execute(),
	]);

	const msgByChat = new Map(msgRows.map((row) => [row.chatId, row]));
	const managedByChat = new Map(managedRows.map((row) => [row.chatId, Number(row.managedCost ?? 0)]));
	const feedbackByChat = new Map(feedbackRows.map((row) => [row.chatId, row]));
	const toolByChat = new Map(toolRows.map((row) => [row.chatId, row]));
	const sourceByChat = new Map(sourceRows.map((row) => [row.chatId, row.source]));

	return {
		chats: pageRows.map((row) => {
			const msg = msgByChat.get(row.chatId);
			const fb = feedbackByChat.get(row.chatId);
			const tool = toolByChat.get(row.chatId);
			const totalCost = Number(msg?.byokCost ?? 0) + (managedByChat.get(row.chatId) ?? 0);
			return {
				id: row.chatId,
				updatedAt: row.updatedAt.getTime(),
				userId: row.userId,
				userName: row.userName,
				userRole: row.userRole,
				title: row.title,
				source: sourceByChat.get(row.chatId) ?? null,
				numberOfMessages: Number(msg?.numberOfMessages ?? 0),
				totalTokens: Number(msg?.totalTokens ?? 0),
				cacheReadTokens: Number(msg?.cacheReadTokens ?? 0),
				totalCost,
				feedbackText: fb?.feedbackText ?? '',
				downvotes: Number(fb?.downvotes ?? 0),
				upvotes: Number(fb?.upvotes ?? 0),
				toolErrorCount: Number(tool?.toolErrorCount ?? 0),
				toolAvailableCount: Number(tool?.toolAvailableCount ?? 0),
			};
		}),
		total: Number(total ?? 0),
		facets,
	};
}

async function listProjectChatsWithCtes(args: {
	projectId: string;
	page: number;
	pageSize: number;
	search: string;
	author: string;
	messageCount?: { min?: number; max?: number };
	filters: { id: ProjectChatsFacetKey; values: string[] }[];
	sorting: { id: string; desc?: boolean }[];
	baseChatWhereClauses: SQL<unknown>[];
}): Promise<ListProjectChatsResponse> {
	const { projectId, page, pageSize, search, author, messageCount, filters, sorting, baseChatWhereClauses } = args;
	const costLookup = await createCostLookup(projectId);
	const scopedChatWhere = and(...baseChatWhereClauses) as SQL<unknown>;

	const msgAgg = db.$with('msg_agg').as(
		db
			.select({
				chatId: s.chatMessage.chatId,
				numberOfMessages: sql<number>`count(*)`.as('number_of_messages'),
				totalTokens: sql<number>`coalesce(sum(${s.chatMessage.totalTokens}), 0)`.as('total_tokens'),
				cacheReadTokens: sql<number>`coalesce(sum(${s.chatMessage.inputCacheReadTokens}), 0)`.as(
					'cache_read_tokens',
				),
				byokCost:
					sql<number>`coalesce(sum(case when ${s.chatMessage.llmProvider} <> ${'nao'} then ${TOTAL_COST_EXPR} else 0 end), 0)`.as(
						'byok_cost',
					),
			})
			.from(s.chatMessage)
			.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
			.leftJoin(costLookup.table, costLookup.joinCondition)
			.where(and(scopedChatWhere, isNull(s.chatMessage.supersededAt)))
			.groupBy(s.chatMessage.chatId),
	);

	const managedCostAgg = db.$with('managed_cost_agg').as(
		db
			.select({
				chatId: s.managedAiUsage.chatId,
				managedCost: sql<number>`coalesce(sum(${s.managedAiUsage.customerChargeMicroUsd}), 0) / 1000000.0`.as(
					'managed_cost',
				),
			})
			.from(s.managedAiUsage)
			.innerJoin(s.chat, eq(s.managedAiUsage.chatId, s.chat.id))
			.where(and(scopedChatWhere, eq(s.managedAiUsage.isManaged, true)))
			.groupBy(s.managedAiUsage.chatId),
	);

	const feedbackAgg = db.$with('feedback_agg').as(
		db
			.select({
				chatId: s.chatMessage.chatId,
				upvotes: sql<number>`sum(case when ${s.messageFeedback.vote} = 'up' then 1 else 0 end)`.as('upvotes'),
				downvotes: sql<number>`sum(case when ${s.messageFeedback.vote} = 'down' then 1 else 0 end)`.as(
					'downvotes',
				),
				feedbackText: feedbackTextAggregateExpr().as('feedback_text'),
			})
			.from(s.messageFeedback)
			.innerJoin(s.chatMessage, eq(s.chatMessage.id, s.messageFeedback.messageId))
			.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
			.where(and(scopedChatWhere, isNull(s.chatMessage.supersededAt)))
			.groupBy(s.chatMessage.chatId),
	);

	const toolAgg = db.$with('tool_agg').as(
		db
			.select({
				chatId: s.chatMessage.chatId,
				toolErrorCount:
					sql<number>`sum(case when ${s.messagePart.toolState} = 'output-error' then 1 else 0 end)`.as(
						'tool_error_count',
					),
				toolAvailableCount:
					sql<number>`sum(case when ${s.messagePart.toolState} = 'output-available' then 1 else 0 end)`.as(
						'tool_available_count',
					),
			})
			.from(s.messagePart)
			.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
			.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
			.where(
				and(
					scopedChatWhere,
					isNull(s.chatMessage.supersededAt),
					inArray(s.messagePart.toolState, ['output-error', 'output-available']),
				),
			)
			.groupBy(s.chatMessage.chatId),
	);

	const rankedSources = db.$with('ranked_sources').as(
		db
			.select({
				chatId: s.chatMessage.chatId,
				source: s.chatMessage.source,
				rn: sql<number>`row_number() over (partition by ${s.chatMessage.chatId} order by ${s.chatMessage.createdAt} asc)`.as(
					'rn',
				),
			})
			.from(s.chatMessage)
			.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
			.where(and(scopedChatWhere, eq(s.chatMessage.role, 'user'), isNull(s.chatMessage.supersededAt))),
	);

	const sourceAgg = db
		.$with('source_agg')
		.as(
			db
				.select({ chatId: rankedSources.chatId, source: rankedSources.source })
				.from(rankedSources)
				.where(eq(rankedSources.rn, 1)),
		);

	const numberOfMessagesExpr = sql<number>`coalesce(${msgAgg.numberOfMessages}, 0)`;
	const totalTokensExpr = sql<number>`coalesce(${msgAgg.totalTokens}, 0)`;
	const cacheReadTokensExpr = sql<number>`coalesce(${msgAgg.cacheReadTokens}, 0)`;
	const totalCostExpr = sql<number>`coalesce(${msgAgg.byokCost}, 0) + coalesce(${managedCostAgg.managedCost}, 0)`;
	const downvotesExpr = sql<number>`coalesce(${feedbackAgg.downvotes}, 0)`;
	const upvotesExpr = sql<number>`coalesce(${feedbackAgg.upvotes}, 0)`;
	const feedbackTextExpr = sql<string>`coalesce(${feedbackAgg.feedbackText}, '')`;
	const toolErrorCountExpr = sql<number>`coalesce(${toolAgg.toolErrorCount}, 0)`;
	const toolAvailableCountExpr = sql<number>`coalesce(${toolAgg.toolAvailableCount}, 0)`;
	const sourceExpr = sql<string | null>`${sourceAgg.source}`;

	const baseWhereClauses = [...baseChatWhereClauses];
	if (search) {
		const like = toContainsLikePattern(search);
		baseWhereClauses.push(sql`
			(
				lower(${s.chat.title}) like ${like} escape '\\'
				or lower(${s.user.name}) like ${like} escape '\\'
				or lower(coalesce(${s.projectMember.role}, 'Former member')) like ${like} escape '\\'
				or CAST(${numberOfMessagesExpr} AS TEXT) like ${like} escape '\\'
				or CAST(${totalTokensExpr} AS TEXT) like ${like} escape '\\'
				or CAST(${downvotesExpr} AS TEXT) like ${like} escape '\\'
				or CAST(${upvotesExpr} AS TEXT) like ${like} escape '\\'
				or CAST(${toolErrorCountExpr} AS TEXT) like ${like} escape '\\'
				or CAST(${toolAvailableCountExpr} AS TEXT) like ${like} escape '\\'
				or exists (
					select 1
					from ${s.chatMessage}
					inner join ${s.messagePart} on ${s.messagePart.messageId} = ${s.chatMessage.id}
					where ${s.chatMessage.chatId} = ${s.chat.id}
						and ${s.chatMessage.supersededAt} is null
						and lower(${s.messagePart.text}) like ${like} escape '\\'
				)
			)
		`);
	}

	const filterWhereClauses = buildBaseProjectChatFilters(author, filters);
	if (messageCount?.min !== undefined) {
		filterWhereClauses.push(gte(numberOfMessagesExpr, messageCount.min));
	}
	if (messageCount?.max !== undefined) {
		filterWhereClauses.push(lte(numberOfMessagesExpr, messageCount.max));
	}
	for (const filter of filters) {
		if (filter.values.length === 0) {
			continue;
		}
		if (filter.id === 'source') {
			const expr = or(...filter.values.map((source) => eq(sourceExpr, source)));
			if (expr) {
				filterWhereClauses.push(expr);
			}
		} else if (filter.id === 'toolState') {
			const exprs: SQL<unknown>[] = [];
			for (const v of filter.values) {
				if (v === 'noToolsUsed') {
					const e = and(eq(toolErrorCountExpr, 0), eq(toolAvailableCountExpr, 0));
					if (e) {
						exprs.push(e);
					}
				} else if (v === 'toolsNoErrors') {
					const e = and(eq(toolErrorCountExpr, 0), gt(toolAvailableCountExpr, 0));
					if (e) {
						exprs.push(e);
					}
				} else if (v === 'toolsWithErrors') {
					exprs.push(gt(toolErrorCountExpr, 0));
				}
			}
			const expr = or(...exprs);
			if (expr) {
				filterWhereClauses.push(expr);
			}
		} else if (filter.id === 'feedback') {
			const exprs: SQL<unknown>[] = [];
			for (const v of filter.values) {
				if (v === 'noVotes') {
					const e = and(eq(upvotesExpr, 0), eq(downvotesExpr, 0));
					if (e) {
						exprs.push(e);
					}
				} else if (v === 'upvotes') {
					exprs.push(gt(upvotesExpr, 0));
				} else if (v === 'downvotes') {
					exprs.push(gt(downvotesExpr, 0));
				}
			}
			const expr = or(...exprs);
			if (expr) {
				filterWhereClauses.push(expr);
			}
		}
	}

	const baseWhere = and(...baseWhereClauses) as SQL<unknown>;
	const where = and(...baseWhereClauses, ...filterWhereClauses) as SQL<unknown>;
	const orderBy = buildProjectChatsOrderBy({
		sorting,
		numberOfMessagesExpr,
		totalTokensExpr,
		totalCostExpr,
		downvotesExpr,
		upvotesExpr,
		toolErrorCountExpr,
		toolAvailableCountExpr,
	});
	const projectMemberJoin = buildMemberJoin(projectId);

	const [chatRows, [{ total }], facets] = await Promise.all([
		db
			.with(msgAgg, managedCostAgg, feedbackAgg, toolAgg, rankedSources, sourceAgg)
			.select({
				chatId: s.chat.id,
				updatedAt: s.chat.updatedAt,
				userId: s.user.id,
				userName: s.user.name,
				userRole: sql<UserRole | null>`coalesce(${s.projectMember.role}, 'Former member')`.as('userRole'),
				title: s.chat.title,
				source: sourceExpr.as('source'),
				numberOfMessages: numberOfMessagesExpr.as('numberOfMessages'),
				totalTokens: totalTokensExpr.as('totalTokens'),
				cacheReadTokens: cacheReadTokensExpr.as('cacheReadTokens'),
				totalCost: totalCostExpr.as('totalCost'),
				feedbackText: feedbackTextExpr.as('feedbackText'),
				downvotes: downvotesExpr.as('downvotes'),
				upvotes: upvotesExpr.as('upvotes'),
				toolErrorCount: toolErrorCountExpr.as('toolErrorCount'),
				toolAvailableCount: toolAvailableCountExpr.as('toolAvailableCount'),
			})
			.from(s.chat)
			.innerJoin(s.user, eq(s.chat.userId, s.user.id))
			.leftJoin(s.projectMember, projectMemberJoin)
			.leftJoin(msgAgg, eq(msgAgg.chatId, s.chat.id))
			.leftJoin(managedCostAgg, eq(managedCostAgg.chatId, s.chat.id))
			.leftJoin(feedbackAgg, eq(feedbackAgg.chatId, s.chat.id))
			.leftJoin(toolAgg, eq(toolAgg.chatId, s.chat.id))
			.leftJoin(sourceAgg, eq(sourceAgg.chatId, s.chat.id))
			.where(where)
			.orderBy(...orderBy)
			.limit(pageSize)
			.offset(page * pageSize)
			.execute(),
		db
			.with(msgAgg, feedbackAgg, toolAgg, rankedSources, sourceAgg)
			.select({ total: sql<number>`count(*)`.as('total') })
			.from(s.chat)
			.innerJoin(s.user, eq(s.chat.userId, s.user.id))
			.leftJoin(s.projectMember, projectMemberJoin)
			.leftJoin(msgAgg, eq(msgAgg.chatId, s.chat.id))
			.leftJoin(feedbackAgg, eq(feedbackAgg.chatId, s.chat.id))
			.leftJoin(toolAgg, eq(toolAgg.chatId, s.chat.id))
			.leftJoin(sourceAgg, eq(sourceAgg.chatId, s.chat.id))
			.where(where)
			.execute(),
		search
			? loadProjectChatsFacetsWithSearch({
					projectId,
					where: baseWhere,
					msgAgg,
					feedbackAgg,
					toolAgg,
					toolErrorCountExpr,
					toolAvailableCountExpr,
				})
			: loadProjectChatsFacetsFast(projectId, baseWhere, baseChatWhereClauses),
	]);

	return {
		chats: chatRows.map((row) => ({
			id: row.chatId,
			updatedAt: row.updatedAt.getTime(),
			userId: row.userId,
			userName: row.userName,
			userRole: row.userRole,
			title: row.title,
			source: row.source,
			numberOfMessages: Number(row.numberOfMessages ?? 0),
			totalTokens: Number(row.totalTokens ?? 0),
			cacheReadTokens: Number(row.cacheReadTokens ?? 0),
			totalCost: Number(row.totalCost ?? 0),
			feedbackText: row.feedbackText ?? '',
			downvotes: Number(row.downvotes ?? 0),
			upvotes: Number(row.upvotes ?? 0),
			toolErrorCount: Number(row.toolErrorCount ?? 0),
			toolAvailableCount: Number(row.toolAvailableCount ?? 0),
		})),
		total: Number(total ?? 0),
		facets,
	};
}

function buildBaseProjectChatFilters(
	author: string,
	filters: { id: ProjectChatsFacetKey; values: string[] }[],
): SQL<unknown>[] {
	const clauses: SQL<unknown>[] = [];
	if (author) {
		const like = toContainsLikePattern(author);
		clauses.push(
			sql`(lower(${s.user.name}) like ${like} escape '\\' or lower(${s.user.email}) like ${like} escape '\\')`,
		);
	}
	for (const filter of filters) {
		if (filter.values.length === 0) {
			continue;
		}
		if (filter.id === 'userName') {
			const expr = or(...filter.values.map((v) => eq(s.user.name, v)));
			if (expr) {
				clauses.push(expr);
			}
		} else if (filter.id === 'userRole') {
			const expr = or(
				...filter.values.map((v) =>
					v === 'Former member'
						? sql`${s.projectMember.role} is null`
						: eq(s.projectMember.role, v as UserRole),
				),
			);
			if (expr) {
				clauses.push(expr);
			}
		}
	}
	return clauses;
}

function buildBasicProjectChatsOrderBy(sorting: { id: string; desc?: boolean }[]): SQL<unknown>[] {
	const sorters: SQL<unknown>[] = [];
	for (const srt of sorting) {
		const dir = srt.desc ? desc : asc;
		switch (srt.id) {
			case 'updatedAt':
				sorters.push(dir(s.chat.updatedAt));
				break;
			case 'userName':
				sorters.push(dir(s.user.name));
				break;
			case 'userRole':
				sorters.push(dir(sql`coalesce(${s.projectMember.role}, 'Former member')`));
				break;
			case 'title':
				sorters.push(dir(s.chat.title));
				break;
		}
	}
	return sorters.length ? [...sorters, desc(s.chat.updatedAt)] : [desc(s.chat.updatedAt)];
}

function buildTieredSort(
	dir: typeof asc | typeof desc,
	primaryExpr: SQL<number>,
	secondaryExpr: SQL<number>,
): SQL<unknown>[] {
	return [
		dir(sql<number>`
		CASE
			WHEN ${primaryExpr} = 0 AND ${secondaryExpr} = 0 THEN 0
			WHEN ${primaryExpr} = 0 THEN 1
			ELSE 2
		END
		`),
		dir(sql<number>`cast(${primaryExpr} as integer)`),
	];
}

function buildProjectChatsOrderBy(args: {
	sorting: { id: string; desc?: boolean }[];
	numberOfMessagesExpr: ReturnType<typeof sql<number>>;
	totalTokensExpr: ReturnType<typeof sql<number>>;
	totalCostExpr: ReturnType<typeof sql<number>>;
	downvotesExpr: ReturnType<typeof sql<number>>;
	upvotesExpr: ReturnType<typeof sql<number>>;
	toolErrorCountExpr: ReturnType<typeof sql<number>>;
	toolAvailableCountExpr: ReturnType<typeof sql<number>>;
}) {
	const {
		sorting,
		numberOfMessagesExpr,
		totalTokensExpr,
		totalCostExpr,
		downvotesExpr,
		upvotesExpr,
		toolErrorCountExpr,
		toolAvailableCountExpr,
	} = args;

	const sorters: SQL<unknown>[] = [];

	for (const srt of sorting) {
		const dir = srt.desc ? desc : asc;
		switch (srt.id) {
			case 'updatedAt':
				sorters.push(dir(s.chat.updatedAt));
				break;
			case 'userName':
				sorters.push(dir(s.user.name));
				break;
			case 'userRole':
				sorters.push(dir(sql`coalesce(${s.projectMember.role}, 'Former member')`));
				break;
			case 'title':
				sorters.push(dir(s.chat.title));
				break;
			case 'numberOfMessages':
				sorters.push(dir(numberOfMessagesExpr));
				break;
			case 'totalTokens':
				sorters.push(dir(totalTokensExpr));
				break;
			case 'totalCost':
				sorters.push(dir(totalCostExpr));
				break;
			case 'feedback':
				sorters.push(...buildTieredSort(dir, downvotesExpr, upvotesExpr));
				break;
			case 'toolState':
				sorters.push(...buildTieredSort(dir, toolErrorCountExpr, toolAvailableCountExpr));
				break;
		}
	}

	return sorters.length ? [...sorters, desc(s.chat.updatedAt)] : [desc(s.chat.updatedAt)];
}

async function loadProjectChatsFacetsFast(
	projectId: string,
	where: SQL<unknown>,
	baseChatWhereClauses: SQL<unknown>[],
): Promise<ListProjectChatsResponse['facets']> {
	const facetMemberJoin = buildMemberJoin(projectId);
	const scopedChatWhere = and(...baseChatWhereClauses) as SQL<unknown>;
	const toolAgg = db.$with('facet_tool_agg').as(
		db
			.select({
				chatId: s.chatMessage.chatId,
				toolErrorCount:
					sql<number>`sum(case when ${s.messagePart.toolState} = 'output-error' then 1 else 0 end)`.as(
						'tool_error_count',
					),
				toolAvailableCount:
					sql<number>`sum(case when ${s.messagePart.toolState} = 'output-available' then 1 else 0 end)`.as(
						'tool_available_count',
					),
			})
			.from(s.messagePart)
			.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
			.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
			.where(
				and(
					scopedChatWhere,
					isNull(s.chatMessage.supersededAt),
					inArray(s.messagePart.toolState, ['output-error', 'output-available']),
				),
			)
			.groupBy(s.chatMessage.chatId),
	);
	const toolErrorCountExpr = sql<number>`coalesce(${toolAgg.toolErrorCount}, 0)`;
	const toolAvailableCountExpr = sql<number>`coalesce(${toolAgg.toolAvailableCount}, 0)`;

	const [userNamesRows, userRolesRows, [toolStateRow]] = await Promise.all([
		db
			.select({
				userName: s.user.name,
				count: sql<number>`count(*)`.as('count'),
			})
			.from(s.chat)
			.innerJoin(s.user, eq(s.chat.userId, s.user.id))
			.leftJoin(s.projectMember, facetMemberJoin)
			.where(where)
			.groupBy(s.user.name)
			.execute(),

		db
			.select({
				userRole: sql<UserRole | null>`coalesce(${s.projectMember.role}, 'Former member')`.as('userRole'),
				count: sql<number>`count(*)`.as('count'),
			})
			.from(s.chat)
			.innerJoin(s.user, eq(s.chat.userId, s.user.id))
			.leftJoin(s.projectMember, facetMemberJoin)
			.where(where)
			.groupBy(sql`coalesce(${s.projectMember.role}, 'Former member')`)
			.execute(),

		db
			.with(toolAgg)
			.select({
				noToolsUsed:
					sql<number>`sum(case when ${toolErrorCountExpr} = 0 and ${toolAvailableCountExpr} = 0 then 1 else 0 end)`.as(
						'noToolsUsed',
					),
				toolsNoErrors:
					sql<number>`sum(case when ${toolErrorCountExpr} = 0 and ${toolAvailableCountExpr} > 0 then 1 else 0 end)`.as(
						'toolsNoErrors',
					),
				toolsWithErrors: sql<number>`sum(case when ${toolErrorCountExpr} > 0 then 1 else 0 end)`.as(
					'toolsWithErrors',
				),
			})
			.from(s.chat)
			.leftJoin(toolAgg, eq(toolAgg.chatId, s.chat.id))
			.where(where)
			.execute(),
	]);

	return formatProjectChatsFacets(userNamesRows, userRolesRows, toolStateRow);
}

async function loadProjectChatsFacetsWithSearch(args: {
	projectId: string;
	where: SQL<unknown>;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	msgAgg: any;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	feedbackAgg: any;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	toolAgg: any;
	toolErrorCountExpr: SQL<number>;
	toolAvailableCountExpr: SQL<number>;
}): Promise<ListProjectChatsResponse['facets']> {
	const { projectId, where, msgAgg, feedbackAgg, toolAgg, toolErrorCountExpr, toolAvailableCountExpr } = args;
	const facetMemberJoin = buildMemberJoin(projectId);

	const [userNamesRows, userRolesRows, [toolStateRow]] = await Promise.all([
		db
			.with(msgAgg, feedbackAgg, toolAgg)
			.select({
				userName: s.user.name,
				count: sql<number>`count(*)`.as('count'),
			})
			.from(s.chat)
			.innerJoin(s.user, eq(s.chat.userId, s.user.id))
			.leftJoin(s.projectMember, facetMemberJoin)
			.leftJoin(msgAgg, eq(msgAgg.chatId, s.chat.id))
			.leftJoin(feedbackAgg, eq(feedbackAgg.chatId, s.chat.id))
			.leftJoin(toolAgg, eq(toolAgg.chatId, s.chat.id))
			.where(where)
			.groupBy(s.user.name)
			.execute(),

		db
			.with(msgAgg, feedbackAgg, toolAgg)
			.select({
				userRole: sql<UserRole | null>`coalesce(${s.projectMember.role}, 'Former member')`.as('userRole'),
				count: sql<number>`count(*)`.as('count'),
			})
			.from(s.chat)
			.innerJoin(s.user, eq(s.chat.userId, s.user.id))
			.leftJoin(s.projectMember, facetMemberJoin)
			.leftJoin(msgAgg, eq(msgAgg.chatId, s.chat.id))
			.leftJoin(feedbackAgg, eq(feedbackAgg.chatId, s.chat.id))
			.leftJoin(toolAgg, eq(toolAgg.chatId, s.chat.id))
			.where(where)
			.groupBy(sql`coalesce(${s.projectMember.role}, 'Former member')`)
			.execute(),

		db
			.with(msgAgg, feedbackAgg, toolAgg)
			.select({
				noToolsUsed:
					sql<number>`sum(case when ${toolErrorCountExpr} = 0 and ${toolAvailableCountExpr} = 0 then 1 else 0 end)`.as(
						'noToolsUsed',
					),
				toolsNoErrors:
					sql<number>`sum(case when ${toolErrorCountExpr} = 0 and ${toolAvailableCountExpr} > 0 then 1 else 0 end)`.as(
						'toolsNoErrors',
					),
				toolsWithErrors: sql<number>`sum(case when ${toolErrorCountExpr} > 0 then 1 else 0 end)`.as(
					'toolsWithErrors',
				),
			})
			.from(s.chat)
			.innerJoin(s.user, eq(s.chat.userId, s.user.id))
			.leftJoin(s.projectMember, facetMemberJoin)
			.leftJoin(msgAgg, eq(msgAgg.chatId, s.chat.id))
			.leftJoin(feedbackAgg, eq(feedbackAgg.chatId, s.chat.id))
			.leftJoin(toolAgg, eq(toolAgg.chatId, s.chat.id))
			.where(where)
			.execute(),
	]);

	return formatProjectChatsFacets(userNamesRows, userRolesRows, toolStateRow);
}

function formatProjectChatsFacets(
	userNamesRows: { userName: string; count: number }[],
	userRolesRows: { userRole: UserRole | null; count: number }[],
	toolStateRow: { noToolsUsed: number; toolsNoErrors: number; toolsWithErrors: number } | undefined,
): ListProjectChatsResponse['facets'] {
	return {
		userNames: userNamesRows
			.map((r) => r.userName)
			.filter((v): v is string => !!v)
			.sort((a, b) => a.localeCompare(b)),
		userRoles: userRolesRows
			.map((r) => r.userRole ?? 'Former member')
			.filter((v): v is UserRole | 'Former member' => v != null)
			.sort((a, b) => a.localeCompare(b)),
		userNameCounts: Object.fromEntries(
			userNamesRows.filter((r) => !!r.userName).map((r) => [String(r.userName), Number(r.count ?? 0)]),
		),
		userRoleCounts: Object.fromEntries(
			userRolesRows.filter((r) => !!r.userRole).map((r) => [String(r.userRole), Number(r.count ?? 0)]),
		),
		toolState: {
			noToolsUsed: Number(toolStateRow?.noToolsUsed ?? 0),
			toolsNoErrors: Number(toolStateRow?.toolsNoErrors ?? 0),
			toolsWithErrors: Number(toolStateRow?.toolsWithErrors ?? 0),
		},
	};
}

export async function upsertSystemExampleProject(projectPath: string): Promise<DBProject> {
	const project = {
		id: SYSTEM_EXAMPLE_PROJECT_ID,
		orgId: null,
		name: 'Jaffle Shop',
		type: 'local' as const,
		path: projectPath,
	};
	return dbConfig.dialect === Dialect.Postgres
		? db.transaction((transaction) => upsertPostgresSystemExampleProject(project, transaction))
		: db.transaction((transaction) => {
				const [stored] = transaction
					.insert(s.project)
					.values(project)
					.onConflictDoUpdate({
						target: s.project.id,
						set: {
							name: project.name,
							path: project.path,
						},
					})
					.returning()
					.all();
				transaction.insert(s.userGroup).values(defaultUserGroupValues(stored.id)).onConflictDoNothing().run();
				return stored;
			});
}

async function upsertPostgresSystemExampleProject(project: NewProject, transaction: DBTransaction): Promise<DBProject> {
	const [stored] = await transaction
		.insert(s.project)
		.values(project)
		.onConflictDoUpdate({
			target: s.project.id,
			set: {
				name: project.name,
				path: project.path,
			},
		})
		.returning()
		.execute();
	await transaction.insert(s.userGroup).values(defaultUserGroupValues(stored.id)).onConflictDoNothing().execute();
	return stored;
}
