import { useCallback, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SidebarMode, UserPreferences } from '@nao/shared/types';
import { useSession } from '@/lib/auth-client';
import { createLocalStorage } from '@/lib/local-storage';
import { trpc } from '@/main';

const PREFERENCES_STALE_TIME_MS = 5 * 60 * 1000;

/** The last known mode, shown while the preferences load so the sidebar does not flash the other mode. */
const lastSidebarModeStorage = createLocalStorage<SidebarMode>('nao-sidebar-mode', 'classic');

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
				const previous = queryClient.getQueryData(preferencesQueryKey);
				queryClient.setQueryData(
					preferencesQueryKey,
					(prev: UserPreferences | undefined): UserPreferences => ({ ...prev, sidebarMode }),
				);
				return { previous };
			},
			onError: (_error, _variables, context) => {
				if (context) {
					queryClient.setQueryData(preferencesQueryKey, context.previous);
				}
			},
			onSettled: () => queryClient.invalidateQueries({ queryKey: preferencesQueryKey }),
		}),
	);

	const setSidebarMode = useCallback(
		(sidebarMode: SidebarMode) => updatePreferences({ sidebarMode }),
		[updatePreferences],
	);

	const storedMode = preferences.data?.sidebarMode;
	useEffect(() => {
		if (!storedMode) {
			return;
		}
		try {
			lastSidebarModeStorage.set(storedMode);
		} catch {
			// The server preference still applies when the browser cannot store the cache
		}
	}, [storedMode]);

	const sidebarMode = preferences.isSuccess ? (storedMode ?? 'classic') : lastSidebarModeStorage.get();
	return [sidebarMode, setSidebarMode] as const;
};
