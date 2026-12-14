import {
	Activity,
	ChevronDown,
	Code,
	Ellipsis,
	Eye,
	Info,
	Loader2,
	Maximize2,
	Pencil,
	RotateCcw,
	Save,
	X,
} from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ShareSource } from '@nao/shared/types';
import type { StorySummary } from '@/lib/story.utils';
import type { StoryViewMode } from './story-viewer.types';
import type { StoryRefreshFailure } from '@/components/story-page-header';
import type { StoryAutoFix } from '@/lib/story-auto-fix';
import type { StoryDownloadOptions } from '@/components/story-download';
import type {
	CustomStoryElementSelection,
	CustomStoryViewModeControls,
} from '@/components/custom-story/custom-story-view-mode';
import type { StoryVersionEntry } from '@/components/story-version-nav';
import {
	CustomStoryElementSelectionToggle,
	CustomStoryUnsavedFilesBar,
	CustomStoryViewModeToggle,
	ElementSelectionToggle,
	isCustomStoryViewMode,
} from '@/components/custom-story/custom-story-view-mode';
import { useMentionedStoriesContext } from '@/contexts/mentioned-stories';
import { useEffectiveUserGroupFeatures } from '@/hooks/use-effective-user-group-features';
import { useIsMobile } from '@/hooks/use-is-mobile';
import { useLiveStoryHint } from '@/hooks/use-live-story-hint';
import { useMovableStory } from '@/hooks/use-movable-story';
import { StoryMonitoringMenuItem } from '@/components/story-monitoring-dialog';
import { StoryFolderPickerDialog, StoryMoveToFolderMenuItem } from '@/components/story-move-to-folder';
import { StoryDownloadMenu, canDownloadStory } from '@/components/story-download';
import {
	ShareButton,
	StoryArchiveMenuItem,
	StoryDuplicateMenuItem,
	StoryFavoriteMenuItem,
	StoryFavoritedButton,
	StoryFeedbackButtons,
} from '@/components/story-header-actions';
import { describeViewedVersion, StoryVersionNav } from '@/components/story-version-nav';
import { EditableStoryTitle } from '@/components/editable-story-title';
import { Button } from '@/components/ui/button';
import { Popover, PopoverAnchor, PopoverArrow, PopoverContent } from '@/components/ui/popover';
import { trpc } from '@/main';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SwitchIndicator } from '@/components/ui/switch';
import { LiveStoryTimestamp, StoryRefreshButton, StoryRefreshStatusBanner } from '@/components/story-page-header';
import { cn } from '@/lib/utils';

interface StoryViewModeControls {
	viewMode: StoryViewMode;
	onViewModeChange: (mode: StoryViewMode) => void;
	elementSelection?: CustomStoryElementSelection;
}

interface StoryHeaderBaseProps {
	title: string;
	chatId: string;
	storySlug: string;
	storyId?: string | null;
	shareSource?: ShareSource | null;
	allStories: StorySummary[];
	onSwitchStory: (id: string) => void;
	currentVersion: number;
	versions: StoryVersionEntry[];
	versionNumber?: number;
	versionDate?: string | Date | null;
	onSelectVersion: (version: number) => void;
	isViewingLatest: boolean;
	onRestore: () => void;
	onSave?: () => void;
	onCancel?: () => void;
	onShare: () => void;
	onOpenAnalytics: () => void;
	onEnlarge: () => void;
	isShared: boolean;
	isAgentRunning: boolean;
	isEditLocked?: boolean;
	isStoryUpdating: boolean;
	isSaving?: boolean;
	isReadonlyMode: boolean;
	isReplay?: boolean;
	isLive: boolean;
	isLiveUpdating: boolean;
	isRefreshing: boolean;
	onRefreshData: () => void;
	onOpenLiveSettings: () => void;
	onClose: () => void;
	isCodeDirty?: boolean;
	isCodeValid?: boolean;
	cachedAt?: string | Date | null;
	lastRefreshFailure?: StoryRefreshFailure | null;
	autoFix?: StoryAutoFix;
	onDownload?: StoryDownloadOptions['onDownload'];
}

export type StoryHeaderProps = StoryHeaderBaseProps & (StoryViewModeControls | CustomStoryViewModeControls);

function mergeStorySummaries(
	messageStories: StorySummary[],
	persistedStories: { storySlug: string; title: string }[],
): StorySummary[] {
	const storiesBySlug = new Map(messageStories.map((story) => [story.id, story]));

	for (const story of persistedStories) {
		storiesBySlug.set(story.storySlug, { id: story.storySlug, title: story.title });
	}

	return Array.from(storiesBySlug.values());
}

export const StoryHeader = memo(function StoryHeader({
	title,
	chatId,
	storySlug,
	storyId,
	shareSource,
	allStories,
	onSwitchStory,
	currentVersion,
	versions,
	versionNumber,
	versionDate,
	onSelectVersion,
	isViewingLatest,
	onRestore,
	onSave,
	onCancel,
	onShare,
	onOpenAnalytics,
	onEnlarge,
	isShared,
	isAgentRunning,
	isEditLocked = false,
	isStoryUpdating,
	isSaving = false,
	isReadonlyMode,
	isReplay = false,
	isLive,
	isLiveUpdating,
	isRefreshing,
	onRefreshData,
	onOpenLiveSettings,
	onClose,
	isCodeDirty = false,
	isCodeValid = true,
	cachedAt,
	lastRefreshFailure,
	autoFix,
	onDownload,
	...viewModeControls
}: StoryHeaderProps) {
	const { viewMode } = viewModeControls;
	const isMobile = useIsMobile();
	const [isFolderPickerOpen, setIsFolderPickerOpen] = useState(false);
	const movableStory = useMovableStory(storyId);
	const { customStoryCreationEnabled } = useEffectiveUserGroupFeatures();
	const { otherStories, switchToStory, mentionedStories, openMentionedStory } = useSwitchableStories({
		chatId,
		storySlug,
		allStories,
		onSwitchStory,
		isReadonlyMode,
	});
	const hasMultiple = otherStories.length > 0 || mentionedStories.length > 0;
	const isEditing = !isReadonlyMode && (viewMode === 'edit' || isCodeDirty);
	const customUnsaved = isCustomStoryViewModeControls(viewModeControls) ? viewModeControls.unsavedFiles : undefined;
	const showSubHeader = isEditing || Boolean(customUnsaved) || !isViewingLatest;

	const titleElement = hasMultiple ? (
		<div className='flex min-w-20 flex-1 items-center gap-1'>
			<EditableStoryTitle
				storyId={storyId}
				title={title}
				canEdit={!isReadonlyMode && !isEditLocked}
				heading='h3'
				className='min-w-0 truncate text-sm font-medium'
				inputClassName='text-sm font-medium'
			/>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						type='button'
						variant='ghost-muted'
						className='hover:rounded-full'
						size='icon-sm'
						aria-label='Switch story'
					>
						<ChevronDown className='size-3.5' strokeWidth={2.25} />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align='start'>
					{otherStories.map((story) => (
						<DropdownMenuItem key={story.id} onClick={() => switchToStory(story.id)}>
							<span className='truncate'>{story.title}</span>
						</DropdownMenuItem>
					))}
					{mentionedStories.length > 0 && (
						<>
							{otherStories.length > 0 && <DropdownMenuSeparator />}
							<DropdownMenuLabel className='text-xs text-muted-foreground'>Mention</DropdownMenuLabel>
							{mentionedStories.map((story) => (
								<DropdownMenuItem key={story.storyId} onClick={() => openMentionedStory(story)}>
									<span className='truncate'>{story.title}</span>
								</DropdownMenuItem>
							))}
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	) : (
		<div className='min-w-20 flex-1'>
			<EditableStoryTitle
				storyId={storyId}
				title={title}
				canEdit={!isReadonlyMode && !isEditLocked}
				heading='h3'
				className='truncate text-sm font-medium'
				inputClassName='text-sm font-medium'
			/>
		</div>
	);

	const updatingIndicator = isStoryUpdating && (
		<div className='flex shrink-0 items-center gap-1 text-xs text-muted-foreground' role='status'>
			<Loader2 className='size-3 animate-spin' strokeWidth={2.25} />
			<span>Updating…</span>
		</div>
	);

	const versionNav = (
		<StoryVersionNav
			storyId={storyId}
			currentVersion={currentVersion}
			versions={versions}
			onSelectVersion={onSelectVersion}
		/>
	);

	const viewModeToggle = (
		<ViewModeToggle
			controls={viewModeControls}
			isReadonlyMode={isReadonlyMode}
			isAgentRunning={isAgentRunning}
			isEditLocked={isEditLocked}
			isSaving={isSaving}
		/>
	);

	const shareButton = !isReadonlyMode && (
		<ShareButton isShared={isShared} onShare={onShare} disabled={isAgentRunning} />
	);

	const liveControls = (!isReadonlyMode || isReplay) && (
		<>
			<LiveStoryHint
				storyId={storyId}
				isEligible={!isLive && !isReadonlyMode && !isAgentRunning && !isLiveUpdating}
				onSetUp={onOpenLiveSettings}
			>
				<Tooltip>
					<TooltipTrigger asChild>
						<span className='inline-flex' tabIndex={isLiveUpdating ? 0 : undefined}>
							<button
								type='button'
								onClick={onOpenLiveSettings}
								disabled={isReadonlyMode || isAgentRunning || isLiveUpdating}
								className={cn(
									'flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 border hover:bg-secondary rounded-full px-2 py-0.75',
									isLiveUpdating && 'pointer-events-none',
								)}
							>
								<Activity className='size-3.5 text-foreground' strokeWidth={2.25} />
								<span className='text-xs font-medium whitespace-nowrap'>Live story</span>
								{isLiveUpdating ? (
									<Loader2 className='size-3.5 animate-spin' strokeWidth={2.25} />
								) : (
									<SwitchIndicator checked={isLive} />
								)}
							</button>
						</span>
					</TooltipTrigger>
					<TooltipContent>
						{isLiveUpdating
							? 'Updating...'
							: isReadonlyMode
								? isLive
									? 'Live mode on'
									: 'Live mode off'
								: isLive
									? 'Live story settings'
									: 'Enable live mode'}
					</TooltipContent>
				</Tooltip>
			</LiveStoryHint>
			{isLive && (
				<>
					{cachedAt && <LiveStoryTimestamp cachedAt={cachedAt} />}
					{!isReadonlyMode && <StoryRefreshButton isRefreshing={isRefreshing} onRefresh={onRefreshData} />}
				</>
			)}
		</>
	);

	const replayAnalyticsButton = isReplay && isReadonlyMode && (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					variant='ghost'
					size='icon-sm'
					className='hover:rounded-full'
					onClick={onOpenAnalytics}
					aria-label='Analytics'
				>
					<Info className='size-3' />
				</Button>
			</TooltipTrigger>
			<TooltipContent>Analytics</TooltipContent>
		</Tooltip>
	);

	const downloadOptions = {
		chatId,
		storySlug,
		shareSource: shareSource ?? undefined,
		isOwner: !isReadonlyMode,
		versionNumber,
		onDownload,
	};
	const showActionsMenu = !isReadonlyMode || canDownloadStory(downloadOptions) || !!movableStory;
	const canFavorite = !isReadonlyMode && !!storyId;
	const canDuplicate =
		!isReadonlyMode && (customStoryCreationEnabled || !isCustomStoryViewModeControls(viewModeControls));

	const feedbackButtons = storyId ? <StoryFeedbackButtons storyId={storyId} /> : null;
	const favoritedButton = canFavorite && <StoryFavoritedButton storyId={storyId} />;

	const elementSelectionToggle = isCustomStoryViewModeControls(viewModeControls) ? (
		<CustomStoryElementSelectionToggle {...viewModeControls} />
	) : (
		viewModeControls.elementSelection && <ElementSelectionToggle {...viewModeControls.elementSelection} />
	);

	const actionButtons = showActionsMenu && (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant='ghost' size='icon-sm' className='hover:rounded-full' aria-label='More actions'>
					<Ellipsis className='size-3.5' strokeWidth={2.25} />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align='end' className='w-auto min-w-20'>
				<StoryDownloadMenu {...downloadOptions} isAgentRunning={isAgentRunning} isSaving={isSaving} />
				{canFavorite && <StoryFavoriteMenuItem storyId={storyId} />}
				{movableStory && <StoryMoveToFolderMenuItem onSelect={() => setIsFolderPickerOpen(true)} />}
				{!isReadonlyMode && (
					<>
						<StoryMonitoringMenuItem storyId={storyId} onSelect={onOpenAnalytics} />
						<DropdownMenuItem onSelect={onEnlarge} disabled={!storyId}>
							<Maximize2 strokeWidth={2.25} />
							<span>Expand</span>
						</DropdownMenuItem>
					</>
				)}
				{canDuplicate && storyId && <StoryDuplicateMenuItem storyId={storyId} versionNumber={versionNumber} />}
				{!isReadonlyMode && storyId && <StoryArchiveMenuItem storyId={storyId} />}
			</DropdownMenuContent>
		</DropdownMenu>
	);

	return (
		<div className='shrink-0' data-selection-ignore>
			{isMobile ? (
				<>
					<div className='flex items-center gap-2 border-b px-3 py-2'>
						<Button
							variant='ghost'
							size='icon-md'
							className='hover:rounded-full'
							onClick={onClose}
							aria-label='Close'
						>
							<X className='size-4' strokeWidth={2.25} />
						</Button>
						<div className='flex-1' />
						{viewModeToggle}
						{liveControls}
						{feedbackButtons}
						{favoritedButton}
						{shareButton}
						{replayAnalyticsButton}
						{elementSelectionToggle}
						{actionButtons}
					</div>
					<div className='flex items-center gap-2 border-b px-4 py-2'>
						{titleElement}
						{updatingIndicator}
						{versionNav}
					</div>
				</>
			) : (
				<div className='flex items-center gap-2 border-b px-4 py-2'>
					<Button
						variant='ghost'
						size='icon-sm'
						className='mr-2 hover:rounded-full'
						onClick={onClose}
						aria-label='Close'
					>
						<X className='size-3.5' strokeWidth={2.25} />
					</Button>
					{titleElement}
					{updatingIndicator}
					{versionNav}
					{viewModeToggle}
					{liveControls}
					{feedbackButtons}
					{favoritedButton}
					{shareButton}
					{replayAnalyticsButton}
					{elementSelectionToggle}
					{actionButtons}
				</div>
			)}

			<StoryRefreshStatusBanner
				failure={lastRefreshFailure}
				autoFix={autoFix}
				isRetrying={isRefreshing}
				hasUnsavedEdits={isCodeDirty || (customUnsaved?.count ?? 0) > 0}
			/>
			{customUnsaved ? (
				<CustomStoryUnsavedFilesBar unsavedFiles={customUnsaved} />
			) : (
				showSubHeader && (
					<div className='flex items-center justify-between border-b bg-muted/40 px-4 py-2'>
						{isEditing ? (
							<>
								<span className='text-xs text-muted-foreground'>
									{unsavedStoryBannerLabel(viewMode, isCodeValid)}
								</span>
								<div className='flex items-center gap-2'>
									<Button variant='outline' size='sm' onClick={onCancel} disabled={isSaving}>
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
							</>
						) : (
							<>
								<span className='text-xs text-muted-foreground'>
									{describeViewedVersion(versionDate, currentVersion)}
								</span>
								<Button
									variant='outline'
									size='sm'
									onClick={onRestore}
									disabled={isSaving || isEditLocked}
									className='gap-1.5 rounded-full'
								>
									<RotateCcw className='size-3' strokeWidth={2.25} />
									<span>Restore</span>
								</Button>
							</>
						)}
					</div>
				)
			)}
			{movableStory && isFolderPickerOpen && (
				<StoryFolderPickerDialog story={movableStory} onClose={() => setIsFolderPickerOpen(false)} />
			)}
		</div>
	);
});

interface SwitchableStoriesParams {
	chatId: string;
	storySlug: string;
	allStories: StorySummary[];
	onSwitchStory: (id: string) => void;
	isReadonlyMode: boolean;
}

/** The stories of the conversation and the ones it mentions, even when the viewed story comes from another chat. */
function useSwitchableStories({
	chatId,
	storySlug,
	allStories,
	onSwitchStory,
	isReadonlyMode,
}: SwitchableStoriesParams) {
	const mentioned = useMentionedStoriesContext();
	const conversationChatId = mentioned.conversationChatId ?? chatId;
	const isConversationStory = conversationChatId === chatId;
	const { data: persistedStories = [] } = useQuery({
		...trpc.story.listStories.queryOptions({ chatId: conversationChatId }),
		enabled: !isReadonlyMode,
	});
	const messageStories = isConversationStory ? allStories : mentioned.conversationStories;
	const otherStories = useMemo(() => {
		const stories = mergeStorySummaries(messageStories, persistedStories);
		return isConversationStory ? stories.filter((story) => story.id !== storySlug) : stories;
	}, [messageStories, persistedStories, isConversationStory, storySlug]);
	const mentionedStories = useMemo(
		() => mentioned.stories.filter((story) => story.chatId !== chatId || story.slug !== storySlug),
		[mentioned.stories, chatId, storySlug],
	);

	return {
		otherStories,
		switchToStory: isConversationStory ? onSwitchStory : mentioned.openConversationStory,
		mentionedStories,
		openMentionedStory: mentioned.open,
	};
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

interface ViewModeToggleProps {
	controls: StoryViewModeControls | CustomStoryViewModeControls;
	isReadonlyMode: boolean;
	isAgentRunning: boolean;
	isEditLocked: boolean;
	isSaving: boolean;
}

function ViewModeToggle({ controls, isReadonlyMode, isAgentRunning, isEditLocked, isSaving }: ViewModeToggleProps) {
	if (isCustomStoryViewModeControls(controls)) {
		return <CustomStoryViewModeToggle {...controls} />;
	}

	const { viewMode, onViewModeChange } = controls;

	return (
		<div className='flex items-center rounded-full border p-0.5 gap-1.5'>
			<Button
				variant='ghost'
				className={cn(
					'size-5.5 px-2',
					viewMode === 'preview' && 'bg-accent rounded-full',
					'hover:rounded-full',
				)}
				onClick={() => onViewModeChange('preview')}
				disabled={isSaving}
			>
				<Eye className='size-3' strokeWidth={2.25} />
			</Button>
			{!isReadonlyMode && (
				<Button
					variant='ghost'
					className={cn(
						'size-5.5 px-2',
						viewMode === 'edit' && 'bg-accent rounded-full',
						'hover:rounded-full',
					)}
					onClick={() => onViewModeChange('edit')}
					disabled={isAgentRunning || isSaving || isEditLocked}
				>
					<Pencil className='size-3' strokeWidth={2.25} />
				</Button>
			)}
			<Button
				variant='ghost'
				className={cn('size-5.5 px-2', viewMode === 'code' && 'bg-accent rounded-full', 'hover:rounded-full')}
				onClick={() => onViewModeChange('code')}
				disabled={isSaving}
			>
				<Code className='size-3' strokeWidth={2.25} />
			</Button>
		</div>
	);
}

function isCustomStoryViewModeControls(
	controls: StoryViewModeControls | CustomStoryViewModeControls,
): controls is CustomStoryViewModeControls {
	return isCustomStoryViewMode(controls.viewMode);
}

/** Points first-time users to the live toggle of a story they just got, a few times before the story card takes over. */
function LiveStoryHint({
	storyId,
	isEligible,
	onSetUp,
	children,
}: {
	storyId?: string | null;
	isEligible: boolean;
	onSetUp: () => void;
	children: React.ReactNode;
}) {
	const hint = useLiveStoryHint(storyId, isEligible);
	const isOpen = hint.isOpen;

	const handleSetUp = () => {
		hint.dismiss();
		onSetUp();
	};

	const handleOpenChange = (open: boolean) => {
		if (!open) {
			hint.dismiss();
		}
	};

	return (
		<Popover open={isOpen} onOpenChange={handleOpenChange}>
			<PopoverAnchor asChild>
				<span className={cn('inline-flex rounded-full', isOpen && 'ring-2 ring-primary')}>{children}</span>
			</PopoverAnchor>
			<PopoverContent
				className='flex w-72 flex-col gap-2 rounded-xl p-3'
				sideOffset={10}
				collisionPadding={12}
				onOpenAutoFocus={(event) => event.preventDefault()}
			>
				<PopoverArrow asChild width={16} height={8}>
					<svg viewBox='0 0 16 8' className='overflow-visible' aria-hidden>
						<polygon points='0,-1 16,-1 16,-0.5 8,7.5 0,-0.5' className='fill-popover' />
						<polyline points='0,-0.5 8,7.5 16,-0.5' className='fill-none stroke-border' />
					</svg>
				</PopoverArrow>
				<p className='text-sm font-medium'>Keep this story up to date</p>
				<p className='text-xs text-muted-foreground'>Turn on live mode to re-run its queries on a schedule.</p>
				<div className='flex justify-end gap-1'>
					<Button
						variant='ghost'
						size='sm'
						className='rounded-full text-muted-foreground'
						onClick={hint.dismiss}
					>
						Got it
					</Button>
					<Button variant='primary-gradient' size='sm' className='rounded-full' onClick={handleSetUp}>
						Set up
					</Button>
				</div>
			</PopoverContent>
		</Popover>
	);
}
