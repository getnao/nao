import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_CHAT_PANEL_SECTIONS } from '@nao/shared/types';
import type { ChatPanelSection, UserPreferences } from '@nao/shared/types';
import { useSession } from '@/lib/auth-client';
import { trpc } from '@/main';

const PREFERENCES_STALE_TIME_MS = 5 * 60 * 1000;

/** The signed-in user's preferences, updated optimistically. */
export const useUserPreferences = () => {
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
			onMutate: async (update) => {
				await queryClient.cancelQueries({ queryKey: preferencesQueryKey });
				const previous = queryClient.getQueryData(preferencesQueryKey);
				queryClient.setQueryData(
					preferencesQueryKey,
					(prev: UserPreferences | undefined): UserPreferences => ({ ...prev, ...update }),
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

	return { preferences, isSignedIn: !!session?.user, updatePreferences };
};

/** What the panel beside a chat shows: its stories, queries, files and context window usage. */
export const useChatPanelSections = () => {
	const { preferences, updatePreferences } = useUserPreferences();
	const sections = preferences.data?.chatPanelSections ?? DEFAULT_CHAT_PANEL_SECTIONS;

	const setSections = useCallback(
		(chatPanelSections: ChatPanelSection[]) => updatePreferences({ chatPanelSections }),
		[updatePreferences],
	);

	return [sections, setSections] as const;
};
