import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SidebarMode, UserPreferences } from '@nao/shared/types';
import { useSession } from '@/lib/auth-client';
import { trpc } from '@/main';

const PREFERENCES_STALE_TIME_MS = 5 * 60 * 1000;

export const useSidebarMode = () => {
	const { data: session } = useSession();
	const queryClient = useQueryClient();
	const preferencesQueryKey = trpc.user.getPreferences.queryKey();

	const preferences = useQuery({
		...trpc.user.getPreferences.queryOptions(),
		enabled: !!session?.user,
		staleTime: PREFERENCES_STALE_TIME_MS,
	});

	const { mutate: updatePreferences } = useMutation(
		trpc.user.updatePreferences.mutationOptions({
			onMutate: async ({ sidebarMode }) => {
				await queryClient.cancelQueries({ queryKey: preferencesQueryKey });
				queryClient.setQueryData(
					preferencesQueryKey,
					(prev: UserPreferences | undefined): UserPreferences => ({ ...prev, sidebarMode }),
				);
			},
			onSettled: () => queryClient.invalidateQueries({ queryKey: preferencesQueryKey }),
		}),
	);

	const setSidebarMode = useCallback(
		(sidebarMode: SidebarMode) => updatePreferences({ sidebarMode }),
		[updatePreferences],
	);

	return [preferences.data?.sidebarMode ?? 'classic', setSidebarMode] as const;
};
