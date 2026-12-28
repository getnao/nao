import { useQuery } from '@tanstack/react-query';

import { usePermissions } from './use-permissions';
import { trpc } from '@/main';

export function useCanUseAdminMode(): boolean {
	const { canChatWithNaoData } = usePermissions();
	const config = useQuery(trpc.system.getPublicConfig.queryOptions());
	return canChatWithNaoData && config.data?.adminModeEnabled === true;
}
