import { useQuery } from '@tanstack/react-query';

import { trpc } from '@/main';

export function useContextGraphEnabled(): boolean {
	const config = useQuery(trpc.system.getPublicConfig.queryOptions());
	return config.data?.betaContextGraphEnabled === true;
}
