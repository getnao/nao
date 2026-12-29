import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
	Check,
	ChevronDown,
	CircleAlert,
	Folder,
	Globe,
	Link as LinkIcon,
	Loader2,
	SearchIcon,
	Users,
	X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ShareRole } from '@nao/shared/types';

import type { ShareModel, SharePublicLink, ShareTarget, ShareTargetState } from '@/hooks/use-share-target';
import type { ShareCandidate, ShareOwner } from '@/lib/share-access';
import type { ShareDraft, ShareSavedState } from '@/lib/share-draft';
import type { TransferCandidate } from '@/components/transfer-ownership-dialog';
import type { FolderItem, FolderShareAudience } from '@/lib/stories-page';
import { RowSecurityReviewActions } from '@/components/row-security-review-banner';
import { ShareAccessPanel } from '@/components/share-access-panel';
import { FolderTreeSelect } from '@/components/stories-folder-tree-select';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmationDialog } from '@/components/ui/confirmation-dialog';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import {
	useCopyWithFeedback,
	useShareActionRunner,
	useShareAudience,
	useShareCandidates,
} from '@/hooks/use-share-dialog';
import { useShareTarget } from '@/hooks/use-share-target';
import { useSession } from '@/lib/auth-client';
import { guestShareCandidate, shareSubjectKey } from '@/lib/share-access';
import {
	createShareDraft,
	fitDraftToFolder,
	isShareDraftChanged,
	isShareDraftEmpty,
	STOP_SHARING_DRAFT,
} from '@/lib/share-draft';
import { invalidateStoryOwnershipCaches } from '@/lib/stories-cache';
import { folderFitsShare, listFittingFolders, pickDefaultFolderId } from '@/lib/stories-page';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

export type { ShareTarget } from '@/hooks/use-share-target';

type ShareAttempt = 'save' | 'stopSharing' | 'enablePublicLink' | 'disablePublicLink';

const UNSAVED_SHARING_ERROR = 'Save or cancel your sharing changes first, so the new owner gets the sharing you see.';

const SHARE_DIALOG_TITLES: Record<ShareTarget['kind'], string> = {
	chat: 'Share chat',
	story: 'Share story',
	'standalone-story': 'Share story',
	automation: 'Share automation',
};

const AUTOMATION_ROLE_DESCRIPTIONS: Record<ShareRole, string> = {
	viewer: 'See it and the status of its runs',
	editor: 'Change it, run it and pause it',
};

interface ShareDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	target: ShareTarget;
	onStoryTransferred?: () => void;
}

export function ShareDialog({ open, onOpenChange, target, onStoryTransferred }: ShareDialogProps) {
	const share = useShareTarget(target, open);
	const audience = useShareAudience();
	const title = SHARE_DIALOG_TITLES[target.kind];

	if (share.isLoading || audience.isLoading) {
		return <ShareLoadingDialog open={open} onOpenChange={onOpenChange} title={title} className='sm:max-w-xl' />;
	}
	if (!share.model) {
		return <ShareErrorDialog open={open} onOpenChange={onOpenChange} title={title} onRetry={share.refetch} />;
	}
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className='sm:max-w-xl'>
				<ShareDialogBody
					target={target}
					title={title}
					description={describeAudience(share.model)}
					model={share.model}
					commands={share.commands}
					onClose={() => onOpenChange(false)}
					onStoryTransferred={onStoryTransferred}
				/>
			</DialogContent>
		</Dialog>
	);
}

function ShareDialogBody({
	target,
	title,
	description,
	model,
	commands,
	onClose,
	onStoryTransferred,
}: {
	target: ShareTarget;
	title: string;
	description: string;
	model: ShareModel;
	commands: ShareTargetState['commands'];
	onClose: () => void;
	onStoryTransferred?: () => void;
}) {
	const { data: session } = useSession();
	const audience = useShareAudience();
	const smtpQuery = useQuery(trpc.authConfig.smtp.isSetup.queryOptions());
	const actions = useShareActionRunner(commands.invalidate);
	const lastAttemptRef = useRef<ShareAttempt | null>(null);
	const saved = toSavedState(model);
	const [editedDraft, setEditedDraft] = useState<ShareDraft | null>(null);
	const draft = editedDraft ?? createShareDraft(saved, audience.canShareToProject);
	const [notify, setNotify] = useState(false);
	const canNotify = smtpQuery.data === true && model.itemLabel !== 'automation';
	const sharesWithNobody = isShareDraftEmpty(draft);
	const ownerCandidates = useOwnerCandidates(model);
	const storyId = model.storyId;
	const [newOwner, setNewOwner] = useState<ShareOwner | null>(null);
	const transfer = useStoryTransfer(() => {
		setNewOwner(null);
		setEditedDraft(null);
		onStoryTransferred?.();
	});
	const chooseNewOwner = (owner: ShareOwner | null) => {
		if (transfer.isPending) {
			return;
		}
		transfer.reset();
		setNewOwner(owner);
	};

	const excludedKeys = useMemo(() => new Set([shareSubjectKey('user', model.owner?.id ?? '')]), [model.owner?.id]);
	const { candidates, isLoading } = useShareCandidates({
		source: target,
		withGroups: model.withGroups,
		excludedKeys,
		enabled: model.canManage,
	});
	const candidatesWithGuests = useMemo(() => {
		const keys = new Set(candidates.map((candidate) => candidate.key));
		return [
			...candidates,
			...model.knownGuestEmails
				.filter((email) => !keys.has(shareSubjectKey('guest', email)))
				.map((email) => guestShareCandidate(email)),
		];
	}, [candidates, model.knownGuestEmails]);
	const folder = useShareFolder(model, draft, {
		currentUserId: session?.user?.id,
		candidates,
		canShareToProject: audience.canShareToProject,
		onDraftChange: setEditedDraft,
	});
	const hasChanges = model.canManage && (isShareDraftChanged(draft, saved) || folder.hasChanged);
	const hasEditedSharing = editedDraft !== null && hasChanges;

	const attempt = async (next: ShareAttempt) => {
		lastAttemptRef.current = next;
		if (next === 'enablePublicLink' || next === 'disablePublicLink') {
			await actions.run(() => commands.setPublicLink?.(next === 'enablePublicLink') ?? Promise.resolve());
			return;
		}
		const savedDraft = next === 'stopSharing' ? STOP_SHARING_DRAFT : draft;
		const folderId = next === 'save' ? folder.savedId : undefined;
		const saving = commands.save(savedDraft, { notify: canNotify && notify, folderId });
		if (!model.isShared && !isShareDraftEmpty(savedDraft)) {
			copyShareLinkOnceSaved(saving);
		}
		if (await actions.run(() => saving)) {
			onClose();
		}
	};
	const retry = () => {
		if (lastAttemptRef.current) {
			void attempt(lastAttemptRef.current);
		}
	};

	return (
		<>
			<DialogHeader className='gap-2'>
				<DialogTitle className='truncate pr-6'>{title}</DialogTitle>
				<DialogDescription>{description}</DialogDescription>
			</DialogHeader>
			<ShareAccessPanel
				owner={model.owner}
				currentUserId={session?.user?.id}
				draft={draft}
				onDraftChange={setEditedDraft}
				candidates={candidatesWithGuests}
				isLoadingCandidates={isLoading}
				emptyMessage={audience.emptyMessage}
				withRoles={model.withRoles}
				canManage={model.canManage}
				canShareToProject={audience.canShareToProject}
				canNotify={canNotify}
				canInviteGuests={model.canInviteGuests}
				notify={notify}
				onNotifyChange={setNotify}
				ownerCandidates={ownerCandidates}
				onChangeOwner={chooseNewOwner}
				roleDescriptions={model.itemLabel === 'automation' ? AUTOMATION_ROLE_DESCRIPTIONS : undefined}
			>
				{folder.selectedId !== undefined && (
					<ShareFolderSelect
						tree={folder.tree}
						value={folder.selectedId}
						currentId={folder.currentId}
						label={folder.selectedLabel}
						canSelect={folder.canSelect}
						onChange={folder.select}
					/>
				)}
				{model.publicLink && commands.setPublicLink && (
					<PublicLinkToggle
						publicLink={model.publicLink}
						isPending={actions.isPending}
						onToggle={(enabled) => void attempt(enabled ? 'enablePublicLink' : 'disablePublicLink')}
					/>
				)}
			</ShareAccessPanel>
			{storyId && model.rowSecurity && !sharesWithNobody && (
				<RowSecurityBypassOption
					storyId={storyId}
					rowSecurity={model.rowSecurity}
					isOwner={model.owner?.id === session?.user?.id}
					checked={Boolean(draft.bypassRowSecurity)}
					disabled={!model.canManage}
					onCheckedChange={(checked) => setEditedDraft({ ...draft, bypassRowSecurity: checked })}
					onReviewed={(isApproved) => {
						setEditedDraft((edited) => edited && { ...edited, bypassRowSecurity: isApproved });
						return commands.invalidate();
					}}
				/>
			)}
			{storyId && (
				<TransferOwnerConfirmation
					newOwner={newOwner}
					isPending={transfer.isPending}
					isBlocked={hasEditedSharing}
					error={hasEditedSharing ? UNSAVED_SHARING_ERROR : transfer.error?.message}
					onCancel={() => chooseNewOwner(null)}
					onConfirm={() => newOwner && transfer.mutate({ storyId, recipientId: newOwner.id })}
				/>
			)}
			{actions.error && (
				<ShareActionError message={actions.error} onRetry={retry} onDismiss={actions.dismissError} />
			)}
			<DialogFooter className='flex-row flex-wrap items-center sm:justify-between'>
				<div className='flex items-center gap-2'>
					<CopyLinkButtons
						shareUrl={model.isShared ? model.shareUrl : null}
						publicUrl={model.publicLink?.isBlockedByProject ? null : (model.publicLink?.url ?? null)}
					/>
				</div>
				<div className='ml-auto flex items-center gap-2'>
					{model.isShared && model.canManage && !hasChanges && (
						<Button
							variant='ghost-muted'
							className='rounded-full'
							disabled={actions.isPending}
							onClick={() => attempt('stopSharing')}
						>
							Stop sharing
						</Button>
					)}
					{hasChanges && (
						<Button variant='outline' className='rounded-full' onClick={onClose}>
							Cancel
						</Button>
					)}
					<Button
						className='gap-1.5 rounded-full'
						variant={hasChanges && model.isShared && sharesWithNobody ? 'destructive' : 'default'}
						disabled={
							actions.isPending ||
							(hasChanges && (folder.isLoading || (!model.isShared && sharesWithNobody)))
						}
						onClick={hasChanges ? () => attempt('save') : onClose}
					>
						{actions.isPending && <Loader2 className='size-3.5 animate-spin' />}
						{describeConfirm(model, { hasChanges, sharesWithNobody })}
					</Button>
				</div>
			</DialogFooter>
		</>
	);
}

/**
 * The folder a story is filed in when shared. It defaults to a folder whose audience matches the share,
 * and picking another one adapts the share to that folder's audience.
 */
function useShareFolder(
	model: ShareModel,
	draft: ShareDraft,
	access: {
		currentUserId: string | undefined;
		candidates: ShareCandidate[];
		canShareToProject: boolean;
		onDraftChange: (draft: ShareDraft) => void;
	},
) {
	const [editedId, setEditedId] = useState<string | null | undefined>(undefined);
	const isEnabled =
		model.placement !== null &&
		model.canManage &&
		model.owner?.id === access.currentUserId &&
		(!isShareDraftEmpty(draft) || editedId !== undefined);
	const tree = useQuery({ ...trpc.storyFolder.listTree.queryOptions(), enabled: isEnabled });
	const folders = tree.data ?? [];
	const options = isEnabled && tree.data ? listFittingFolders(tree.data, toFolderShareAudience(draft)) : [];
	const selectedId =
		isEnabled && tree.data
			? pickDefaultFolderId(options, tree.data, [
					editedId,
					model.placement?.folderId,
					model.placement?.lastUsedFolderId,
				])
			: undefined;
	const findFolder = (folderId: string | null) => folders.find((folder) => folder.id === folderId) ?? null;
	const currentId = model.placement?.folderId;
	const keepsHiddenFolder = editedId === undefined && !!currentId && !!tree.data && !findFolder(currentId);
	const savedId = keepsHiddenFolder ? undefined : selectedId;
	const canSelect = (folder: FolderItem | null) => {
		const fitted = fitDraftToFolder(draft, folder, access.candidates, findFolder(selectedId ?? null));
		return (
			(fitted.visibility === 'specific' || access.canShareToProject) &&
			folderFitsShare(folder, toFolderShareAudience(fitted))
		);
	};
	const select = (folderId: string | null) => {
		setEditedId(folderId);
		access.onDraftChange(
			fitDraftToFolder(draft, findFolder(folderId), access.candidates, findFolder(selectedId ?? null)),
		);
	};
	return {
		tree: folders,
		isLoading: isEnabled && tree.isLoading,
		selectedId,
		savedId,
		currentId,
		selectedLabel: keepsHiddenFolder ? 'Current folder' : options.find((option) => option.id === selectedId)?.label,
		hasChanged: savedId !== undefined && model.isShared && savedId !== currentId,
		canSelect,
		select,
	};
}

function toFolderShareAudience(draft: ShareDraft): FolderShareAudience {
	const groupIds = draft.grants.filter((grant) => grant.kind === 'group').map((grant) => grant.id);
	return { visibility: draft.visibility, groupIds };
}

function ShareFolderSelect({
	tree,
	value,
	currentId,
	label,
	canSelect,
	onChange,
}: {
	tree: FolderItem[];
	value: string | null;
	currentId: string | null | undefined;
	label: string | undefined;
	canSelect: (folder: FolderItem | null) => boolean;
	onChange: (folderId: string | null) => void;
}) {
	const [isOpen, setIsOpen] = useState(false);

	const select = (folderId: string | null) => {
		onChange(folderId);
		setIsOpen(false);
	};

	return (
		<div className='flex items-center justify-between gap-3'>
			<label htmlFor='share-folder' className='text-sm font-medium'>
				Save in
			</label>
			<Popover open={isOpen} onOpenChange={setIsOpen}>
				<PopoverTrigger asChild>
					<button
						id='share-folder'
						type='button'
						className='flex h-8 w-60 cursor-pointer items-center gap-1.5 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none dark:bg-input/30 dark:hover:bg-input/50'
					>
						<Folder className='size-3.5 shrink-0 text-muted-foreground' />
						<span className='flex-1 truncate text-left'>{label}</span>
						<ChevronDown className='size-4 shrink-0 opacity-50 transition-transform duration-200 [[data-state=open]_&]:rotate-180' />
					</button>
				</PopoverTrigger>
				<PopoverContent align='end' className='w-72 border-0 bg-background p-0'>
					<div className='rounded-md dark:bg-input/30'>
						<FolderTreeSelect
							tree={tree}
							selectedId={value}
							currentId={currentId}
							onSelect={select}
							isDisabled={(folder) => !canSelect(folder)}
							isRootDisabled={!canSelect(null)}
						/>
					</div>
				</PopoverContent>
			</Popover>
		</div>
	);
}

function toSavedState(model: ShareModel): ShareSavedState {
	return {
		isShared: model.isShared,
		...model.generalAccess,
		grants: model.grants,
		bypassRowSecurity: Boolean(model.rowSecurity?.bypass),
	};
}

/** Project members the story can be handed to: everyone but viewers and its current owner. */
function useOwnerCandidates(model: ShareModel): TransferCandidate[] {
	const recipients = useQuery({
		...trpc.story.listTransferRecipients.queryOptions({ storyId: model.storyId ?? '' }),
		enabled: model.storyId !== null && model.canManage,
	});
	return recipients.data ?? [];
}

function useStoryTransfer(onTransferred: () => void) {
	const queryClient = useQueryClient();
	return useMutation(
		trpc.story.transferOwnership.mutationOptions({
			onSuccess: () => {
				invalidateStoryOwnershipCaches(queryClient);
				onTransferred();
			},
		}),
	);
}

function describeConfirm(
	model: ShareModel,
	{ hasChanges, sharesWithNobody }: { hasChanges: boolean; sharesWithNobody: boolean },
): string {
	if (!hasChanges) {
		return 'Done';
	}
	if (model.isShared) {
		return sharesWithNobody ? 'Stop sharing' : 'Save';
	}
	return 'Share & copy link';
}

/** Writes the link while the click still counts as a user gesture, even though the share is not saved yet. */
function copyShareLinkOnceSaved(saving: Promise<string | null>): void {
	const link = saving.then((url) => new Blob([url ?? ''], { type: 'text/plain' }));
	link.catch(() => {});
	navigator.clipboard.write([new ClipboardItem({ 'text/plain': link })]).catch(() => {});
}

function describeAudience(model: ShareModel): string {
	if (model.itemLabel === 'chat') {
		return 'People you share it with can read this conversation.';
	}
	if (model.itemLabel === 'automation') {
		return "It keeps running as its owner, and people you share it with can read its runs, including the data the owner's access returned. Editors can change its prompt, triggers and tools.";
	}
	return 'People you share it with always see the latest version. Editors can change it from their own chats.';
}

export function ShareLoadingDialog({
	open,
	onOpenChange,
	title,
	className = 'sm:max-w-md',
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	className?: string;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className={className}>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>Loading sharing settings...</DialogDescription>
				</DialogHeader>
				<div className='flex items-center justify-center py-6'>
					<Loader2 className='size-4 animate-spin text-muted-foreground' />
				</div>
			</DialogContent>
		</Dialog>
	);
}

export function ShareErrorDialog({
	open,
	onOpenChange,
	title,
	onRetry,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	onRetry: () => void;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className='sm:max-w-md'>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription className='text-destructive'>
						Failed to load sharing settings. Please try again.
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant='outline' onClick={() => onOpenChange(false)}>
						Close
					</Button>
					<Button onClick={onRetry}>Retry</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** Joins both copy buttons into one split button when the story has a public link besides its member link. */
function CopyLinkButtons({ shareUrl, publicUrl }: { shareUrl: string | null; publicUrl: string | null }) {
	if (shareUrl && publicUrl) {
		return (
			<div className='flex h-9 shrink-0 items-center overflow-hidden rounded-full border bg-background dark:border-input'>
				<CopyShareLinkButton url={shareUrl} variant='ghost' className='h-full rounded-none pr-3' />
				<CopyShareLinkButton
					url={publicUrl}
					label='Copy public link'
					icon={Globe}
					variant='ghost'
					className='h-full rounded-none border-l pl-3 dark:border-input'
				/>
			</div>
		);
	}
	if (publicUrl) {
		return <CopyShareLinkButton url={publicUrl} label='Copy public link' icon={Globe} />;
	}
	if (shareUrl) {
		return <CopyShareLinkButton url={shareUrl} />;
	}
	return null;
}

export function CopyShareLinkButton({
	url,
	label = 'Copy link',
	icon: Icon = LinkIcon,
	variant = 'outline',
	className,
}: {
	url: string;
	label?: string;
	icon?: LucideIcon;
	variant?: 'outline' | 'ghost';
	className?: string;
}) {
	const { isCopied, copy } = useCopyWithFeedback();
	return (
		<Button variant={variant} className={cn('shrink-0 gap-1.5 rounded-full', className)} onClick={() => copy(url)}>
			{isCopied ? <Check className='size-3.5' /> : <Icon className='size-3.5' />}
			<span>{isCopied ? 'Copied' : label}</span>
		</Button>
	);
}

/**
 * Only an admin turns a public link on, and only in a project that restricts no warehouse row or column; whoever
 * manages the share can turn it off.
 */
function PublicLinkToggle({
	publicLink,
	isPending,
	onToggle,
}: {
	publicLink: SharePublicLink;
	isPending: boolean;
	onToggle: (enabled: boolean) => void;
}) {
	const isOn = publicLink.url !== null;
	const canToggle = isOn || publicLink.canEnable;
	return (
		<div className='flex min-h-8 items-center justify-between gap-3'>
			<label htmlFor='public-link' className={cn('text-sm font-medium', !canToggle && 'text-muted-foreground')}>
				{describePublicLink(publicLink, isOn, canToggle)}
			</label>
			<Switch
				id='public-link'
				aria-label='Public link'
				checked={isOn}
				disabled={!canToggle || isPending}
				onCheckedChange={onToggle}
			/>
		</div>
	);
}

function describePublicLink(publicLink: SharePublicLink, isOn: boolean, canToggle: boolean): string {
	if (publicLink.isBlockedByProject) {
		return isOn
			? 'Public link: paused while this project restricts rows or columns'
			: 'Public link: unavailable while this project restricts rows or columns';
	}
	return canToggle ? 'Public link: anyone can view, no sign-in' : 'Public link: only an admin can turn it on';
}

function ShareActionError({
	message,
	onRetry,
	onDismiss,
}: {
	message: string;
	onRetry: () => void;
	onDismiss: () => void;
}) {
	return (
		<div
			role='alert'
			className='flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs'
		>
			<CircleAlert className='size-3.5 shrink-0 text-destructive' />
			<span className='flex-1 text-destructive'>Couldn't update access. {message}</span>
			<Button variant='outline' size='sm' className='h-6 rounded-full text-xs' onClick={onRetry}>
				Retry
			</Button>
			<Button variant='ghost-muted' size='icon-xs' aria-label='Dismiss' onClick={onDismiss}>
				<X className='size-3' />
			</Button>
		</div>
	);
}

function RowSecurityBypassOption({
	storyId,
	rowSecurity,
	isOwner,
	checked,
	disabled,
	onCheckedChange,
	onReviewed,
}: {
	storyId: string;
	rowSecurity: NonNullable<ShareModel['rowSecurity']>;
	isOwner: boolean;
	checked: boolean;
	disabled: boolean;
	onCheckedChange: (checked: boolean) => void;
	onReviewed: (isApproved: boolean) => Promise<unknown>;
}) {
	const canReview = checked && rowSecurity.bypass === 'pending' && rowSecurity.canApprove;
	return (
		<div className='flex flex-col gap-2 rounded-lg border p-3'>
			<div className='flex items-center gap-2'>
				<Checkbox
					id='bypass-row-security'
					checked={checked}
					disabled={disabled}
					onCheckedChange={(value) => onCheckedChange(value === true)}
				/>
				<label htmlFor='bypass-row-security' className='text-sm font-medium'>
					Share with {isOwner ? 'my' : "the owner's"} row-level data rights
				</label>
			</div>
			{checked && (
				<Callout variant='warning' className='text-xs'>
					Viewers will see {isOwner ? 'your' : "the owner's"} rows, in the tables and columns they can already
					access. Editors keep their own rows, since they can change the story's queries.{' '}
					{describeRowSecurityBypassStatus(rowSecurity)}
				</Callout>
			)}
			{canReview && <RowSecurityReviewActions storyId={storyId} onReviewed={onReviewed} />}
		</div>
	);
}

function describeRowSecurityBypassStatus(rowSecurity: NonNullable<ShareModel['rowSecurity']>): string {
	if (rowSecurity.bypass === 'approved') {
		return 'An admin approved it. If someone other than an admin adds people or groups, it needs approval again.';
	}
	if (rowSecurity.bypass === 'pending') {
		return 'Waiting for an admin to approve it: until then, viewers see their own rows.';
	}
	return rowSecurity.canApprove
		? 'It applies as soon as you save.'
		: 'An admin must approve it first: until then, viewers see their own rows.';
}

function TransferOwnerConfirmation({
	newOwner,
	isPending,
	isBlocked,
	error,
	onCancel,
	onConfirm,
}: {
	newOwner: ShareOwner | null;
	isPending: boolean;
	isBlocked: boolean;
	error?: string;
	onCancel: () => void;
	onConfirm: () => void;
}) {
	return (
		<ConfirmationDialog
			open={newOwner !== null}
			onOpenChange={(open) => !open && onCancel()}
			title={`Transfer ownership to ${newOwner?.name ?? ''}?`}
			description="They get the story with its link, sharing, versions and live settings. You'll keep access only if it stays shared with you, through the project or one of your groups."
			confirmLabel='Transfer'
			confirmVariant='default'
			onConfirm={onConfirm}
			isPending={isPending}
			isConfirmDisabled={isBlocked}
			error={error}
			preventCloseWhilePending
		/>
	);
}

export interface ShareableGroup {
	id: string;
	name: string;
	memberCount: number;
}

export function MemberPicker({
	members,
	selectedUserIds,
	isLoading,
	search,
	onSearchChange,
	onToggleUser,
	groups = [],
	selectedGroupIds = new Set(),
	onToggleGroup,
	emptyMessage = 'No other members in this project',
}: {
	members: { id: string; name: string; email: string }[];
	selectedUserIds: Set<string>;
	isLoading: boolean;
	search: string;
	onSearchChange: (value: string) => void;
	onToggleUser: (userId: string) => void;
	groups?: ShareableGroup[];
	selectedGroupIds?: Set<string>;
	onToggleGroup?: (groupId: string) => void;
	emptyMessage?: string;
}) {
	const showGroups = onToggleGroup !== undefined && groups.length > 0;
	const hasResults = members.length > 0 || showGroups;
	const selectedCount = selectedUserIds.size + selectedGroupIds.size;

	return (
		<div className='flex flex-col gap-2 relative'>
			<SearchIcon className='absolute translate-x-2 translate-y-2 size-4' />
			<Input
				type='search'
				placeholder={onToggleGroup ? 'Search members or groups...' : 'Search members...'}
				value={search}
				onChange={(e) => onSearchChange(e.target.value)}
				className='h-8 text-sm bg-panel pl-8'
			/>
			<div className='max-h-48 overflow-y-auto'>
				{isLoading ? (
					<div className='flex items-center justify-center py-6'>
						<Loader2 className='size-4 animate-spin text-muted-foreground' />
					</div>
				) : !hasResults ? (
					<div className='py-6 text-center text-sm text-muted-foreground'>
						{search ? 'No members found' : emptyMessage}
					</div>
				) : (
					<>
						{showGroups && (
							<>
								<PickerSectionLabel>Groups</PickerSectionLabel>
								{groups.map((group) => (
									<GroupRow
										key={group.id}
										name={group.name}
										memberCount={group.memberCount}
										selected={selectedGroupIds.has(group.id)}
										onClick={() => onToggleGroup(group.id)}
									/>
								))}
								{members.length > 0 && <PickerSectionLabel>People</PickerSectionLabel>}
							</>
						)}
						{members.map((member) => (
							<MemberRow
								key={member.id}
								name={member.name}
								email={member.email}
								selected={selectedUserIds.has(member.id)}
								onClick={() => onToggleUser(member.id)}
							/>
						))}
					</>
				)}
			</div>
			{selectedCount > 0 && (
				<p className='text-xs text-muted-foreground'>
					{formatRecipientCount(selectedUserIds.size, selectedGroupIds.size)} selected
				</p>
			)}
		</div>
	);
}

export function MemberRow({
	name,
	email,
	selected,
	onClick,
}: {
	name: string;
	email: string;
	selected: boolean;
	onClick: () => void;
}) {
	return (
		<PickerRow selected={selected} onClick={onClick}>
			<Avatar username={name} size='sm' />
			<div className='min-w-0 flex-1'>
				<div className='text-sm font-medium truncate'>{name}</div>
				<div className='text-xs text-muted-foreground truncate'>{email}</div>
			</div>
		</PickerRow>
	);
}

export function GroupRow({
	name,
	memberCount,
	selected,
	onClick,
}: {
	name: string;
	memberCount: number;
	selected: boolean;
	onClick: () => void;
}) {
	return (
		<PickerRow selected={selected} onClick={onClick}>
			<div className='flex size-6 shrink-0 items-center justify-center rounded-full bg-muted'>
				<Users className='size-3.5' />
			</div>
			<div className='min-w-0 flex-1'>
				<div className='text-sm font-medium truncate'>{name}</div>
				<div className='text-xs text-muted-foreground truncate'>
					{memberCount} {memberCount === 1 ? 'member' : 'members'}
				</div>
			</div>
		</PickerRow>
	);
}

function PickerRow({
	selected,
	onClick,
	children,
}: {
	selected: boolean;
	onClick: () => void;
	children: React.ReactNode;
}) {
	return (
		<button
			type='button'
			onClick={onClick}
			aria-pressed={selected}
			className={cn(
				'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors cursor-pointer',
				'hover:bg-muted/50',
			)}
		>
			{children}
			<div
				className={cn(
					'flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors',
					selected ? 'border-primary bg-primary text-white' : 'border-muted-foreground/30',
				)}
			>
				{selected && <Check className='size-3' />}
			</div>
		</button>
	);
}

function PickerSectionLabel({ children }: { children: React.ReactNode }) {
	return <div className='px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground'>{children}</div>;
}

function formatRecipientCount(peopleCount: number, groupCount: number): string {
	const people = `${peopleCount} ${peopleCount === 1 ? 'person' : 'people'}`;
	if (groupCount === 0) {
		return people;
	}
	const groups = `${groupCount} ${groupCount === 1 ? 'group' : 'groups'}`;
	return peopleCount === 0 ? groups : `${people} and ${groups}`;
}
