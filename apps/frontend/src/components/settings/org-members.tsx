import { formatLocaleText } from '@/contexts/locale.provider';
import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Info, Plus } from 'lucide-react';
import { useCallback, useState } from 'react';
import { ORG_MEMBER_ROLES } from '@nao/shared/types';
import { randomUUID } from '@nao/shared/utils';
import type { UserRole } from '@nao/shared/types';

import type { CloudPlanOffer } from '@/components/settings/cloud-billing-plans';
import type { AddMemberOutcome, AddMembersRequest, TeamMember } from '@/components/settings/team';
import { CloudBillingChangeDialog } from '@/components/settings/cloud-billing-change-dialog';
import { formatCloudPlanPrice, getCloudPlanName, getCloudPlanOffers } from '@/components/settings/cloud-billing-plans';
import { AddMemberDialog, NewCredentialsDialog, RemoveMemberDialog, TeamMembersList } from '@/components/settings/team';
import { EditMemberDialog } from '@/components/settings/team/edit-member-dialog';
import { Button } from '@/components/ui/button';
import { ConfirmationDialog } from '@/components/ui/confirmation-dialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { SettingsCard } from '@/components/ui/settings-card';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { useIsCloud } from '@/hooks/use-nao-mode';
import { useConfirmCloudBillingChange } from '@/hooks/use-organization-billing';
import { usePermissions } from '@/hooks/use-permissions';
import { useSession } from '@/lib/auth-client';
import { trpc } from '@/main';

export function OrgMembers() {
	const { t: translateSettingsText } = useLocale();
	const { t } = useLocale();
	const { data: session } = useSession();
	const queryClient = useQueryClient();
	const membersQuery = useQuery(trpc.organization.getMembers.queryOptions());
	const userCountsQuery = useQuery(trpc.organization.getUserCounts.queryOptions());
	const { isOrgAdmin } = usePermissions();
	const isCloud = useIsCloud();

	const [isAddOpen, setIsAddOpen] = useState(false);
	const [editMember, setEditMember] = useState<TeamMember | null>(null);
	const [removeMember, setRemoveMember] = useState<TeamMember | null>(null);
	const [resetPasswordMember, setResetPasswordMember] = useState<TeamMember | null>(null);
	const [resetPasswordError, setResetPasswordError] = useState<string | null>(null);
	const [credentials, setCredentials] = useState<{ email: string; password: string } | null>(null);
	const [resetTwoFactorMember, setResetTwoFactorMember] = useState<TeamMember | null>(null);
	const [seatOffer, setSeatOffer] = useState<SeatOffer | null>(null);

	const invalidateMembers = useCallback(() => {
		queryClient.invalidateQueries({ queryKey: trpc.organization.getMembers.queryKey() });
	}, [queryClient]);

	const addMember = useMutation(trpc.organization.addMember.mutationOptions());
	const modifyMember = useMutation(trpc.organization.modifyMember.mutationOptions());
	const removeOrgMember = useMutation(trpc.organization.removeMember.mutationOptions());
	const resetPassword = useMutation(trpc.organization.resetMemberPassword.mutationOptions());
	const previewMemberSeat = useMutation(trpc.billing.previewAddMemberWithSeat.mutationOptions());
	const confirmMemberSeat = useConfirmCloudBillingChange(() =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: trpc.organization.getMembers.queryKey() }),
			queryClient.invalidateQueries({ queryKey: trpc.billing.getAccess.queryKey() }),
			queryClient.invalidateQueries({ queryKey: trpc.billing.getStatus.queryKey() }),
		]),
	);
	const resetTwoFactor = useMutation(
		trpc.organization.resetMemberTwoFactor.mutationOptions({
			onSuccess: () => {
				invalidateMembers();
				closeResetTwoFactorDialog();
			},
		}),
	);

	const members: TeamMember[] =
		membersQuery.data?.map((member) => ({
			id: member.id,
			name: member.name,
			email: member.email,
			role: member.role as UserRole,
			status: member.status,
			twoFactorEnabled: member.twoFactorEnabled,
			hasPassword: member.hasPassword,
		})) ?? [];

	const handleAdd = async (request: AddMembersRequest) => {
		const outcomes = await addMember.mutateAsync({ members: request.members });
		invalidateMembers();
		void offerSeatForAddedMember(outcomes);
		return outcomes;
	};

	const offerSeatForAddedMember = async (outcomes: AddMemberOutcome[]) => {
		const added = outcomes.filter((outcome) => outcome.status === 'added');
		if (!isCloud || added.length !== 1) {
			return;
		}
		const status = await queryClient.fetchQuery(trpc.billing.getStatus.queryOptions()).catch(() => null);
		const email = added[0].email.toLowerCase();
		const member = status?.members.find((candidate) => candidate.email.toLowerCase() === email);
		const plan = getCloudPlanOffers(status?.currency ?? 'usd').find(({ key }) => key === status?.plan?.key);
		if (status?.tier === 'team' && status.seatQuantity !== null && plan && member && !member.seated) {
			setSeatOffer({ email: member.email, name: member.name, plan, seatQuantity: status.seatQuantity });
		}
	};

	const handleEdit = async (data: { userId: string; name?: string; newRole?: UserRole }) => {
		await modifyMember.mutateAsync({
			...data,
			newRole: data.newRole as (typeof ORG_MEMBER_ROLES)[number] | undefined,
		});
		invalidateMembers();
		if (session?.user) {
			await queryClient.invalidateQueries({ queryKey: ['session'] });
		}
	};

	const handleRemove = async () => {
		if (!removeMember) {
			return;
		}
		await removeOrgMember.mutateAsync({ userId: removeMember.id });
		invalidateMembers();
	};

	const handleResetPassword = async () => {
		if (!resetPasswordMember) {
			return;
		}
		try {
			const result = await resetPassword.mutateAsync({ userId: resetPasswordMember.id });
			setResetPasswordError(null);
			setResetPasswordMember(null);
			setCredentials({ email: resetPasswordMember.email, password: result.password });
		} catch (error) {
			setResetPasswordError(error instanceof Error ? error.message : 'Failed to reset password.');
		}
	};

	const handleResetTwoFactor = () => {
		if (resetTwoFactorMember) {
			resetTwoFactor.mutate({ userId: resetTwoFactorMember.id });
		}
	};

	const closeResetTwoFactorDialog = () => {
		resetTwoFactor.reset();
		setResetTwoFactorMember(null);
	};

	const openResetPasswordDialog = (member: TeamMember) => {
		setResetPasswordError(null);
		setResetPasswordMember(member);
	};

	const closeResetPasswordDialog = () => {
		setResetPasswordError(null);
		setResetPasswordMember(null);
	};

	return (
		<>
			<div className='flex flex-col gap-5'>
				<div className='flex flex-wrap gap-x-10 gap-y-4 rounded-xl border border-border bg-background p-4'>
					<OrgUserStat label={t("Organization members")} value={membersQuery.data?.length} />
					<OrgUserStat
						label={t("People with access")}
						value={userCountsQuery.data?.totalUsers}
						hint={t("Organization members plus people added directly to a project from its Users & Groups page, or created automatically by Slack. They aren't in the list below; see each project's user list.")}
					/>
					<OrgUserStat
						label={t("Active in the last 90 days")}
						value={userCountsQuery.data?.activeUsers}
						hint={t("Distinct people who sent at least one message on any channel.")}
					/>
				</div>
				<SettingsCard
					flush
					action={
						isOrgAdmin ? (
							<Button variant='secondary' size='sm' onClick={() => setIsAddOpen(true)}>
								<Plus /><LocalizedText text={"Add Member"} /></Button>
						) : undefined
					}
				>
					{membersQuery.isLoading ? (
						<div className='p-4 text-sm text-muted-foreground'><LocalizedText text={"Loading members..."} /></div>
					) : membersQuery.isError ? (
						<div className='p-4 text-sm text-destructive'>
							<p><LocalizedText text={"Failed to load members."} /></p>
							<Button variant='ghost' size='sm' className='mt-2' onClick={() => membersQuery.refetch()}><LocalizedText text={"Retry"} /></Button>
						</div>
					) : (
						<TeamMembersList
							members={members}
							currentUserId={session?.user?.id}
							isAdmin={isOrgAdmin}
							onEdit={setEditMember}
							onRemove={setRemoveMember}
							extraActions={(member) => (
								<>
									{!isCloud && member.hasPassword && (
										<ResetPasswordAction onClick={() => openResetPasswordDialog(member)} />
									)}
									{member.twoFactorEnabled && (
										<DropdownMenuItem onSelect={() => setResetTwoFactorMember(member)}><LocalizedText text={"Reset two-factor authentication"} /></DropdownMenuItem>
									)}
								</>
							)}
						/>
					)}
				</SettingsCard>
			</div>

			<AddMemberDialog
				open={isAddOpen}
				onOpenChange={setIsAddOpen}
				title={t("Add Members to Organization")}
				onSubmit={handleAdd}
			/>

			<EditMemberDialog
				open={!!editMember}
				onOpenChange={(open) => !open && setEditMember(null)}
				member={editMember}
				isAdmin={isOrgAdmin}
				roleScope='organization'
				availableRoles={ORG_MEMBER_ROLES}
				onSubmit={handleEdit}
			/>

			<RemoveMemberDialog
				open={!!removeMember}
				onOpenChange={(open) => !open && setRemoveMember(null)}
				memberName={removeMember?.name ?? ''}
				description={t("This will remove the user from the organization. They will lose access to all projects within it.")}
				onConfirm={handleRemove}
			/>

			<ConfirmationDialog
				open={!!resetTwoFactorMember}
				onOpenChange={(open) => !open && closeResetTwoFactorDialog()}
				title={formatLocaleText(translateSettingsText, "Reset {0}'s two-factor authentication?", [resetTwoFactorMember?.name])}
				description={t("They will log in with their password only, until they set up two-factor authentication again.")}
				confirmLabel={translateSettingsText("Reset")}
				onConfirm={handleResetTwoFactor}
				isPending={resetTwoFactor.isPending}
				preventCloseWhilePending
				error={resetTwoFactor.error?.message}
			/>

			<Dialog open={!!resetPasswordMember} onOpenChange={(open) => !open && closeResetPasswordDialog()}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle><LocalizedText text={"Reset "} />{resetPasswordMember?.name}<LocalizedText text={"'s password?"} /></DialogTitle>
					</DialogHeader>
					<p className='text-sm text-muted-foreground'><LocalizedText text={"Are you sure you want to do this?"} /></p>
					{resetPasswordError && <p className='text-sm text-destructive'>{resetPasswordError}</p>}
					<div className='flex justify-end gap-2'>
						<Button variant='outline' className='rounded-full' onClick={closeResetPasswordDialog}><LocalizedText text={"Cancel"} /></Button>
						<Button
							variant='destructive'
							className='rounded-full'
							onClick={handleResetPassword}
							disabled={resetPassword.isPending}
						>
							{resetPassword.isPending ? <LocalizedText text={"Resetting…"} /> : <LocalizedText text={"Reset password"} />}
						</Button>
					</div>
				</DialogContent>
			</Dialog>

			<NewCredentialsDialog
				open={!!credentials}
				onOpenChange={(open) => !open && setCredentials(null)}
				credentials={credentials}
			/>

			<CloudBillingChangeDialog
				open={!!seatOffer}
				onOpenChange={(open) => !open && setSeatOffer(null)}
				title={formatLocaleText(translateSettingsText, "Add a seat for {0}", [seatOffer?.name])}
				description={formatLocaleText(translateSettingsText, "{0} has read-only access because every seat is in use. Add a paid seat to give them full access.", [seatOffer?.name])}
				plan={seatOffer?.plan ?? null}
				current={
					seatOffer && {
						badge: 'Current',
						name: getCloudPlanName('team', seatOffer.seatQuantity),
						price: formatCloudPlanPrice(seatOffer.plan, seatOffer.seatQuantity),
					}
				}
				initialSeats={seatOffer ? seatOffer.seatQuantity + 1 : null}
				allowPromotionCode={false}
				seatUserCount={0}
				onPreview={() => previewMemberSeat.mutateAsync({ email: seatOffer!.email, role: 'user' })}
				onConfirm={(previewToken) => confirmMemberSeat.mutateAsync({ previewToken, requestId: randomUUID() })}
			/>
		</>
	);
}

type SeatOffer = { email: string; name: string; plan: CloudPlanOffer; seatQuantity: number };

function OrgUserStat({ label, value, hint }: { label: string; value?: number; hint?: string }) {
	const caption = (
		<span className='flex items-center gap-1 text-xs text-muted-foreground'>
			{label}
			{hint && <Info className='size-3' />}
		</span>
	);

	return (
		<div className='flex flex-col gap-1'>
			<span className='text-xl font-semibold text-foreground tabular-nums'>{value ?? '—'}</span>
			{hint ? <SimpleTooltip content={hint}>{caption}</SimpleTooltip> : caption}
		</div>
	);
}

function ResetPasswordAction({ onClick }: { onClick: () => void }) {
	return <DropdownMenuItem onSelect={onClick}><LocalizedText text={"Reset password"} /></DropdownMenuItem>;
}
