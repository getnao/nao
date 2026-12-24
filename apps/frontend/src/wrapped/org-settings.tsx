import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { SettingsCard } from '@/components/ui/settings-card';
import { SettingsToggleRow } from '@/components/ui/settings-toggle-row';
import { trpc } from '@/main';

/** Shown to organization admins only. */
export function OrgWrappedSettings() {
	const queryClient = useQueryClient();
	const { data: availability } = useQuery(trpc.wrapped.getAvailability.queryOptions());
	const setEnabled = useMutation(
		trpc.wrapped.setEnabled.mutationOptions({
			onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.wrapped.getAvailability.queryKey() }),
		}),
	);

	if (!availability) {
		return null;
	}

	return (
		<SettingsCard title='Availability' divide>
			<SettingsToggleRow
				id='wrapped-enabled'
				label='Show Analysed to members'
				description={
					availability.canToggle
						? 'When off, the home banner and invitation disappear and the Analysed page stays closed.'
						: 'Analysed is always on. Turning it off requires an Enterprise license.'
				}
				checked={availability.enabled}
				onCheckedChange={(enabled) => setEnabled.mutate({ enabled })}
				disabled={!availability.canToggle || setEnabled.isPending}
			/>
			{setEnabled.error && <p className='py-2 text-xs text-destructive'>{setEnabled.error.message}</p>}
		</SettingsCard>
	);
}
