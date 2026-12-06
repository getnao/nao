import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { UserRole } from '@nao/shared/types';

import type { TeamMember } from '@/components/settings/team';
import { EditMemberDialog } from '@/components/settings/team/edit-member-dialog';
import { NewsletterSubscribeInlineForm } from '@/components/newsletter-subscribe';
import { signOut, useSession } from '@/lib/auth-client';
import { SettingsVersionInfo } from '@/components/settings/version-info';
import { useAuthRoute } from '@/hooks/use-auth-route';
import { clearLastSeen } from '@/hooks/use-last-seen';
import { chatDraftStore } from '@/stores/chat-drafts';
import { usePermissions } from '@/hooks/use-permissions';
import { UserProfileCard } from '@/components/settings/profile-card';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { soundNotificationStorage } from '@/hooks/use-stream-end-sound';
import { steerOnEnterStorage } from '@/components/chat-input-message-queue';
import { useToolCallDensity } from '@/hooks/use-tool-call-density';
import { ThemeSelector } from '@/components/settings/theme-selector';
import { SidebarModeSelector } from '@/components/settings/sidebar-mode-selector';
import { ChatPanelSectionsSelector } from '@/components/settings/chat-panel-sections-selector';
import { ToolCallDensitySetting } from '@/components/settings/tool-call-density-setting';
import { DangerZone } from '@/components/settings/danger-zone';
import { SettingsMemories } from '@/components/settings/memories';
import { TwoFactorSettings } from '@/components/settings/two-factor-settings';
import { SettingsCard, SettingsPageWrapper } from '@/components/ui/settings-card';
import { SettingsControlRow, SettingsToggleRow } from '@/components/ui/settings-toggle-row';
import { clearRequestAnswers } from '@/components/custom-story/story-request-answers';
import { getShortcutLabel } from '@/lib/keyboard-shortcuts';
import { trpc } from '@/main';

export const Route = createFileRoute('/_sidebar-layout/settings/account')({
	component: GeneralPage,
});

function GeneralPage() {
	const navigate = useNavigate();
	const { data: session, refetch } = useSession();
	const user = session?.user;
	const queryClient = useQueryClient();
	const { isAdmin, isViewer, role } = usePermissions();
	const [soundEnabled, setSoundEnabled] = useLocalStorage(soundNotificationStorage);
	const [steerOnEnter, setSteerOnEnter] = useLocalStorage(steerOnEnterStorage);
	const [toolCallDensity, setToolCallDensity, toolCallDensityState] = useToolCallDensity();

	const navigation = useAuthRoute();

	const [editOpen, setEditOpen] = useState(false);

	const modifyUser = useMutation(trpc.user.modify.mutationOptions());

	const editMember: TeamMember | null =
		user && editOpen
			? {
					id: user.id,
					name: user.name,
					email: user.email,
					role: role ?? 'user',
					status: 'active',
				}
			: null;

	const handleEdit = async (data: { userId: string; name?: string; newRole?: UserRole }) => {
		await modifyUser.mutateAsync(data);
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: trpc.project.listAllUsersWithRoles.queryKey() }),
			queryClient.invalidateQueries({ queryKey: trpc.project.getCurrent.queryKey() }),
		]);
		await refetch();
	};

	const handleSignOut = async () => {
		queryClient.clear();
		clearLastSeen();
		chatDraftStore.clear();
		clearRequestAnswers();
		await signOut({
			fetchOptions: {
				onSuccess: () => {
					navigate({ to: navigation });
				},
			},
		});
	};

	return (
		<SettingsPageWrapper>
			<div className='flex flex-col gap-5'>
				<div>
					<h1 className='text-lg font-semibold text-foreground'>Account</h1>
					<p className='text-sm text-muted-foreground'>Manage your account and session.</p>
				</div>
				<div className='flex flex-col gap-12'>
					<UserProfileCard
						name={user?.name}
						email={user?.email}
						onEdit={() => setEditOpen(true)}
						onSignOut={handleSignOut}
					/>

					<EditMemberDialog
						open={editOpen}
						onOpenChange={setEditOpen}
						member={editMember}
						isAdmin={isAdmin}
						roleScope='project'
						onSubmit={handleEdit}
					/>

					<SettingsCard title='General Settings' divide>
						<SettingsToggleRow
							id='sound-notification'
							label='Sound notification'
							description='Play a sound when the agent finishes responding.'
							checked={soundEnabled}
							onCheckedChange={setSoundEnabled}
						/>
						<SettingsToggleRow
							id='steer-on-enter'
							label='Enter steers the running agent'
							description={`While the agent runs, Enter steers it and ${getShortcutLabel('swap-steer-queue')} queues. Off: Enter queues and ${getShortcutLabel('swap-steer-queue')} steers.`}
							checked={steerOnEnter}
							onCheckedChange={setSteerOnEnter}
						/>
						<ToolCallDensitySetting
							value={toolCallDensity}
							onValueChange={setToolCallDensity}
							canChange={toolCallDensityState.canChange}
							isLoading={toolCallDensityState.isLoading}
						/>
						<SettingsControlRow
							label='Chat overview'
							description='What the panel beside a conversation shows.'
							control={<ChatPanelSectionsSelector />}
						/>
						<SettingsControlRow
							label='Sidebar'
							description='Classic lists your chats. Tasks sorts chats, shared chats and automation runs by what needs you.'
							control={<SidebarModeSelector />}
						/>
						<SettingsControlRow
							label='Theme'
							description='Choose how nao looks.'
							control={<ThemeSelector />}
						/>
						<SettingsControlRow
							label='Newsletter'
							description='Get product updates, release notes, and analytics agent tips.'
							control={<NewsletterSubscribeInlineForm initialEmail={user?.email} />}
						/>
					</SettingsCard>

					<TwoFactorSettings />

					<SettingsMemories isAdmin={isAdmin} />

					{!isViewer && <DangerZone />}
				</div>
			</div>
			{isAdmin && <SettingsVersionInfo />}
		</SettingsPageWrapper>
	);
}
