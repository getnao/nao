import { FREE_CUSTOM_USER_GROUP_LIMIT } from '@nao/shared';

import { getActualUserRoleInProject } from '../queries/project.queries';
import * as userGroupQueries from '../queries/user-group.queries';
import { getImpersonatedGroupIds } from '../queries/user-group-impersonation.queries';
import { hasFeature, LICENSE_FEATURES } from './license.service';

export const LOCKED_USER_GROUP_MESSAGE =
	'This user group is inactive on the free plan. Upgrade to Enterprise to reactivate its saved settings.';

export interface LockedUserGroupSummary {
	id: string;
	projectId: string;
	name: string;
	isDefault: false;
	isLocked: true;
	createdAt: Date;
	updatedAt: Date;
}

export type AvailableUserGroup = (userGroupQueries.UserGroup & { isLocked: false }) | LockedUserGroupSummary;

export interface AvailableUserGroupOverview {
	users: userGroupQueries.UserGroupOverview['users'];
	groups: AvailableUserGroup[];
	memberships: userGroupQueries.UserGroupOverview['memberships'];
	ssoMemberships: userGroupQueries.UserGroupOverview['ssoMemberships'];
}

export async function getAvailableUserGroupOverview(projectId: string): Promise<AvailableUserGroupOverview> {
	const overview = await userGroupQueries.getUserGroupOverview(projectId);
	const groups = await applyCurrentUserGroupAvailability(projectId, overview.groups);
	const activeGroupIds = getActiveUserGroupIds(groups);

	return {
		...overview,
		groups,
		memberships: overview.memberships.filter(({ groupId }) => activeGroupIds.has(groupId)),
		ssoMemberships: overview.ssoMemberships.filter(({ groupId }) => activeGroupIds.has(groupId)),
	};
}

export async function listActiveUserGroups(projectId: string): Promise<userGroupQueries.UserGroup[]> {
	const groups = await listUserGroupsWithAvailability(projectId);
	return groups.filter((group): group is userGroupQueries.UserGroup & { isLocked: false } => !group.isLocked);
}

/** Locked groups keep their saved shares, but grant nothing until the plan reactivates them. */
export async function listLockedUserGroupIds(projectId: string): Promise<string[]> {
	return lockedCustomGroupIds(projectId, await userGroupQueries.listCustomUserGroupSummaries(projectId));
}

/** One query for every project of the user; the license is only checked where groups exceed the free limit. */
export async function listLockedUserGroupIdsOfMember(userId: string): Promise<string[]> {
	const groups = await userGroupQueries.listCustomUserGroupSummariesAroundMember(userId);
	const groupsByProject = groupByProject(groups);
	const lockedGroupIds = await Promise.all(
		[...groupsByProject].map(([projectId, projectGroups]) => lockedCustomGroupIds(projectId, projectGroups)),
	);
	return lockedGroupIds.flat();
}

export async function resolveAvailableUserGroupAccess(
	projectId: string,
	userId: string,
): Promise<userGroupQueries.EffectiveUserGroupAccess> {
	const [groups, impersonatedGroupIds] = await Promise.all([
		listUserGroupsWithAvailability(projectId),
		getActiveGroupImpersonation(projectId, userId),
	]);
	const activeGroups = groups.filter(
		(group): group is userGroupQueries.UserGroup & { isLocked: false } => !group.isLocked,
	);
	return userGroupQueries.resolveUserGroupAccess(
		projectId,
		userId,
		new Set(activeGroups.map((group) => group.id)),
		impersonatedGroupIds,
		activeGroups,
	);
}

/** A stored impersonation only counts while its owner is still an admin, so a demoted admin keeps no borrowed access. */
export async function getActiveGroupImpersonation(projectId: string, userId: string): Promise<string[] | null> {
	const groupIds = await getImpersonatedGroupIds(projectId, userId);
	if (!groupIds) {
		return null;
	}
	return (await getActualUserRoleInProject(projectId, userId)) === 'admin' ? groupIds : null;
}

export async function assertUserGroupManageable(projectId: string, groupId: string): Promise<void> {
	const group = (await listUserGroupsWithAvailability(projectId)).find((candidate) => candidate.id === groupId);
	if (group?.isLocked) {
		throw new userGroupQueries.UserGroupQueryError('FORBIDDEN', LOCKED_USER_GROUP_MESSAGE);
	}
}

export async function validateAssignableUserGroupIds(projectId: string, groupIds: string[]): Promise<string[]> {
	const uniqueGroupIds = [...new Set(groupIds)];
	const groups = await listUserGroupsWithAvailability(projectId);
	const groupsById = new Map(groups.map((group) => [group.id, group]));
	if (uniqueGroupIds.some((groupId) => groupsById.get(groupId)?.isLocked)) {
		throw new userGroupQueries.UserGroupQueryError('FORBIDDEN', LOCKED_USER_GROUP_MESSAGE);
	}
	return userGroupQueries.validateAssignableUserGroupIds(projectId, uniqueGroupIds);
}

export async function applyCurrentUserGroupAvailability(
	projectId: string,
	groups: userGroupQueries.UserGroup[],
): Promise<AvailableUserGroup[]> {
	groups = groups.filter((group) => group.archivedAt === null || group.archivedAt === undefined);
	if (await hasFeature(LICENSE_FEATURES.userGroups, { projectId })) {
		return groups.map((group) => ({ ...group, isLocked: false }));
	}

	const activeCustomGroupIds = new Set(
		sortOldestFirst(groups.filter((group) => !group.isDefault))
			.slice(0, FREE_CUSTOM_USER_GROUP_LIMIT)
			.map((group) => group.id),
	);

	return groups.map((group) =>
		group.isDefault || activeCustomGroupIds.has(group.id)
			? { ...group, isLocked: false }
			: {
					id: group.id,
					projectId: group.projectId,
					name: group.name,
					isDefault: false,
					isLocked: true,
					createdAt: group.createdAt,
					updatedAt: group.updatedAt,
				},
	);
}

async function lockedCustomGroupIds(
	projectId: string,
	customGroups: userGroupQueries.CustomUserGroupSummary[],
): Promise<string[]> {
	if (customGroups.length <= FREE_CUSTOM_USER_GROUP_LIMIT) {
		return [];
	}
	if (await hasFeature(LICENSE_FEATURES.userGroups, { projectId })) {
		return [];
	}
	return sortOldestFirst(customGroups)
		.slice(FREE_CUSTOM_USER_GROUP_LIMIT)
		.map((group) => group.id);
}

function groupByProject(
	groups: userGroupQueries.CustomUserGroupSummary[],
): Map<string, userGroupQueries.CustomUserGroupSummary[]> {
	const groupsByProject = new Map<string, userGroupQueries.CustomUserGroupSummary[]>();
	for (const group of groups) {
		groupsByProject.set(group.projectId, [...(groupsByProject.get(group.projectId) ?? []), group]);
	}
	return groupsByProject;
}

/** The free plan keeps the oldest custom groups active, so this order decides which ones it locks. */
function sortOldestFirst<Group extends { id: string; createdAt: Date }>(groups: Group[]): Group[] {
	return [...groups].sort(
		(left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id),
	);
}

async function listUserGroupsWithAvailability(projectId: string): Promise<AvailableUserGroup[]> {
	return applyCurrentUserGroupAvailability(projectId, await userGroupQueries.listUserGroups(projectId));
}

function getActiveUserGroupIds(groups: AvailableUserGroup[]): Set<string> {
	return new Set(groups.filter((group) => !group.isLocked).map((group) => group.id));
}
