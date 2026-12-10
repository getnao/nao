import { useCallback, useEffect } from 'react';
import type { SidebarMode } from '@nao/shared/types';
import { useUserPreferences } from '@/hooks/use-user-preferences';
import { createLocalStorage } from '@/lib/local-storage';

/** The last known mode, shown while the preferences load so the sidebar does not flash the other mode. */
const lastSidebarModeStorage = createLocalStorage<SidebarMode>('nao-sidebar-mode', 'classic');

export const useSidebarMode = () => {
	const { preferences, updatePreferences } = useUserPreferences();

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
