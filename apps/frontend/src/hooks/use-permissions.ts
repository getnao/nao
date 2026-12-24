import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import type { UserRole } from '@nao/shared/types';
import { useMcpAppViewer } from '@/lib/mcp-app-session';
import { trpc } from '@/main';

export function usePermissions() {
	const project = useQuery(trpc.project.getCurrent.queryOptions());
	const isInConversation = !!useMcpAppViewer();
	const org = useQuery({ ...trpc.organization.get.queryOptions(), enabled: !isInConversation });
	const role = project.data?.userRole as UserRole | undefined;

	return useMemo(
		() => ({
			role,
			isAdmin: role === 'admin',
			isUser: role === 'user',
			isViewer: role === 'viewer',
			isContextAdmin: role === 'context_admin',
			isOrgAdmin: org.data?.role === 'admin',
			canSendMessages: role === 'admin' || role === 'user' || role === 'context_admin',
			canShare: role === 'admin' || role === 'user' || role === 'context_admin',
			canEditSettings: role === 'admin',
			canInvite: role === 'admin',
			canViewUsage: role === 'admin' || role === 'user' || role === 'context_admin',
			canViewAllUsage: role === 'admin',
			canViewChatReplay: role === 'admin' || role === 'context_admin',
			canViewRecommendations: role === 'admin' || role === 'context_admin',
			canChatWithNaoData: role === 'admin' || role === 'context_admin',
			canManageTests: role === 'admin' || role === 'context_admin',
			canExploreContext: role === 'admin' || role === 'context_admin',
			canStartNewChat: role !== 'viewer' && !!role,
			canViewSharedObjects: !!role,
		}),
		[role, org.data?.role],
	);
}

export type Permissions = ReturnType<typeof usePermissions>;
export type PermissionKey = keyof Omit<Permissions, 'role'>;
