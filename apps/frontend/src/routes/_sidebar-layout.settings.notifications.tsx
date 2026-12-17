import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { Inbox, Mail } from 'lucide-react';
import type { NotificationChannel, NotificationSettingKindId } from '@nao/shared/types';

import SlackIcon from '@/components/icons/slack.svg';
import { SettingsCard, SettingsPageWrapper } from '@/components/ui/settings-card';
import { Switch } from '@/components/ui/switch';
import { usePermissions } from '@/hooks/use-permissions';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

type ChannelState = 'on' | 'off' | 'mixed';

const CHANNELS: { id: NotificationChannel; label: string; icon: React.ReactNode }[] = [
	{ id: 'in_app', label: 'Inbox', icon: <Inbox className='size-3.5' /> },
	{ id: 'email', label: 'Email', icon: <Mail className='size-3.5' /> },
	{ id: 'slack', label: 'Slack', icon: <SlackIcon className='size-3.5' /> },
];

const ROW_CLASSES = 'grid grid-cols-[minmax(0,1fr)_repeat(3,3.5rem)] items-center gap-x-2 px-2';

export const Route = createFileRoute('/_sidebar-layout/settings/notifications')({
	component: NotificationsPage,
	staticData: {
		title: 'Notifications',
	},
});

function NotificationsPage() {
	const queryClient = useQueryClient();
	const { isAdmin } = usePermissions();
	const preferences = useQuery(trpc.notification.getPreferences.queryOptions());
	const preferencesQueryKey = trpc.notification.getPreferences.queryKey();

	const setChannel = useMutation(
		trpc.notification.setChannel.mutationOptions({
			onMutate: async (input) => {
				await queryClient.cancelQueries({ queryKey: preferencesQueryKey });
				const previous = queryClient.getQueryData(preferencesQueryKey);
				queryClient.setQueryData(preferencesQueryKey, (current) => {
					if (!current) {
						return current;
					}
					return {
						...current,
						kinds: current.kinds.map((kind) =>
							kind.id === input.kindId
								? { ...kind, channels: { ...kind.channels, [input.channel]: input.enabled } }
								: kind,
						),
					};
				});
				return { previous };
			},
			onError: (_error, _input, context) => {
				if (context?.previous) {
					queryClient.setQueryData(preferencesQueryKey, context.previous);
				}
			},
			onSettled: () => queryClient.invalidateQueries({ queryKey: preferencesQueryKey }),
		}),
	);
	const setAllForChannel = useMutation(
		trpc.notification.setAllForChannel.mutationOptions({
			onMutate: async (input) => {
				await queryClient.cancelQueries({ queryKey: preferencesQueryKey });
				const previous = queryClient.getQueryData(preferencesQueryKey);
				queryClient.setQueryData(preferencesQueryKey, (current) => {
					if (!current) {
						return current;
					}
					return {
						...current,
						kinds: current.kinds.map((kind) =>
							kind.inboxLocked && input.channel === 'in_app'
								? kind
								: { ...kind, channels: { ...kind.channels, [input.channel]: input.enabled } },
						),
					};
				});
				return { previous };
			},
			onError: (_error, _input, context) => {
				if (context?.previous) {
					queryClient.setQueryData(preferencesQueryKey, context.previous);
				}
			},
			onSettled: () => queryClient.invalidateQueries({ queryKey: preferencesQueryKey }),
		}),
	);

	const kinds = (preferences.data?.kinds ?? []).filter((kind) => isAdmin || kind.id !== 'budgets');

	function getChannelState(channel: NotificationChannel): ChannelState {
		const toggleable = kinds.filter((kind) => !(kind.inboxLocked && channel === 'in_app'));
		const enabledCount = toggleable.filter((kind) => kind.channels[channel]).length;
		if (enabledCount === 0) {
			return 'off';
		}
		return enabledCount === toggleable.length ? 'on' : 'mixed';
	}

	function isUnavailable(channel: NotificationChannel): boolean {
		return channel === 'email' && preferences.data?.emailAvailable === false;
	}

	return (
		<SettingsPageWrapper>
			<div className='flex flex-col gap-5'>
				<div>
					<h1 className='text-lg font-semibold text-foreground'>Notifications</h1>
					<p className='text-sm text-muted-foreground'>Choose what reaches you, and where.</p>
				</div>
				<div className='flex flex-col gap-12'>
					<SettingsCard
						title='What you get'
						description='Requests and problems with your own work always stay in the Inbox.'
					>
						<div className='flex flex-col'>
							<div className={cn(ROW_CLASSES, 'border-b border-border pb-2')}>
								<span />
								{CHANNELS.map((channel) => (
									<div key={channel.id} className='flex flex-col items-center gap-0.5'>
										<span className='flex items-center gap-1 text-xs font-medium text-muted-foreground'>
											{channel.icon}
											{channel.label}
										</span>
										{isUnavailable(channel.id) && (
											<span className='text-[10px] text-muted-foreground'>Not set up</span>
										)}
									</div>
								))}
							</div>
							<div className={cn(ROW_CLASSES, 'my-2 rounded-lg bg-muted/50 py-2.5')}>
								<div className='min-w-0'>
									<p className='text-sm font-medium text-foreground'>All types</p>
									<p className='text-xs text-muted-foreground'>
										Turn a channel on or off for everything below.
									</p>
								</div>
								{CHANNELS.map((channel) => {
									const state = getChannelState(channel.id);
									return (
										<div key={channel.id} className='flex justify-center'>
											<Switch
												checked={state === 'on'}
												mixed={state === 'mixed'}
												disabled={!preferences.data || isUnavailable(channel.id)}
												aria-label={`All types, ${channel.label}`}
												onCheckedChange={(enabled) =>
													setAllForChannel.mutate({ channel: channel.id, enabled })
												}
											/>
										</div>
									);
								})}
							</div>
							<div className='flex flex-col divide-y divide-border'>
								{kinds.map((kind) => (
									<div key={kind.id} className={cn(ROW_CLASSES, 'py-3')}>
										<div className='min-w-0'>
											<p className='text-sm font-medium text-foreground'>{kind.label}</p>
											<p className='text-xs text-muted-foreground'>{kind.description}</p>
										</div>
										{CHANNELS.map((channel) => (
											<div key={channel.id} className='flex justify-center'>
												<Switch
													checked={kind.channels[channel.id]}
													disabled={
														(kind.inboxLocked && channel.id === 'in_app') ||
														isUnavailable(channel.id) ||
														!preferences.data
													}
													aria-label={`${kind.label}, ${channel.label}`}
													onCheckedChange={(enabled) =>
														setChannel.mutate({
															kindId: kind.id as NotificationSettingKindId,
															channel: channel.id,
															enabled,
														})
													}
												/>
											</div>
										))}
									</div>
								))}
							</div>
						</div>
					</SettingsCard>
				</div>
			</div>
		</SettingsPageWrapper>
	);
}
