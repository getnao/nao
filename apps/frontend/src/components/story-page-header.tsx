import { redactSecrets } from '@nao/shared/secret-redaction';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import {
	Activity,
	CircleAlert,
	Code,
	Ellipsis,
	Eye,
	Loader2,
	Mail,
	Pencil,
	RefreshCw,
	RotateCcw,
	Save,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import type { StoryViewMode } from '@/components/side-panel/story-viewer.types';
import type { StoryDownloadOptions } from '@/components/story-download';
import type {
	CustomStoryElementSelection,
	CustomStoryViewModeControls,
} from '@/components/custom-story/custom-story-view-mode';
import type { StoryChatControls } from '@/components/story-chat-button';
import type { StoryVersionEntry } from '@/components/story-version-nav';
import { FixInChatButton } from '@/components/fix-in-chat-button';
import {
	CustomStoryUnsavedFilesBar,
	CustomStoryViewModeToggle,
	ElementSelectionToggle,
	isCustomStoryViewMode,
} from '@/components/custom-story/custom-story-view-mode';
import { EditableStoryTitle } from '@/components/editable-story-title';
import { HostStoryMenuItems } from '@/components/mcp-app/host-story-menu-items';
import { FolderPickerDialog } from '@/components/stories-folder-picker-dialog';
import { StoryChatButton } from '@/components/story-chat-button';
import { StoryOriginLabel } from '@/components/story-origin-label';
import { StoryDownloadMenu, canDownloadStory } from '@/components/story-download';
import {
	ShareButton,
	StoryArchiveMenuItem,
	StoryCertifyMenuItem,
	StoryDuplicateMenuItem,
	StoryFavoriteMenuItem,
	StoryFavoritedButton,
	StoryFeedbackButtons,
} from '@/components/story-header-actions';
import { StoryMonitoringMenuItem } from '@/components/story-monitoring-dialog';
import { StoryFolderPickerDialog, StoryMoveToFolderMenuItem } from '@/components/story-move-to-folder';
import { describeViewedVersion, StoryVersionNav } from '@/components/story-version-nav';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SwitchIndicator } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useMovableStory } from '@/hooks/use-movable-story';
import { useTimeAgo } from '@/hooks/use-time-ago';
import { useMcpAppHost } from '@/lib/mcp-app-session';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';
import { requestAsk, requestAskWithText } from '@/stores/ask-bar';

const AUTO_FIX_POLL_INTERVAL_MS = 5_000;
const FAILED_STORY_POLL_INTERVAL_MS = 30_000;
const REFRESH_BANNER_CLASS_NAME =
	'flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/5 px-4 py-2 text-xs md:px-6';
const REFRESH_BANNER_ICON_CLASS_NAME = 'size-3.5 shrink-0 text-amber-600 dark:text-amber-500';

interface LiveControls {
	isLive: boolean;
	cachedAt?: string | Date | null;
	lastRefreshFailure?: StoryRefreshFailure | null;
	isRefreshing?: boolean;
	canRefresh?: boolean;
	isUpdating?: boolean;
	onRefresh?: () => void;
	/** When provided, clicking the badge opens settings. Otherwise the badge is read-only. */
	onOpenSettings?: () => void;
	/** Viewers of a shared story get the live actions in the actions menu instead of the header badge. */
	isInActionsMenu?: boolean;
	onManageNotifications?: () => void;
}

export interface StoryRefreshFailure {
	errorMessage: string;
	failedAt: string | Date;
}

interface ClassicViewModeControls {
	viewMode: StoryViewMode;
	onViewModeChange: (mode: StoryViewMode) => void;
	canEdit?: boolean;
	isAgentRunning?: boolean;
	isCodeDirty?: boolean;
	isCodeValid?: boolean;
	onSave?: () => void;
	onCancel?: () => void;
	isSaving?: boolean;
	saveError?: string | null;
	isEditLocked?: boolean;
}

type ViewModeControls = ClassicViewModeControls | CustomStoryViewModeControls;

interface VersionControls {
	currentVersion: number;
	versions: StoryVersionEntry[];
	versionDate?: string | Date | null;
	isViewingLatest: boolean;
	onSelectVersion: (version: number) => void;
	onRestore?: () => void;
	isRestoreDisabled?: boolean;
}

export interface StoryPageHeaderProps {
	title: string;
	authorName?: string;
	storyChat?: StoryChatControls;
	/** Offers to copy the story into a new standalone story of the user. */
	canDuplicate?: boolean;
	/** The version the copy is made from; the latest one when omitted. */
	viewedVersionNumber?: number;
	live?: LiveControls;
	download?: StoryDownloadOptions;
	storyId?: string | null;
	canRename?: boolean;
	isShared?: boolean;
	onShare?: () => void;
	onOpenAnalytics?: () => void;
	viewModeControls?: ViewModeControls;
	versionControls?: VersionControls;
	elementSelection?: CustomStoryElementSelection;
}

export function StoryPageHeader(props: StoryPageHeaderProps) {
	const host = useMcpAppHost();
	if (!host) {
		return <StoryPageHeaderContent {...props} />;
	}
	const ownedStoryId = props.storyChat?.isOwner ? (props.storyId ?? props.storyChat.storyId) : null;
	return (
		<StoryPageHeaderContent
			{...withoutChanges(props, host.canAsk)}
			isViewOnly
			hostActionsStoryId={host.canAsk ? ownedStoryId : null}
		/>
	);
}

function StoryPageHeaderContent({
	title,
	authorName,
	storyChat,
	canDuplicate = false,
	viewedVersionNumber,
	live,
	download,
	storyId,
	canRename = false,
	isShared = false,
	onShare,
	onOpenAnalytics,
	viewModeControls,
	versionControls,
	elementSelection,
	isViewOnly = false,
	hostActionsStoryId,
}: StoryPageHeaderProps & { isViewOnly?: boolean; hostActionsStoryId?: string | null }) {
	const pendingHostRequest = useRef<string | null>(null);
	const [isFolderPickerOpen, setIsFolderPickerOpen] = useState(false);
	const movableStory = useMovableStory(isViewOnly ? null : storyId);
	const liveMenu = live?.isLive && live.isInActionsMenu ? live : undefined;
	const originStoryId = versionControls ? (storyId ?? storyChat?.storyId) : null;
	const managedStoryId = isViewOnly ? null : storyId;
	const showActionsMenu =
		(download && canDownloadStory(download)) ||
		!!managedStoryId ||
		!!onOpenAnalytics ||
		!!liveMenu ||
		!!hostActionsStoryId;

	return (
		<div className='shrink-0'>
			<header className='flex items-center gap-2 border-b bg-background px-4 py-2.5 md:px-6'>
				<StoryTitleRow
					title={title}
					storyId={storyId}
					canRename={canRename}
					authorName={authorName}
					originStoryId={originStoryId}
				/>

				<div className='ml-auto flex shrink-0 items-center gap-2'>
					{versionControls && (
						<StoryVersionNav
							storyId={storyId}
							currentVersion={versionControls.currentVersion}
							versions={versionControls.versions}
							onSelectVersion={versionControls.onSelectVersion}
							onOpenQuickQuestion={storyChat?.canChat ? (chatId) => requestAsk({ chatId }) : undefined}
						/>
					)}
					{viewModeControls && <ViewModeToggle controls={viewModeControls} />}

					{storyChat && <StoryChatButton {...storyChat} />}

					{live && !live.isInActionsMenu && <LiveStoryControls live={live} />}
					{liveMenu?.cachedAt && <LiveStoryTimestamp cachedAt={liveMenu.cachedAt} />}

					{managedStoryId && <StoryFeedbackButtons storyId={managedStoryId} />}

					{managedStoryId && <StoryFavoritedButton storyId={managedStoryId} />}

					{onShare && <ShareButton isShared={isShared} onShare={onShare} />}

					{elementSelection && <ElementSelectionToggle {...elementSelection} />}

					{showActionsMenu && (
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button
									variant='ghost'
									size='icon-sm'
									className='hover:rounded-full'
									aria-label='More actions'
								>
									<Ellipsis className='size-3.5' strokeWidth={2.25} />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent
								align='end'
								className='w-auto min-w-20'
								onCloseAutoFocus={(event) => {
									if (pendingHostRequest.current !== null) {
										event.preventDefault();
										requestAskWithText(pendingHostRequest.current);
										pendingHostRequest.current = null;
									}
								}}
							>
								{download && <StoryDownloadMenu {...download} />}
								{managedStoryId && <StoryCertifyMenuItem storyId={managedStoryId} />}
								{managedStoryId && <StoryFavoriteMenuItem storyId={managedStoryId} />}
								{(movableStory || hostActionsStoryId) && (
									<StoryMoveToFolderMenuItem onSelect={() => setIsFolderPickerOpen(true)} />
								)}
								{onOpenAnalytics && (
									<StoryMonitoringMenuItem storyId={storyId} onSelect={onOpenAnalytics} />
								)}
								{liveMenu && <LiveStoryMenuItems live={liveMenu} />}
								{canDuplicate && storyId && (
									<StoryDuplicateMenuItem storyId={storyId} versionNumber={viewedVersionNumber} />
								)}
								{managedStoryId && <StoryArchiveMenuItem storyId={managedStoryId} />}
								{hostActionsStoryId && (
									<HostStoryMenuItems
										startRequest={(text) => {
											pendingHostRequest.current = text;
										}}
									/>
								)}
							</DropdownMenuContent>
						</DropdownMenu>
					)}
				</div>
			</header>

			{live && (
				<StoryRefreshStatusBanner
					storyId={storyId}
					failure={live.lastRefreshFailure}
					isRetrying={live.isRefreshing}
					hasUnsavedEdits={hasUnsavedViewEdits(viewModeControls)}
				/>
			)}
			<StorySubHeader viewModeControls={viewModeControls} versionControls={versionControls} />
			{movableStory && isFolderPickerOpen && (
				<StoryFolderPickerDialog story={movableStory} onClose={() => setIsFolderPickerOpen(false)} />
			)}
			{hostActionsStoryId && isFolderPickerOpen && (
				<FolderPickerDialog
					open
					onOpenChange={setIsFolderPickerOpen}
					target={{ type: 'story', storyId: hostActionsStoryId }}
					isOwner
				/>
			)}
		</div>
	);
}

/**
 * In a conversation the page only shows the story: whatever would change it, share it or start a chat goes. Picking
 * blocks stays when the conversation takes questions, since they are asked there.
 */
function withoutChanges(props: StoryPageHeaderProps, canAskHost: boolean): StoryPageHeaderProps {
	const { viewModeControls, versionControls } = props;
	const elementSelection = canAskHost ? props.elementSelection : undefined;
	return {
		...props,
		storyChat: undefined,
		canDuplicate: false,
		canRename: false,
		live: canAskHost && props.live ? { ...props.live, onRefresh: undefined } : undefined,
		onShare: undefined,
		onOpenAnalytics: undefined,
		elementSelection,
		viewModeControls:
			viewModeControls && isCustomStoryViewModeControls(viewModeControls)
				? {
						...viewModeControls,
						elementSelection: canAskHost ? viewModeControls.elementSelection : undefined,
						unsavedFiles: undefined,
					}
				: viewModeControls && { ...viewModeControls, canEdit: false, onSave: undefined },
		versionControls: versionControls && { ...versionControls, onRestore: undefined },
	};
}

/**
 * Keeps the title, author and origin on one line: what doesn't fit wraps onto a hidden second line.
 * The title gives way first, and an origin pushed out of view shows in a tooltip over the title.
 */
function StoryTitleRow({
	title,
	storyId,
	canRename,
	authorName,
	originStoryId,
}: {
	title: string;
	storyId?: string | null;
	canRename: boolean;
	authorName?: string;
	originStoryId?: string | null;
}) {
	const [hiddenOrigin, setHiddenOrigin] = useState<string | null>(null);
	const [isTooltipOpen, setIsTooltipOpen] = useState(false);

	return (
		<Tooltip open={isTooltipOpen && !!hiddenOrigin} onOpenChange={setIsTooltipOpen}>
			<TooltipTrigger asChild>
				<div className='-ml-1 flex h-6 min-w-0 flex-1 flex-wrap items-center gap-x-2 overflow-hidden pl-1'>
					<EditableStoryTitle
						storyId={storyId}
						title={title}
						canEdit={canRename}
						heading='h1'
						className='min-w-20 max-w-max grow-[1000] basis-20 truncate text-base font-medium'
						inputClassName='text-base font-medium'
					/>
					{authorName && (
						<span className='hidden shrink-0 text-sm text-muted-foreground sm:inline'>by {authorName}</span>
					)}
					{originStoryId && <StoryOriginLabel storyId={originStoryId} onHiddenChange={setHiddenOrigin} />}
				</div>
			</TooltipTrigger>
			<TooltipContent align='start'>{hiddenOrigin}</TooltipContent>
		</Tooltip>
	);
}

function ViewModeToggle({ controls }: { controls: ViewModeControls }) {
	if (isCustomStoryViewModeControls(controls)) {
		return <CustomStoryViewModeToggle {...controls} />;
	}

	const {
		viewMode,
		onViewModeChange,
		canEdit = false,
		isAgentRunning = false,
		isSaving = false,
		isEditLocked = false,
	} = controls;

	return (
		<div className='flex items-center gap-1.5 rounded-full border p-0.5'>
			<Button
				variant='ghost'
				className={cn(
					'size-5.5 px-2',
					viewMode === 'preview' && 'bg-accent rounded-full',
					'hover:rounded-full',
				)}
				onClick={() => onViewModeChange('preview')}
				disabled={isSaving}
				aria-label='Preview'
			>
				<Eye className='size-3' strokeWidth={2.25} />
			</Button>
			{canEdit && (
				<Button
					variant='ghost'
					className={cn(
						'size-5.5 px-2',
						viewMode === 'edit' && 'bg-accent rounded-full',
						'hover:rounded-full',
					)}
					onClick={() => onViewModeChange('edit')}
					disabled={isAgentRunning || isSaving || isEditLocked}
					aria-label='Edit'
				>
					<Pencil className='size-3' strokeWidth={2.25} />
				</Button>
			)}
			<Button
				variant='ghost'
				className={cn('size-5.5 px-2', viewMode === 'code' && 'bg-accent rounded-full', 'hover:rounded-full')}
				onClick={() => onViewModeChange('code')}
				disabled={isSaving}
				aria-label='Code'
			>
				<Code className='size-3' strokeWidth={2.25} />
			</Button>
		</div>
	);
}

function hasUnsavedViewEdits(viewModeControls: ViewModeControls | undefined): boolean {
	if (!viewModeControls) {
		return false;
	}
	if (isCustomStoryViewModeControls(viewModeControls)) {
		return (viewModeControls.unsavedFiles?.count ?? 0) > 0;
	}
	return viewModeControls.isCodeDirty ?? false;
}

function StorySubHeader({
	viewModeControls,
	versionControls,
}: {
	viewModeControls?: ViewModeControls;
	versionControls?: VersionControls;
}) {
	const classicControls =
		viewModeControls && !isCustomStoryViewModeControls(viewModeControls) ? viewModeControls : undefined;
	const customUnsaved =
		viewModeControls && isCustomStoryViewModeControls(viewModeControls) ? viewModeControls.unsavedFiles : undefined;
	const viewMode = classicControls?.viewMode ?? 'preview';
	const isCodeDirty = classicControls?.isCodeDirty ?? false;
	const isEditing = viewMode === 'edit' || isCodeDirty;

	if (customUnsaved) {
		return <CustomStoryUnsavedFilesBar unsavedFiles={customUnsaved} />;
	}

	if (classicControls && isEditing) {
		const { onViewModeChange, onCancel, isCodeValid = true, onSave, isSaving = false, saveError } = classicControls;
		return (
			<div className='flex items-center justify-between gap-3 border-b bg-muted/40 px-4 py-2 md:px-6'>
				{saveError ? (
					<SaveErrorAlert message={saveError} />
				) : (
					<span className='text-xs text-muted-foreground'>
						{unsavedStoryBannerLabel(viewMode, isCodeValid)}
					</span>
				)}
				<div className='flex items-center gap-2'>
					<Button
						variant='outline'
						size='sm'
						onClick={onCancel ?? (() => onViewModeChange('preview'))}
						disabled={isSaving}
					>
						Cancel
					</Button>
					<Button
						variant='primary-gradient'
						size='sm'
						onClick={onSave}
						disabled={isSaving || (viewMode === 'code' && !isCodeValid)}
						isLoading={isSaving}
						className='gap-1.5'
					>
						<Save className='size-3' strokeWidth={2.25} />
						<span>Save</span>
						<kbd className='text-[10px] opacity-60 font-sans'>⌘S</kbd>
					</Button>
				</div>
			</div>
		);
	}

	if (versionControls && !versionControls.isViewingLatest) {
		const restoreError = classicControls?.saveError;
		return (
			<div className='flex items-center justify-between border-b bg-muted/40 px-4 py-2 md:px-6'>
				{restoreError ? (
					<SaveErrorAlert message={restoreError} />
				) : (
					<span className='text-xs text-muted-foreground'>
						{describeViewedVersion(versionControls.versionDate, versionControls.currentVersion)}
					</span>
				)}
				{versionControls.onRestore && (
					<Button
						variant='outline'
						size='sm'
						onClick={versionControls.onRestore}
						disabled={versionControls.isRestoreDisabled}
						className='gap-1.5 rounded-full'
					>
						<RotateCcw className='size-3' strokeWidth={2.25} />
						<span>Restore</span>
					</Button>
				)}
			</div>
		);
	}

	return null;
}

function unsavedStoryBannerLabel(viewMode: string, isCodeValid: boolean) {
	if (viewMode === 'edit') {
		return 'Editing';
	}
	if (viewMode === 'code') {
		return isCodeValid ? 'Editing code' : 'Fix validation errors to save';
	}
	return 'Unsaved changes';
}

function SaveErrorAlert({ message }: { message: string }) {
	return (
		<span role='alert' className='flex items-center gap-1.5 text-xs text-destructive'>
			<CircleAlert className='size-3.5 shrink-0' />
			{message}
		</span>
	);
}

function isCustomStoryViewModeControls(controls: ViewModeControls): controls is CustomStoryViewModeControls {
	return isCustomStoryViewMode(controls.viewMode);
}

function LiveStoryControls({ live }: { live: LiveControls }) {
	const {
		isLive,
		cachedAt,
		isRefreshing = false,
		canRefresh = Boolean(live.onRefresh),
		isUpdating = false,
		onRefresh,
		onOpenSettings,
	} = live;

	if (!onOpenSettings) {
		if (!isLive) {
			return null;
		}
		return (
			<>
				<Tooltip>
					<TooltipTrigger asChild>
						<div className='flex items-center gap-2 border rounded-full px-2 py-0.75'>
							<Activity className='size-3.5 text-foreground' strokeWidth={2.25} />
							<span className='text-xs font-medium'>Live story</span>
							<SwitchIndicator checked={isLive} />
						</div>
					</TooltipTrigger>
					<TooltipContent>Live story</TooltipContent>
				</Tooltip>
				{cachedAt && <LiveStoryTimestamp cachedAt={cachedAt} />}
				{canRefresh && onRefresh && <StoryRefreshButton isRefreshing={isRefreshing} onRefresh={onRefresh} />}
			</>
		);
	}

	return (
		<>
			<Tooltip>
				<TooltipTrigger asChild>
					<span className='inline-flex' tabIndex={isUpdating ? 0 : undefined}>
						<button
							type='button'
							onClick={onOpenSettings}
							disabled={isUpdating}
							className={cn(
								'flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 border hover:bg-secondary rounded-full px-2 py-0.75',
								isUpdating && 'pointer-events-none',
							)}
						>
							<>
								<Activity className='size-3.5 text-foreground' strokeWidth={2.25} />
								<span className='text-xs font-medium'>Live story</span>
								{isUpdating ? (
									<Loader2 className='size-3.5 animate-spin' strokeWidth={2.25} />
								) : (
									<SwitchIndicator checked={isLive} />
								)}
							</>
						</button>
					</span>
				</TooltipTrigger>
				<TooltipContent>
					{isLive ? (isUpdating ? 'Updating...' : 'Live story settings') : 'Enable live mode'}
				</TooltipContent>
			</Tooltip>
			{isLive && cachedAt && <LiveStoryTimestamp cachedAt={cachedAt} />}
			{isLive && canRefresh && onRefresh && (
				<StoryRefreshButton isRefreshing={isRefreshing} onRefresh={onRefresh} />
			)}
		</>
	);
}

function LiveStoryMenuItems({ live }: { live: LiveControls }) {
	const { isRefreshing = false, canRefresh = Boolean(live.onRefresh), onRefresh, onManageNotifications } = live;

	return (
		<>
			{onManageNotifications && (
				<DropdownMenuItem onSelect={onManageNotifications}>
					<Mail strokeWidth={2.25} />
					<span>Notifications</span>
				</DropdownMenuItem>
			)}
			{canRefresh && onRefresh && (
				<DropdownMenuItem onSelect={onRefresh} disabled={isRefreshing}>
					{isRefreshing ? (
						<Loader2 className='animate-spin' strokeWidth={2.25} />
					) : (
						<RefreshCw strokeWidth={2.25} />
					)}
					<span>{isRefreshing ? 'Refreshing…' : 'Refresh data'}</span>
				</DropdownMenuItem>
			)}
		</>
	);
}

/** Stays hoverable while refreshing (no `disabled`) so its tooltip can say the refresh is in progress. */
export function StoryRefreshButton({ isRefreshing, onRefresh }: { isRefreshing: boolean; onRefresh: () => void }) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					variant='ghost'
					size='icon-sm'
					className='hover:rounded-full aria-disabled:cursor-default'
					onClick={isRefreshing ? undefined : onRefresh}
					aria-disabled={isRefreshing}
					aria-label='Refresh data'
				>
					{isRefreshing ? (
						<Loader2 className='size-3 animate-spin' strokeWidth={2.25} />
					) : (
						<RefreshCw className='size-3' strokeWidth={2.25} />
					)}
				</Button>
			</TooltipTrigger>
			<TooltipContent>{isRefreshing ? 'Story is refreshing' : 'Refresh data'}</TooltipContent>
		</Tooltip>
	);
}

export function LiveStoryTimestamp({ cachedAt }: { cachedAt: string | Date }) {
	const timestampMs = new Date(cachedAt).getTime();
	const timeAgo = useTimeAgo(timestampMs);

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<div className='flex items-center rounded-full py-0.75 text-xs text-muted-foreground -mr-1'>
					<span>{timeAgo.humanReadable.toLowerCase()}</span>
				</div>
			</TooltipTrigger>
			<TooltipContent>Updated {new Date(cachedAt).toLocaleString()}</TooltipContent>
		</Tooltip>
	);
}

export function StoryRefreshStatusBanner({
	storyId,
	failure,
	isRetrying = false,
	hasUnsavedEdits = false,
}: {
	storyId?: string | null;
	failure?: StoryRefreshFailure | null;
	isRetrying?: boolean;
	hasUnsavedEdits?: boolean;
}) {
	const autoFix = useStoryAutoFixStatus(storyId, failure ? new Date(failure.failedAt).getTime() : null);
	useRefetchWhenAutoFixEnds(autoFix, hasUnsavedEdits);

	if (autoFix && !isRetrying) {
		return (
			<div role='status' className={REFRESH_BANNER_CLASS_NAME}>
				<Loader2 className={cn(REFRESH_BANNER_ICON_CLASS_NAME, 'animate-spin')} />
				<span className='min-w-0 flex-1 font-medium'>
					{autoFix === 'fixing'
						? 'Story refresh failed. nao is fixing it…'
						: 'Story refresh failed. nao will start fixing it shortly…'}
				</span>
			</div>
		);
	}
	return failure ? <StoryRefreshFailureBanner failure={failure} isRetrying={isRetrying} /> : null;
}

function StoryRefreshFailureBanner({ failure, isRetrying }: { failure: StoryRefreshFailure; isRetrying: boolean }) {
	const failedAt = new Date(failure.failedAt);
	const timeAgo = useTimeAgo(failedAt.getTime());

	return (
		<div role={isRetrying ? 'status' : 'alert'} className={REFRESH_BANNER_CLASS_NAME}>
			{isRetrying ? (
				<Loader2 className={cn(REFRESH_BANNER_ICON_CLASS_NAME, 'animate-spin')} />
			) : (
				<CircleAlert className={REFRESH_BANNER_ICON_CLASS_NAME} />
			)}
			<div className='min-w-0 flex-1'>
				<span className='font-medium' title={failure.errorMessage}>
					{isRetrying ? 'Retrying story refresh…' : 'Story refresh failed.'}
				</span>
				<span className='ml-1 opacity-70' title={failedAt.toLocaleString()}>
					{timeAgo.humanReadable}
				</span>
			</div>
			{!isRetrying && (
				<FixInChatButton
					message={redactSecrets(
						`The story's latest data refresh failed:\n\n${failure.errorMessage}\n\nPlease check the story, fix the failing query, and refresh it again.`,
					)}
					className='h-7 shrink-0 gap-1.5 rounded-full'
				/>
			)}
		</div>
	);
}

/**
 * A fix keeps running after its new version hides the failure, so the status is read whatever the page shows.
 * A shown failure can still queue a fix, after a later scheduled retry fails too, so it is checked again meanwhile.
 */
function useStoryAutoFixStatus(storyId: string | null | undefined, failedAt: number | null) {
	const { data, refetch } = useQuery({
		...trpc.story.getAutoFixStatus.queryOptions(storyId ? { storyId } : skipToken),
		refetchInterval: (query) =>
			query.state.data ? AUTO_FIX_POLL_INTERVAL_MS : failedAt !== null ? FAILED_STORY_POLL_INTERVAL_MS : false,
	});
	const seenFailedAtRef = useRef(failedAt);
	useEffect(() => {
		if (failedAt === seenFailedAtRef.current) {
			return;
		}
		seenFailedAtRef.current = failedAt;
		if (failedAt !== null && storyId) {
			void refetch();
		}
	}, [failedAt, storyId, refetch]);
	return data ?? null;
}

/**
 * The fix saved a new version and refreshed the story outside this page, so every query it shows may be stale.
 * The reload waits for unsaved edits to be saved or discarded: it would move the page to the new version and drop them.
 */
function useRefetchWhenAutoFixEnds(autoFix: string | null, hasUnsavedEdits: boolean) {
	const queryClient = useQueryClient();
	const isRunning = Boolean(autoFix);
	const wasRunningRef = useRef(isRunning);
	const isRefetchPendingRef = useRef(false);
	useEffect(() => {
		if (wasRunningRef.current && !isRunning) {
			isRefetchPendingRef.current = true;
		}
		wasRunningRef.current = isRunning;
		if (isRefetchPendingRef.current && !hasUnsavedEdits) {
			isRefetchPendingRef.current = false;
			void queryClient.invalidateQueries();
		}
	}, [hasUnsavedEdits, isRunning, queryClient]);
}
