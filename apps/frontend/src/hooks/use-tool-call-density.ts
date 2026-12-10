import { useCallback } from 'react';
import type { ToolCallDensity } from '@nao/shared/types';
import { useChatView } from '@/contexts/chat-view';
import { useEffectiveUserGroupFeatures } from '@/hooks/use-effective-user-group-features';
import { useUserPreferences } from '@/hooks/use-user-preferences';
import { getEffectiveToolCallDensity } from '@/lib/effective-user-group-features';

export const useToolCallDensity = () => {
	const { toolCallDensityPolicy, isLoading: isPolicyLoading } = useEffectiveUserGroupFeatures();
	const { toolCallDensity: viewDensity } = useChatView();
	const { preferences, isSignedIn, updatePreferences } = useUserPreferences();

	const storedDensity = preferences.data?.toolCallDensity;
	const density = viewDensity ?? getEffectiveToolCallDensity(storedDensity, toolCallDensityPolicy);
	const isLoading = isPolicyLoading || (isSignedIn && preferences.isPending);
	const canChange = !isPolicyLoading && toolCallDensityPolicy.canChange;

	const setDensity = useCallback(
		(toolCallDensity: ToolCallDensity) => {
			if (!canChange) {
				return;
			}
			updatePreferences({ toolCallDensity });
		},
		[canChange, updatePreferences],
	);

	return [density, setDensity, { canChange, isLoading }] as const;
};
