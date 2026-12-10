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
	if (await isProjectDeactivated(projectId)) {
		return null;
	}
	const member = await getProjectMember(projectId, userId);
	if (member) {
		return member.role;
	}

	if (isOpenProject(projectId)) {
		return 'viewer';
	}

	const project = await getProjectById(projectId);
	if (!project?.orgId) {
		return null;
	}

	const [orgMember] = await db
		.select({ userId: s.orgMember.userId, role: s.orgMember.role })
		.from(s.orgMember)
		.where(and(eq(s.orgMember.orgId, project.orgId), eq(s.orgMember.userId, userId)))
		.limit(1)
		.execute();

	return orgMember ? orgMember.role : null;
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
 * A selected project the user cannot access is swapped for their default one, so a stale selection still
 * loads the app. A write must not follow that swap: `fallbackWhenInaccessible: false` answers null instead.
 */
export const getProjectByUserId = async (
	userId: string,
	selectedProjectId?: string | null,
	{ fallbackWhenInaccessible = true }: { fallbackWhenInaccessible?: boolean } = {},
): Promise<DBProject | null> => {
	if (isCloud || (await isSelfHostedMultiProjectEnabled())) {
		const projects = await listUserProjects(userId);
		if (selectedProjectId) {
			const selectedProject = projects.find((project) => project.id === selectedProjectId);
			if (selectedProject || !fallbackWhenInaccessible) {
				return selectedProject ?? null;
			}
		}
		return projects.find((project) => project.path === getDefaultProjectPath()) ?? projects[0] ?? null;
	}

	const project = await getDefaultProject();
	if (!project) {
		return null;
	}

	const role = await getUserRoleInProject(project.id, userId);
	return role ? project : null;
};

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

const feedbackExpr = <T extends number | string>(vote: 'up' | 'down', aggregate: SQL<T>) => sql<T>`
	(
	select ${aggregate}
	from ${s.messageFeedback}
	inner join ${s.chatMessage} on ${s.chatMessage.id} = ${s.messageFeedback.messageId}
	where ${s.chatMessage.chatId} = ${s.chat.id}
		and ${s.chatMessage.supersededAt} is null
		and ${s.messageFeedback.vote} = ${vote}
	)
`;

const countToolState = (state: 'output-error' | 'output-available') => sql<number>`
	(
		select count(*)
		from ${s.chatMessage}
		inner join ${s.messagePart} on ${s.messagePart.messageId} = ${s.chatMessage.id}
		where ${s.chatMessage.chatId} = ${s.chat.id}
		and ${s.chatMessage.supersededAt} is null
		and ${s.messagePart.toolState} = ${state}
	)
`;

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

	const numberOfMessagesExpr = sql<number>`
		(
			select count(*)
			from ${s.chatMessage}
			where ${s.chatMessage.chatId} = ${s.chat.id}
				and ${s.chatMessage.supersededAt} is null
		)
	`;

	const totalTokensExpr = sql<number>`
		(
			select coalesce(sum(${s.chatMessage.totalTokens}), 0)
			from ${s.chatMessage}
			where ${s.chatMessage.chatId} = ${s.chat.id}
				and ${s.chatMessage.supersededAt} is null
		)
	`;

	const cacheReadTokensExpr = sql<number>`
		(
			select coalesce(sum(${s.chatMessage.inputCacheReadTokens}), 0)
			from ${s.chatMessage}
			where ${s.chatMessage.chatId} = ${s.chat.id}
				and ${s.chatMessage.supersededAt} is null
		)
	`;

	const costLookup = await createCostLookup(projectId);
	const estimatedByokCostExpr = sql<number>`
		(
			select coalesce(sum(${TOTAL_COST_EXPR}), 0)
			from ${s.chatMessage}
			left join ${costLookup.table} on ${costLookup.joinCondition}
			where ${s.chatMessage.chatId} = ${s.chat.id}
				and ${s.chatMessage.supersededAt} is null
				and ${s.chatMessage.llmProvider} <> ${'nao'}
		)
	`;
	const managedCreditsCostExpr = sql<number>`
		(
			select coalesce(sum(${s.managedAiUsage.customerChargeMicroUsd}), 0) / 1000000.0
			from ${s.managedAiUsage}
			where ${s.managedAiUsage.chatId} = ${s.chat.id}
				and ${eq(s.managedAiUsage.isManaged, true)}
		)
	`;
	const totalCostExpr = sql<number>`${estimatedByokCostExpr} + ${managedCreditsCostExpr}`;

	const downvotesExpr = feedbackExpr('down', sql<number>`count(*)`);
	const upvotesExpr = feedbackExpr('up', sql<number>`count(*)`);
	const feedbackTextExpr = feedbackExpr(
		'down',
		dbConfig.dialect === Dialect.Postgres
			? sql<string>`coalesce(string_agg(${s.messageFeedback.explanation}, ' '), '')`
			: sql<string>`coalesce(group_concat(${s.messageFeedback.explanation}, ' '), '')`,
	);

	const toolErrorCountExpr = countToolState('output-error');
	const toolAvailableCountExpr = countToolState('output-available');
	const sourceExpr = sql<string | null>`(
		select source_message.source
		from ${s.chatMessage} as source_message
		where source_message.chat_id = ${s.chat.id}
			and source_message.role = 'user'
			and source_message.superseded_at is null
		order by source_message.created_at asc
		limit 1
	)`;

	const baseWhereClauses = [eq(s.chat.projectId, projectId), isNull(s.chat.deletedAt)];

	if (updatedAtFilter) {
		if (updatedAtFilter.mode === 'single') {
			baseWhereClauses.push(gte(s.chat.updatedAt, toUtcDayStart(updatedAtFilter.value)));
			baseWhereClauses.push(lte(s.chat.updatedAt, toUtcDayEnd(updatedAtFilter.value)));
		} else {
			baseWhereClauses.push(gte(s.chat.updatedAt, toUtcDayStart(updatedAtFilter.start)));
			baseWhereClauses.push(lte(s.chat.updatedAt, toUtcDayEnd(updatedAtFilter.end)));
		}
	}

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
	const filterWhereClauses: SQL<unknown>[] = [];
	if (author) {
		const like = toContainsLikePattern(author);
		filterWhereClauses.push(
			sql`(lower(${s.user.name}) like ${like} escape '\\' or lower(${s.user.email}) like ${like} escape '\\')`,
		);
	}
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

		if (filter.id === 'userName') {
			const expr = or(...filter.values.map((v) => eq(s.user.name, v)));
			if (expr) {
				filterWhereClauses.push(expr);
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
				filterWhereClauses.push(expr);
			}
		} else if (filter.id === 'source') {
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

	const chatRows = await db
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
		.where(where)
		.orderBy(...orderBy)
		.limit(pageSize)
		.offset(page * pageSize)
		.execute();

	const [{ total }] = await db
		.select({ total: sql<number>`count(*)`.as('total') })
		.from(s.chat)
		.innerJoin(s.user, eq(s.chat.userId, s.user.id))
		.leftJoin(s.projectMember, projectMemberJoin)
		.where(where)
		.execute();

	const facets = await loadProjectChatsFacets({
		projectId,
		where: baseWhere,
		toolErrorCountExpr,
		toolAvailableCountExpr,
	});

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
};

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

async function loadProjectChatsFacets(args: {
	projectId: string;
	where: SQL<unknown>;
	toolErrorCountExpr: ReturnType<typeof sql<number>>;
	toolAvailableCountExpr: ReturnType<typeof sql<number>>;
}): Promise<ListProjectChatsResponse['facets']> {
	const { projectId, where, toolErrorCountExpr, toolAvailableCountExpr } = args;

	const facetMemberJoin = buildMemberJoin(projectId);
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
			.where(where)
			.execute(),
	]);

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
