import { ChevronDown, Globe, Loader2, Mail, SearchIcon, Users } from 'lucide-react';
import { Children, useMemo, useState } from 'react';
import type { ShareRole } from '@nao/shared/types';

import type { TransferCandidate } from '@/components/transfer-ownership-dialog';
import type { ShareCandidate, ShareOwner } from '@/lib/share-access';
import type { ShareDraft } from '@/lib/share-draft';
import { SHARE_ROLE_LABELS, ShareRoleSelect } from '@/components/share-role-select';
import { MISSING_TABLE_ACCESS_REASON, NO_ELIGIBLE_RECIPIENT_MESSAGE } from '@/components/transfer-ownership-dialog';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { parseInviteEmail, pendingGuestInvite, rememberShareGuests, shareListSections } from '@/lib/share-access';
import {
	findGrant,
	initialGuestGrantsByVisibility,
	isProjectOverride,
	projectMemberRole,
	rememberGuestGrants,
	setGrantRole,
	setProjectMemberRole,
	setRoleForWholeProject,
	switchShareVisibility,
	toggleGrant,
} from '@/lib/share-draft';
import { cn } from '@/lib/utils';

export interface ShareAccessPanelProps {
	owner: ShareOwner | null;
	currentUserId?: string;
	draft: ShareDraft;
	onDraftChange: (draft: ShareDraft) => void;
	candidates: ShareCandidate[];
	isLoadingCandidates: boolean;
	emptyMessage?: string;
	withRoles: boolean;
	canManage: boolean;
	canShareToProject: boolean;
	canNotify: boolean;
	notify: boolean;
	onNotifyChange: (notify: boolean) => void;
	ownerCandidates?: TransferCandidate[];
	onChangeOwner?: (owner: ShareOwner) => void;
	roleDescriptions?: Record<ShareRole, string>;
	canInviteGuests?: boolean;
	children?: React.ReactNode;
}

export function ShareAccessPanel(props: ShareAccessPanelProps) {
	const { draft, onDraftChange, canManage, withRoles, children } = props;
	const hasNotifyToggle = canManage && props.canNotify;
	const seenGuests = useSeenGuestCandidates(draft);
	const [guestGrantsByVisibility, setGuestGrantsByVisibility] = useState(() => initialGuestGrantsByVisibility(draft));
	const [rememberedDraft, setRememberedDraft] = useState(draft);
	if (rememberedDraft !== draft) {
		setRememberedDraft(draft);
		setGuestGrantsByVisibility((snapshots) => rememberGuestGrants(snapshots, draft));
	}
	const candidates = useMemo(() => {
		const keys = new Set(props.candidates.map((candidate) => candidate.key));
		return [...props.candidates, ...seenGuests.filter((guest) => !keys.has(guest.key))];
	}, [props.candidates, seenGuests]);
	const panel = { ...props, candidates };

	return (
		<div className='flex flex-col gap-3'>
			<VisibilityCards
				draft={draft}
				canShareToProject={props.canShareToProject}
				disabled={!canManage}
				onChange={(visibility) => {
					const next = switchShareVisibility(draft, visibility, guestGrantsByVisibility);
					setGuestGrantsByVisibility(next.snapshots);
					onDraftChange(next.draft);
				}}
			/>
			{draft.visibility === 'specific' && <SpecificPeopleList {...panel} />}
			{draft.visibility === 'project' && withRoles && <ProjectMemberList {...panel} />}
			{(hasNotifyToggle || Children.toArray(children).length > 0) && (
				<div className='mt-1 flex flex-col gap-2'>
					{hasNotifyToggle && (
						<NotifyPeopleToggle checked={props.notify} onCheckedChange={props.onNotifyChange} />
					)}
					{children}
				</div>
			)}
			{!canManage && (
				<p className='text-xs text-muted-foreground'>Only the owner or an admin can change who has access.</p>
			)}
		</div>
	);
}

function VisibilityCards({
	draft,
	canShareToProject,
	disabled,
	onChange,
}: {
	draft: ShareDraft;
	canShareToProject: boolean;
	disabled: boolean;
	onChange: (visibility: ShareDraft['visibility']) => void;
}) {
	if (!canShareToProject && draft.visibility === 'specific') {
		return null;
	}
	return (
		<div className='flex gap-3'>
			<VisibilityCard
				active={draft.visibility === 'project'}
				icon={<Globe className='size-5' />}
				label='Entire project'
				description='All project members'
				disabled={disabled || !canShareToProject}
				onClick={() => onChange('project')}
			/>
			<VisibilityCard
				active={draft.visibility === 'specific'}
				icon={<Users className='size-5' />}
				label='Specific people'
				description='Choose who has access'
				disabled={disabled}
				onClick={() => onChange('specific')}
			/>
		</div>
	);
}

function VisibilityCard({
	active,
	icon,
	label,
	description,
	disabled,
	onClick,
}: {
	active: boolean;
	icon: React.ReactNode;
	label: string;
	description: string;
	disabled: boolean;
	onClick: () => void;
}) {
	return (
		<button
			type='button'
			aria-pressed={active}
			disabled={disabled && !active}
			onClick={active ? undefined : onClick}
			className={cn(
				'flex flex-1 flex-col items-center gap-1.5 rounded-lg border py-3 shadow-xs transition-colors',
				active ? 'border-primary' : 'border-border',
				!active && !disabled && 'cursor-pointer hover:border-muted-foreground/30 hover:bg-muted/50',
				disabled && !active && 'opacity-50',
			)}
		>
			<div className='text-foreground'>{icon}</div>
			<span className='text-md font-medium text-foreground'>{label}</span>
			<span className='text-xs text-muted-foreground'>{description}</span>
		</button>
	);
}

/** Checking a row gives that person or group access with the default role, which can then be changed on the row. */
function SpecificPeopleList({
	draft,
	onDraftChange,
	owner,
	currentUserId,
	candidates,
	isLoadingCandidates,
	emptyMessage,
	withRoles,
	canManage,
	ownerCandidates,
	onChangeOwner,
	roleDescriptions,
	canInviteGuests = false,
}: ShareAccessPanelProps) {
	const [defaultRole, setDefaultRole] = useState<ShareRole>('viewer');
	const [search, setSearch] = useState('');
	const rows = canManage ? mergeWithGrants(candidates, draft) : draft.grants;
	const grantCount = draft.grants.length;
	const invite = canManage && canInviteGuests ? pendingGuestInvite(search, rows) : null;
	const listRows = invite ? [...rows, invite] : rows;

	return (
		<SearchableList
			rows={listRows}
			search={search}
			onSearchChange={setSearch}
			isLoading={canManage && isLoadingCandidates}
			emptyMessage={canManage ? (emptyMessage ?? 'No other members in this project') : 'Nobody else has access'}
			header={
				<ListHeader label={`${grantCount} with access`}>
					{canManage && withRoles && (
						<>
							<span className='text-xs text-muted-foreground'>Default</span>
							<ShareRoleSelect
								role={defaultRole}
								ariaLabel='Default role for the people you add'
								descriptions={roleDescriptions}
								onChange={setDefaultRole}
							/>
						</>
					)}
				</ListHeader>
			}
			owner={
				owner && (
					<OwnerRow
						owner={owner}
						currentUserId={currentUserId}
						candidates={canManage ? ownerCandidates : undefined}
						onChange={onChangeOwner}
					/>
				)
			}
			renderRow={(row) => {
				const grant = findGrant(draft, row.key);
				return (
					<AccessRow
						key={row.key}
						candidate={row}
						currentUserId={currentUserId}
						selection={
							canManage
								? {
										checked: grant !== undefined,
										onToggle: () => {
											onDraftChange(
												toggleGrant(draft, row, row.kind === 'guest' ? 'viewer' : defaultRole),
											);
											if (
												row.kind === 'guest' &&
												grant &&
												parseInviteEmail(search) === row.name
											) {
												setSearch('');
											}
										},
									}
								: undefined
						}
					>
						{row.kind === 'guest' ? (
							<span className='px-2 text-xs text-muted-foreground'>{SHARE_ROLE_LABELS.viewer}</span>
						) : (
							withRoles && (
								<RoleControl
									role={grant?.role ?? defaultRole}
									ariaLabel={`Role for ${row.name}`}
									isMuted={grant === undefined}
									isDisabled={grant === undefined}
									canManage={canManage}
									descriptions={roleDescriptions}
									onChange={(role) => onDraftChange(setGrantRole(draft, row, role))}
								/>
							)
						)}
					</AccessRow>
				);
			}}
		/>
	);
}

/** Every project member can open it; the owner picks a role for everyone and can change it for a few people. */
function ProjectMemberList({
	draft,
	onDraftChange,
	owner,
	currentUserId,
	candidates,
	isLoadingCandidates,
	canManage,
	ownerCandidates,
	onChangeOwner,
	roleDescriptions,
	canInviteGuests = false,
}: ShareAccessPanelProps) {
	const [isExpanded, setIsExpanded] = useState(false);
	const [areInvitesExpanded, setAreInvitesExpanded] = useState(
		draft.grants.some((grant) => grant.kind === 'guest') ||
			candidates.some((candidate) => candidate.kind === 'guest'),
	);
	const [search, setSearch] = useState('');
	const rows = canManage ? mergeWithGrants(candidates, draft) : draft.grants;
	const people = rows.filter((row) => row.kind === 'user');
	const guests = rows.filter((row) => row.kind === 'guest');
	const invite = canManage && canInviteGuests ? pendingGuestInvite(search, [...people, ...guests]) : null;
	const visibleGuests = shareListSections(guests, search).invites;
	const inviteRows = invite ? [...visibleGuests, invite] : visibleGuests;
	const visiblePeople = shareListSections(people, search).people;
	const showInvites = canInviteGuests || guests.length > 0;

	const onSearchChange = (value: string) => {
		setSearch(value);
		const isEmail = parseInviteEmail(value) !== null;
		if (isEmail) {
			setAreInvitesExpanded(true);
		}
		if (value.trim() && (!isEmail || shareListSections(people, value).people.length > 0)) {
			setIsExpanded(true);
		}
	};

	return (
		<div className='flex flex-col gap-2'>
			<ShareSearchField
				value={search}
				onChange={onSearchChange}
				placeholder={canInviteGuests ? 'Search people or email' : 'Search people'}
			/>
			<FoldableShareBox
				header={
					<ListHeader
						label='Everyone in the project'
						isExpanded={isExpanded}
						onToggle={() => setIsExpanded((open) => !open)}
					>
						<span className='text-xs text-muted-foreground'>Default</span>
						<RoleControl
							role={draft.projectRole}
							ariaLabel='Role for everyone in the project'
							canManage={canManage}
							descriptions={roleDescriptions}
							onChange={(role) => onDraftChange(setRoleForWholeProject(draft, role))}
						/>
					</ListHeader>
				}
				isExpanded={isExpanded}
			>
				{!search && owner && (
					<OwnerRow
						owner={owner}
						currentUserId={currentUserId}
						candidates={canManage ? ownerCandidates : undefined}
						onChange={onChangeOwner}
					/>
				)}
				{canManage && isLoadingCandidates ? (
					<div className='flex justify-center py-3'>
						<Loader2 className='size-4 animate-spin text-muted-foreground' />
					</div>
				) : visiblePeople.length === 0 ? (
					<div className='py-3 text-center text-sm text-muted-foreground'>
						{search ? 'No one matches this search' : 'No other members in this project'}
					</div>
				) : (
					visiblePeople.map((row) => (
						<AccessRow key={row.key} candidate={row} currentUserId={currentUserId}>
							<RoleControl
								role={projectMemberRole(draft, row.key)}
								ariaLabel={`Role for ${row.name}`}
								isMuted={!isProjectOverride(draft, row.key)}
								canManage={canManage}
								descriptions={roleDescriptions}
								onChange={(role) => onDraftChange(setProjectMemberRole(draft, row, role))}
							/>
						</AccessRow>
					))
				)}
			</FoldableShareBox>
			{showInvites && (
				<FoldableShareBox
					header={
						<ListHeader
							label='External invite'
							isExpanded={areInvitesExpanded}
							onToggle={() => setAreInvitesExpanded((open) => !open)}
						/>
					}
					isExpanded={areInvitesExpanded}
				>
					{inviteRows.length === 0 ? (
						<div className='py-3 text-center text-sm text-muted-foreground'>
							Type an email above to invite someone outside the project
						</div>
					) : (
						inviteRows.map((row) => {
							const grant = findGrant(draft, row.key);
							return (
								<AccessRow
									key={row.key}
									candidate={row}
									selection={
										canManage
											? {
													checked: grant !== undefined,
													onToggle: () => {
														onDraftChange(toggleGrant(draft, row, 'viewer'));
														if (grant && parseInviteEmail(search) === row.name) {
															setSearch('');
														}
													},
												}
											: undefined
									}
								>
									<span className='px-2 text-xs text-muted-foreground'>
										{SHARE_ROLE_LABELS.viewer}
									</span>
								</AccessRow>
							);
						})
					)}
				</FoldableShareBox>
			)}
		</div>
	);
}

function SearchableList({
	rows,
	search: searchValue,
	onSearchChange,
	isLoading,
	emptyMessage,
	header,
	owner,
	renderRow,
}: {
	rows: ShareCandidate[];
	search?: string;
	onSearchChange?: (search: string) => void;
	isLoading: boolean;
	emptyMessage: string;
	header: React.ReactNode;
	owner: React.ReactNode;
	renderRow: (row: ShareCandidate) => React.ReactNode;
}) {
	const [internalSearch, setInternalSearch] = useState('');
	const search = searchValue ?? internalSearch;
	const setSearch = onSearchChange ?? setInternalSearch;
	const { groups, people, invites } = useMemo(() => shareListSections(rows, search), [rows, search]);
	const isEmpty = groups.length === 0 && people.length === 0 && invites.length === 0;

	return (
		<div className='flex flex-col gap-2'>
			<ShareSearchField
				value={search}
				onChange={setSearch}
				placeholder={
					rows.some((row) => row.kind === 'group') ? 'Search people or groups' : 'Search people or email'
				}
			/>
			<FoldableShareBox header={header} isExpanded>
				{!search && owner}
				{isLoading ? (
					<div className='flex justify-center py-3'>
						<Loader2 className='size-4 animate-spin text-muted-foreground' />
					</div>
				) : isEmpty ? (
					<div className='py-3 text-center text-sm text-muted-foreground'>
						{search ? 'No one matches this search' : emptyMessage}
					</div>
				) : (
					<>
						{groups.length > 0 && <SectionLabel>Groups</SectionLabel>}
						{groups.map(renderRow)}
						{people.length > 0 && (groups.length > 0 || invites.length > 0) && (
							<SectionLabel>People</SectionLabel>
						)}
						{people.map(renderRow)}
						{invites.length > 0 && <SectionLabel>External invite</SectionLabel>}
						{invites.map(renderRow)}
					</>
				)}
			</FoldableShareBox>
		</div>
	);
}

function ShareSearchField({
	value,
	onChange,
	placeholder,
}: {
	value: string;
	onChange: (value: string) => void;
	placeholder: string;
}) {
	return (
		<div className='relative'>
			<SearchIcon className='pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground' />
			<Input
				type='search'
				placeholder={placeholder}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				className='h-8 bg-panel pl-8 text-sm'
			/>
		</div>
	);
}

function FoldableShareBox({
	header,
	isExpanded,
	children,
}: {
	header: React.ReactNode;
	isExpanded: boolean;
	children: React.ReactNode;
}) {
	return (
		<div className='rounded-lg border'>
			{header}
			{isExpanded && <div className='max-h-56 overflow-y-auto p-1'>{children}</div>}
		</div>
	);
}

function ListHeader({
	label,
	isExpanded,
	onToggle,
	children,
}: {
	label: string;
	isExpanded?: boolean;
	onToggle?: () => void;
	children?: React.ReactNode;
}) {
	return (
		<div className={cn('flex h-10 items-center gap-2 px-3', (onToggle === undefined || isExpanded) && 'border-b')}>
			{onToggle ? (
				<button
					type='button'
					aria-expanded={isExpanded}
					aria-label={isExpanded ? `Hide ${label}` : `Show ${label}`}
					onClick={onToggle}
					className='flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-left'
				>
					<ChevronDown
						className={cn(
							'size-3.5 shrink-0 text-muted-foreground transition-transform',
							!isExpanded && '-rotate-90',
						)}
					/>
					<span className='truncate text-xs font-medium text-muted-foreground'>{label}</span>
				</button>
			) : (
				<span className='flex-1 text-xs font-medium text-muted-foreground'>{label}</span>
			)}
			{children}
		</div>
	);
}

function OwnerRow({
	owner,
	currentUserId,
	candidates,
	onChange,
}: {
	owner: ShareOwner;
	currentUserId?: string;
	candidates?: TransferCandidate[];
	onChange?: (owner: ShareOwner) => void;
}) {
	return (
		<AccessRow
			candidate={{ key: 'owner', kind: 'user', id: owner.id, name: owner.name, detail: owner.email }}
			currentUserId={currentUserId}
		>
			{onChange && candidates?.length ? (
				<OwnerSelect candidates={candidates} onChange={onChange} />
			) : (
				<span className='px-2 text-xs text-muted-foreground'>Owner</span>
			)}
		</AccessRow>
	);
}

function OwnerSelect({
	candidates,
	onChange,
}: {
	candidates: TransferCandidate[];
	onChange: (owner: ShareOwner) => void;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant='ghost-muted'
					size='sm'
					aria-label='Change owner'
					className='h-7 shrink-0 gap-1 rounded-full px-2 text-xs font-normal'
				>
					Owner
					<ChevronDown className='size-3' />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align='end' className='max-h-64 w-60 overflow-y-auto'>
				<DropdownMenuLabel className='text-xs font-normal text-muted-foreground'>
					Transfer ownership to
				</DropdownMenuLabel>
				{candidates.map((candidate) => (
					<DropdownMenuItem
						key={candidate.id}
						className='py-1.5'
						disabled={!candidate.hasTableAccess}
						onSelect={() => onChange(candidate)}
					>
						<div className='flex min-w-0 flex-col gap-0.5'>
							<span className='truncate text-xs font-medium'>{candidate.name}</span>
							<span className='truncate text-[11px] leading-tight text-muted-foreground'>
								{candidate.hasTableAccess ? candidate.email : MISSING_TABLE_ACCESS_REASON}
							</span>
						</div>
					</DropdownMenuItem>
				))}
				{candidates.every((candidate) => !candidate.hasTableAccess) && (
					<p className='px-2 py-1.5 text-[11px] leading-tight text-muted-foreground'>
						{NO_ELIGIBLE_RECIPIENT_MESSAGE}
					</p>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function AccessRow({
	candidate,
	currentUserId,
	selection,
	children,
}: {
	candidate: ShareCandidate;
	currentUserId?: string;
	selection?: { checked: boolean; onToggle: () => void };
	children?: React.ReactNode;
}) {
	const isGuest = candidate.kind === 'guest';
	const name =
		candidate.kind === 'user' && candidate.id === currentUserId
			? `${candidate.name} (you)`
			: isGuest
				? 'External invite'
				: candidate.name;
	const identity = (
		<>
			<CandidateAvatar candidate={candidate} />
			<div className='min-w-0 flex-1'>
				<div className='truncate text-sm font-medium'>{name}</div>
				<div className='truncate text-xs text-muted-foreground'>
					{isGuest ? candidate.name : candidate.detail}
				</div>
			</div>
		</>
	);
	return (
		<div className='flex min-h-11 items-center gap-1 rounded-md pr-1 hover:bg-muted/50'>
			{selection ? (
				<label className='flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-2 py-1.5'>
					<Checkbox
						aria-label={isGuest ? `Invite ${candidate.name}` : name}
						checked={selection.checked}
						onCheckedChange={selection.onToggle}
					/>
					{identity}
				</label>
			) : (
				<div className='flex min-w-0 flex-1 items-center gap-3 px-2 py-1.5'>{identity}</div>
			)}
			{children}
		</div>
	);
}

function RoleControl({
	role,
	ariaLabel,
	isMuted = false,
	isDisabled = false,
	canManage,
	descriptions,
	onChange,
}: {
	role: ShareRole;
	ariaLabel: string;
	isMuted?: boolean;
	isDisabled?: boolean;
	canManage: boolean;
	descriptions?: Record<ShareRole, string>;
	onChange: (role: ShareRole) => void;
}) {
	if (!canManage) {
		return <span className='px-2 text-xs text-muted-foreground'>{SHARE_ROLE_LABELS[role]}</span>;
	}
	return (
		<ShareRoleSelect
			role={role}
			ariaLabel={ariaLabel}
			disabled={isDisabled}
			className={cn(isMuted && 'opacity-50')}
			descriptions={descriptions}
			onChange={onChange}
		/>
	);
}

function NotifyPeopleToggle({
	checked,
	onCheckedChange,
}: {
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
}) {
	return (
		<div className='flex min-h-8 items-center justify-between gap-3'>
			<label htmlFor='notify-people' className='text-sm font-medium'>
				Notify people by email
			</label>
			<Switch id='notify-people' checked={checked} onCheckedChange={onCheckedChange} />
		</div>
	);
}

export function CandidateAvatar({ candidate }: { candidate: Pick<ShareCandidate, 'kind' | 'name'> }) {
	if (candidate.kind === 'group') {
		return (
			<div className='flex size-6 shrink-0 items-center justify-center rounded-full bg-muted'>
				<Users className='size-3.5' />
			</div>
		);
	}
	if (candidate.kind === 'guest') {
		return (
			<div className='flex size-6 shrink-0 items-center justify-center rounded-full bg-muted'>
				<Mail className='size-3.5' />
			</div>
		);
	}
	return <Avatar username={candidate.name} size='sm' />;
}

function SectionLabel({ children }: { children: React.ReactNode }) {
	return <div className='px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground'>{children}</div>;
}

/** Keeps people who already have access listed even when they are no longer offered as candidates. */
function mergeWithGrants(candidates: ShareCandidate[], draft: ShareDraft): ShareCandidate[] {
	const candidateKeys = new Set(candidates.map((candidate) => candidate.key));
	return [...candidates, ...draft.grants.filter((grant) => !candidateKeys.has(grant.key))];
}

function useSeenGuestCandidates(draft: ShareDraft): ShareCandidate[] {
	const [seen, setSeen] = useState<ShareCandidate[]>(() => rememberShareGuests([], draft.grants));
	const next = rememberShareGuests(seen, draft.grants);
	if (next.length !== seen.length) {
		setSeen(next);
	}
	return next;
}
