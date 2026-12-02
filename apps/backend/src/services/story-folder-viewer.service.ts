import type { UserRole } from '@nao/shared/types';

import * as projectQueries from '../queries/project.queries';
import type { FolderViewer } from '../queries/story-folder.queries';
import * as userGroupQueries from '../queries/user-group.queries';
import { getActiveGroupImpersonation, listLockedUserGroupIds } from './user-group-availability.service';

/**
 * Locked groups grant nothing, so they do not open their team folders either.
 * An impersonating admin sees the folders of a regular member of the impersonated groups.
 */
export async function getFolderViewer(
	projectId: string,
	userId: string,
	role?: UserRole | null,
): Promise<FolderViewer> {
	const [userRole, memberGroupIds, impersonatedGroupIds, lockedGroupIds] = await Promise.all([
		role === undefined ? projectQueries.getUserRoleInProject(projectId, userId) : role,
		listMemberGroupIds(projectId, userId),
		getActiveGroupImpersonation(projectId, userId),
		listLockedUserGroupIds(projectId),
	]);
	const lockedGroupIdSet = new Set(lockedGroupIds);
	const groupIds = new Set(
		(impersonatedGroupIds ?? memberGroupIds).filter((groupId) => !lockedGroupIdSet.has(groupId)),
	);
	return { userId, isAdmin: userRole === 'admin', isViewer: userRole === 'viewer', groupIds };
}

async function listMemberGroupIds(projectId: string, userId: string): Promise<string[]> {
	const [manualMemberships, ssoMemberships] = await Promise.all([
		userGroupQueries.listUserGroupMemberships(projectId),
		userGroupQueries.listUserGroupSsoMemberships(projectId),
	]);
	return [...manualMemberships, ...ssoMemberships]
		.filter((membership) => membership.userId === userId)
		.map((membership) => membership.groupId);
}
