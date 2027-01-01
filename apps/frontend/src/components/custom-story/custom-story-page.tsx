import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import type { StoryElementCitation } from '@nao/shared/story-app';
import type { DownloadFormat } from '@nao/shared/types';

import type { CustomStoryViewMode } from '@/components/custom-story/custom-story-view-mode';
import type { CustomStoryDataSource, CustomStoryFileSource } from '@/components/custom-story/story-data-options';
import type { StoryPageHeaderProps } from '@/components/story-page-header';
import type { CodeSelection } from '@/stores/ask-bar';
import {
	CustomStoryBlockEditDialogs,
	useCustomStoryBlockEdits,
	useSaveChartSettings,
} from '@/components/custom-story/custom-story-block-edit';
import { ActionErrorBanner } from '@/components/action-error-banner';
import { CustomStoryBody, useActiveStoryTheme } from '@/components/custom-story/custom-story-body';
import { buildFixMessage, CustomStoryFiles, StoryBuildErrors } from '@/components/custom-story/custom-story-files';
import { CustomStoryViewLayers } from '@/components/custom-story/custom-story-view-mode';
import { useCustomStory, useStandaloneCustomStoryVersions } from '@/components/custom-story/use-custom-story';
import { useCustomStoryDownload } from '@/components/custom-story/use-custom-story-download';
import {
	customStoryDraftPreviewKey,
	customStoryUnsavedFiles,
	useCustomStoryFileEdits,
} from '@/components/custom-story/use-custom-story-file-edits';
import { ShareDialog } from '@/components/share-dialog';
import { SharedStoryHeader } from '@/components/shared-story-header';
import { useStoryViewerLiveSettings } from '@/components/side-panel/hooks/use-story-viewer-live-settings';
import { useStoryViewerSharing } from '@/components/side-panel/hooks/use-story-viewer-sharing';
import { LiveStorySettingsDialog } from '@/components/side-panel/live-story-settings-dialog';
import { ArchivedBanner } from '@/components/side-panel/story-archived-banner';
import { STORY_ASK_BAR_INSET, StoryAskBar } from '@/components/story-ask-bar';
import { RowSecurityReviewBanner } from '@/components/row-security-review-banner';
import { StoryEditPresenceBanner } from '@/components/story-edit-presence-banner';
import { StoryMonitoringDialog } from '@/components/story-monitoring-dialog';
import { StoryPageHeader } from '@/components/story-page-header';
import { StoryUnsavedChangesDialog } from '@/components/story-unsaved-changes-dialog';
import { useCitedElementFollower } from '@/hooks/use-cited-element-follower';
import { useCodeRevealFollower } from '@/hooks/use-code-reveal';
import { useEffectiveUserGroupFeatures } from '@/hooks/use-effective-user-group-features';
import { useElementSelectionMode } from '@/hooks/use-element-selection-mode';
import { useResolvedStory } from '@/hooks/use-mentioned-stories';
import { useOnAskRequest } from '@/hooks/use-on-ask-request';
import { useRetryStaleStoryRefresh } from '@/hooks/use-retry-stale-story-refresh';
import { useCloseWhenUneditable, useStoryEditSession } from '@/hooks/use-story-edit-session';
import { useStoryExitGuard } from '@/hooks/use-story-exit-guard';
import { useTrackViewDuration } from '@/hooks/use-track-view-duration';
import { trpc, trpcClient } from '@/main';
import { requestAsk, requestAskAboutCode } from '@/stores/ask-bar';

interface CustomStoryPreviewPageProps {
	chatId: string;
	storySlug: string;
	authorName?: string;
	isOwner: boolean;
	isReadonly?: boolean;
}

/** Full-page editable view of a custom story for its owner and its editors, with the same header as a classic story's page. */
export function CustomStoryPreviewPage({
	chatId,
	storySlug,
	authorName,
	isOwner,
	isReadonly = false,
}: CustomStoryPreviewPageProps) {
	const story = useCustomStory(chatId, storySlug);
	const { customStoryCreationEnabled } = useEffectiveUserGroupFeatures();
	const { content } = story;
	const theme = useActiveStoryTheme(content?.theme);
	const storyId = story.versionsQuery.data?.id ?? content?.storyId ?? null;
	const sharing = useStoryViewerSharing({ chatId, storySlug });
	const live = useStoryViewerLiveSettings({ chatId, storySlug });
	useRetryStaleStoryRefresh({
		storyKey: `${chatId}/${storySlug}`,
		needsRefresh: isOwner && (content?.needsRefresh ?? false),
		isRefreshing: live.isRefreshing,
		refresh: live.handleRefreshData,
	});
	const [viewMode, setViewMode] = useState<CustomStoryViewMode>('app');
	useCodeRevealFollower(storySlug, () => setViewMode('files'));
	useCitedElementFollower(storySlug, () => setViewMode('app'));
	const [isSelectingElements, setIsSelectingElements] = useElementSelectionMode();
	const [isAnalyticsOpen, setIsAnalyticsOpen] = useState(false);
	const [isLiveSettingsOpen, setIsLiveSettingsOpen] = useState(false);
	const blockEdits = useCustomStoryBlockEdits({
		storyId,
		chatId,
		storySlug,
		versionNumber: content?.version.number,
	});
	const [questionChatId, setQuestionChatId] = useState<string | null>(null);
	const fileEdits = useCustomStoryFileEdits(story.dataSource, content?.version.number ?? 0);
	const presence = useStoryEditSession({
		target: isReadonly || !storyId ? null : { storyId, chatId, storySlug },
		isEditing: !isReadonly && (blockEdits.isEditing || fileEdits.hasChanges),
		conversationChatId: questionChatId,
	});
	const canChangeVersion = !isReadonly && story.isViewingLatest && !story.isAgentRunning && !story.isArchived;
	const canEditBlocks = canChangeVersion && presence.canEditBlocks;
	const canSaveFiles = canChangeVersion && presence.canEdit && customStoryCreationEnabled;
	const exitGuard = useStoryExitGuard({
		isDirty: fileEdits.hasChanges,
		canSave: canSaveFiles && fileEdits.isSavable,
		save: fileEdits.save,
		discard: fileEdits.discard,
	});
	useCloseWhenUneditable(canEditBlocks, blockEdits.closeAll);

	const versionNumber = content?.version.number;
	const chartSettingsTarget = useMemo(
		() => (versionNumber ? { chatId, storySlug, versionNumber } : null),
		[chatId, storySlug, versionNumber],
	);
	const handleSaveChartSettings = useSaveChartSettings(chartSettingsTarget);
	const handleAsk = useCallback(
		({ text, block, intent }: StoryElementCitation) => {
			requestAsk({ chatId: null, selection: { text, block, intent, storySlug } });
		},
		[storySlug],
	);
	const handleAskAboutCode = useCallback(
		(filePath: string, selection: CodeSelection) => requestAskAboutCode(selection, { storySlug, filePath }),
		[storySlug],
	);

	useTrackViewDuration({ assetType: 'story', chatId, storyId, versionNumber: story.viewedVersion ?? undefined });
	const showAskBar = !isReadonly && Boolean(storyId) && !story.isArchived;

	return (
		<div className='relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-background'>
			<StoryPageHeader
				title={content?.title ?? story.versionsQuery.data?.title ?? storySlug}
				authorName={authorName}
				storyChat={isReadonly ? undefined : { storyId, isOwner, canEdit: true, canChat: !story.isArchived }}
				canDuplicate={!isReadonly && !story.isArchived && customStoryCreationEnabled}
				viewedVersionNumber={story.viewedVersion ?? undefined}
				live={{
					isLive: live.isLive,
					cachedAt: content?.cachedAt,
					lastRefreshFailure: content?.lastRefreshFailure,
					isRefreshing: live.isRefreshing,
					isUpdating: live.isUpdating,
					onRefresh: !isReadonly && isOwner ? live.handleRefreshData : undefined,
					onOpenSettings: !isReadonly && isOwner ? () => setIsLiveSettingsOpen(true) : undefined,
				}}
				download={{ chatId, storySlug, isOwner: true, onDownload: story.download }}
				storyId={storyId}
				canRename={!isReadonly && isOwner && presence.canEditBlocks}
				isShared={sharing.isShared}
				onShare={!isReadonly && isOwner ? () => sharing.setIsShareDialogOpen(true) : undefined}
				onOpenAnalytics={!isReadonly && isOwner ? () => setIsAnalyticsOpen(true) : undefined}
				viewModeControls={{
					viewMode,
					onViewModeChange: setViewMode,
					unsavedFiles: customStoryUnsavedFiles(fileEdits, canSaveFiles),
				}}
				elementSelection={
					showAskBar && viewMode === 'app'
						? { isSelecting: isSelectingElements, onSelectingChange: setIsSelectingElements }
						: undefined
				}
				versionControls={{
					currentVersion: story.currentVersionIndex,
					versions: story.versions,
					versionDate: story.viewedVersionDate,
					isViewingLatest: story.isViewingLatest,
					onSelectVersion: (version) => exitGuard.requestExit(() => story.goToVersion(version)),
					onRestore: isReadonly ? undefined : story.restore,
					isRestoreDisabled: isReadonly || story.isRestoring || !presence.canEdit,
				}}
			/>

			{!isReadonly && <StoryEditPresenceBanner presence={presence} />}
			{!isReadonly && <RowSecurityReviewBanner target={{ kind: 'story', chatId, storySlug }} />}
			{story.isArchived && isOwner && !isReadonly && <ArchivedBanner chatId={chatId} storySlug={storySlug} />}
			{story.restoreError && <ActionErrorBanner message={story.restoreError.message} />}
			{fileEdits.buildErrors.length > 0 && (
				<div className='border-b px-4 py-2'>
					<StoryBuildErrors
						errors={fileEdits.buildErrors}
						fixMessage={buildFixMessage(storySlug, fileEdits.buildErrors, fileEdits.drafts)}
					/>
				</div>
			)}

			<div className='relative flex min-h-0 flex-1 flex-col'>
				<CustomStoryViewLayers
					viewMode={viewMode}
					app={
						<CustomStoryBody
							bottomInset={showAskBar ? STORY_ASK_BAR_INSET : undefined}
							dataSource={story.dataSource}
							content={content}
							isLoading={story.isLoading}
							error={story.error}
							hasPublishedVersion={story.hasPublishedVersion}
							editable={canEditBlocks && viewMode === 'app' && !fileEdits.hasChanges}
							onEditBlock={blockEdits.editBlock}
							onEditTableFormat={blockEdits.editTableFormat}
							onSaveChartSettings={handleSaveChartSettings}
							onAsk={showAskBar ? handleAsk : undefined}
							isSelectingElements={isSelectingElements && viewMode === 'app'}
							draftPreview={fileEdits.preview}
							isDraftPreviewPending={fileEdits.isPreviewPending}
							draftPreviewKey={fileEdits.preview ? customStoryDraftPreviewKey(fileEdits) : undefined}
						/>
					}
					files={
						content && (
							<div className='h-full pb-[var(--ask-bar-inset,0px)]'>
								<CustomStoryFiles
									key={content.version.id}
									source={story.dataSource}
									versionNumber={content.version.number}
									files={content.files}
									edits={fileEdits}
									editable={canSaveFiles}
									onAskAboutCode={showAskBar ? handleAskAboutCode : undefined}
								/>
							</div>
						)
					}
				/>
				{showAskBar && storyId && <StoryAskBar storyId={storyId} canEdit onChatChange={setQuestionChatId} />}
			</div>

			<CustomStoryBlockEditDialogs edits={blockEdits} canEditBlocks={canEditBlocks} theme={theme} />
			<StoryUnsavedChangesDialog {...exitGuard.dialogProps} />
			{isOwner && !isReadonly && (
				<>
					<ShareDialog
						open={sharing.isShareDialogOpen}
						onOpenChange={sharing.setIsShareDialogOpen}
						target={{ kind: 'story', chatId: chatId, storySlug: storySlug }}
					/>
					<StoryMonitoringDialog
						open={isAnalyticsOpen}
						onOpenChange={setIsAnalyticsOpen}
						storyId={storyId ?? undefined}
					/>
					<LiveStorySettingsDialog
						open={isLiveSettingsOpen}
						onOpenChange={setIsLiveSettingsOpen}
						story={{ chatId, storySlug }}
						isLive={live.isLive}
						isLiveTextDynamic={live.isLiveTextDynamic}
						cacheSchedule={live.cacheSchedule}
						cacheScheduleDescription={live.cacheScheduleDescription}
						isUpdating={live.isUpdating}
						onSaveSettings={live.handleSaveSettings}
					/>
				</>
			)}
		</div>
	);
}

/** A custom story of the user outside any chat: it renders from the rows saved with it, its blocks are edited in place and the rest in a new chat. */
export function StandaloneCustomStoryPage({ storyId, isReadonly = false }: { storyId: string; isReadonly?: boolean }) {
	const versionNav = useStandaloneCustomStoryVersions(storyId);
	const contentQuery = useQuery(
		trpc.standaloneCustomStory.getVersion.queryOptions({
			storyId,
			versionNumber: versionNav.selectedVersion ?? undefined,
		}),
	);
	const story = versionNav.storyQuery.data;
	const content = contentQuery.data;
	const versionNumber = content?.version.number;
	const storySlug = story?.slug ?? '';
	const dataSource = useMemo<CustomStoryFileSource>(
		() => ({ kind: 'standalone', storyId, storySlug, versionNumber }),
		[storyId, storySlug, versionNumber],
	);
	const sharing = useStoryViewerSharing({ storyId });
	const live = useStoryViewerLiveSettings({ storyId });
	useRetryStaleStoryRefresh({
		storyKey: storyId,
		needsRefresh: content?.needsRefresh ?? false,
		isRefreshing: live.isRefreshing,
		refresh: live.handleRefreshData,
	});
	const { customStoryCreationEnabled } = useEffectiveUserGroupFeatures();
	const [viewMode, setViewMode] = useState<CustomStoryViewMode>('app');
	const [isAnalyticsOpen, setIsAnalyticsOpen] = useState(false);
	const [isLiveSettingsOpen, setIsLiveSettingsOpen] = useState(false);
	const renderExport = useCallback(
		(format: DownloadFormat, html: string) =>
			trpcClient.standaloneCustomStory.download.mutate({ storyId, format, html, versionNumber }),
		[storyId, versionNumber],
	);
	const download = useCustomStoryDownload(content, dataSource, renderExport);
	const [isSelectingElements, setIsSelectingElements] = useElementSelectionMode();
	const handleAsk = useCallback(
		({ text, block, intent }: StoryElementCitation) => {
			requestAsk({ chatId: null, selection: { text, block, intent, storySlug } });
		},
		[storySlug],
	);

	useTrackViewDuration({ assetType: 'story', storyId, versionNumber });
	const isArchived = Boolean(story?.archivedAt);
	const theme = useActiveStoryTheme(content?.theme);
	const blockEdits = useCustomStoryBlockEdits({ storyId, chatId: null, storySlug, versionNumber });
	const [questionChatId, setQuestionChatId] = useState<string | null>(null);
	const presence = useStoryEditSession({
		target: isReadonly ? null : { storyId },
		isEditing: !isReadonly && blockEdits.isEditing,
		conversationChatId: questionChatId,
	});
	const canEditBlocks = !isReadonly && versionNav.isViewingLatest && !isArchived && presence.canEditBlocks;
	useCloseWhenUneditable(canEditBlocks, blockEdits.closeAll);
	const chartSettingsTarget = useMemo(
		() => (versionNumber ? { storyId, versionNumber } : null),
		[storyId, versionNumber],
	);
	const handleSaveChartSettings = useSaveChartSettings(chartSettingsTarget);
	const isAskInputHidden = viewMode !== 'app';
	const canAsk = !isReadonly && !isArchived && !isAskInputHidden;
	useOnAskRequest(() => {
		setViewMode('app');
	});

	return (
		<div className='relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-background'>
			<StoryPageHeader
				title={content?.title ?? story?.title ?? ''}
				storyChat={isReadonly ? undefined : { storyId, isOwner: true, canChat: !isArchived }}
				canDuplicate={!isReadonly && !isArchived && customStoryCreationEnabled}
				viewedVersionNumber={versionNumber}
				live={{
					isLive: live.isLive,
					cachedAt: content?.cachedAt,
					lastRefreshFailure: content?.lastRefreshFailure,
					isRefreshing: live.isRefreshing,
					isUpdating: live.isUpdating,
					onRefresh: isReadonly ? undefined : live.handleRefreshData,
					onOpenSettings: isReadonly ? undefined : () => setIsLiveSettingsOpen(true),
				}}
				download={{ storyId, isOwner: true, onDownload: download }}
				storyId={storyId}
				canRename={!isReadonly}
				isShared={sharing.isShared}
				onShare={isReadonly ? undefined : () => sharing.setIsShareDialogOpen(true)}
				onOpenAnalytics={isReadonly ? undefined : () => setIsAnalyticsOpen(true)}
				viewModeControls={{ viewMode, onViewModeChange: setViewMode }}
				elementSelection={
					canAsk ? { isSelecting: isSelectingElements, onSelectingChange: setIsSelectingElements } : undefined
				}
				versionControls={{
					currentVersion: versionNav.currentVersion,
					versions: versionNav.versions,
					versionDate: versionNav.versionDate,
					isViewingLatest: versionNav.isViewingLatest,
					onSelectVersion: versionNav.goToVersion,
				}}
			/>

			{!isReadonly && <StoryEditPresenceBanner presence={presence} />}

			<div className='relative flex min-h-0 flex-1 flex-col'>
				<CustomStoryViewLayers
					viewMode={viewMode}
					app={
						<CustomStoryBody
							bottomInset={canAsk ? STORY_ASK_BAR_INSET : undefined}
							dataSource={dataSource}
							content={content}
							isLoading={contentQuery.isLoading}
							error={contentQuery.error}
							hasPublishedVersion
							editable={canEditBlocks && viewMode === 'app'}
							onEditBlock={blockEdits.editBlock}
							onEditTableFormat={blockEdits.editTableFormat}
							onSaveChartSettings={handleSaveChartSettings}
							onAsk={canAsk ? handleAsk : undefined}
							isSelectingElements={canAsk && isSelectingElements}
						/>
					}
					files={
						content && (
							<CustomStoryFiles
								key={content.version.id}
								source={dataSource}
								versionNumber={content.version.number}
								files={content.files}
							/>
						)
					}
				/>
				{!isReadonly && !isArchived && (
					<StoryAskBar
						storyId={storyId}
						canEdit
						isInputHidden={isAskInputHidden}
						onChatChange={setQuestionChatId}
					/>
				)}
			</div>

			<CustomStoryBlockEditDialogs edits={blockEdits} canEditBlocks={canEditBlocks} theme={theme} />
			{!isReadonly && (
				<ShareDialog
					open={sharing.isShareDialogOpen}
					onOpenChange={sharing.setIsShareDialogOpen}
					target={{ kind: 'standalone-story', storyId }}
				/>
			)}
			<StoryMonitoringDialog open={isAnalyticsOpen} onOpenChange={setIsAnalyticsOpen} storyId={storyId} />
			<LiveStorySettingsDialog
				open={isLiveSettingsOpen}
				onOpenChange={setIsLiveSettingsOpen}
				story={{ storyId }}
				isLive={live.isLive}
				isLiveTextDynamic={live.isLiveTextDynamic}
				cacheSchedule={live.cacheSchedule}
				cacheScheduleDescription={live.cacheScheduleDescription}
				isUpdating={live.isUpdating}
				onSaveSettings={live.handleSaveSettings}
			/>
		</div>
	);
}

interface SharedCustomStoryPageProps {
	storyId: string;
	title: string;
	authorName: string;
	isSignedIn: boolean;
	isLive: boolean;
	canRefresh: boolean;
	storyChatHeader?: Pick<StoryPageHeaderProps, 'storyChat' | 'canDuplicate'>;
	isReadonly?: boolean;
}

/** A custom story opened from a share link: data comes through the share, limited to the queries the story uses. */
export function SharedCustomStoryPage({
	storyId,
	title,
	authorName,
	isSignedIn,
	isLive,
	canRefresh,
	storyChatHeader,
	isReadonly = false,
}: SharedCustomStoryPageProps) {
	const queryClient = useQueryClient();
	const canEdit = useResolvedStory(storyId).data?.canEdit === true;
	const contentQuery = useQuery(trpc.storyShare.getCustomVersion.queryOptions({ storyId }));
	const content = contentQuery.data;
	const versionNumber = content?.version.number;
	const dataSource = useMemo<CustomStoryDataSource>(
		() => ({ kind: 'share', storyId, versionNumber }),
		[storyId, versionNumber],
	);

	const refreshMutation = useMutation(
		trpc.storyShare.refreshData.mutationOptions({
			onSettled: () =>
				Promise.all([
					queryClient.invalidateQueries({ queryKey: trpc.storyShare.get.queryKey({ storyId }) }),
					queryClient.invalidateQueries({ queryKey: trpc.storyShare.getCustomVersion.queryKey({ storyId }) }),
					queryClient.invalidateQueries({
						queryKey: trpc.storyShare.getCustomStoryQueryData.queryKey({ storyId }),
					}),
					queryClient.invalidateQueries({
						queryKey: trpc.storyShare.getCustomStoryNarratives.queryKey({ storyId }),
					}),
				]),
		}),
	);
	const renderExport = useCallback(
		(format: DownloadFormat, html: string) =>
			trpcClient.storyShare.downloadCustom.mutate({ storyId, format, html }),
		[storyId],
	);
	const download = useCustomStoryDownload(content, dataSource, renderExport);
	const canAsk = !isReadonly && Boolean(storyChatHeader?.storyChat?.canChat);
	const [isSelectingElements, setIsSelectingElements] = useElementSelectionMode();
	const [questionChatId, setQuestionChatId] = useState<string | null>(null);
	const presence = useStoryEditSession({
		target: isReadonly || !isSignedIn ? null : { storyId },
		isEditing: false,
		conversationChatId: questionChatId,
	});

	return (
		<div className='relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-background'>
			<SharedStoryHeader
				title={content?.title ?? title}
				authorName={authorName}
				storyChatHeader={storyChatHeader}
				isLive={isLive}
				cachedAt={content?.cachedAt}
				lastRefreshFailure={content?.lastRefreshFailure}
				isRefreshing={refreshMutation.isPending}
				canRefresh={!isReadonly && canRefresh}
				onRefresh={() => refreshMutation.mutate({ storyId })}
				storyId={isSignedIn ? storyId : null}
				download={{ shareSource: { type: 'story', storyId }, isOwner: false, onDownload: download }}
				elementSelection={
					canAsk ? { isSelecting: isSelectingElements, onSelectingChange: setIsSelectingElements } : undefined
				}
			/>
			{!isReadonly && <StoryEditPresenceBanner presence={presence} />}
			{!isReadonly && <RowSecurityReviewBanner target={{ kind: 'standalone-story', storyId }} />}
			<div className='relative flex min-h-0 flex-1 flex-col'>
				<CustomStoryBody
					bottomInset={canAsk ? STORY_ASK_BAR_INSET : undefined}
					dataSource={dataSource}
					content={content}
					isLoading={contentQuery.isLoading}
					error={contentQuery.error}
					hasPublishedVersion
					onAsk={canAsk ? askAboutSharedStoryElement : undefined}
					isSelectingElements={canAsk && isSelectingElements}
				/>
				{storyChatHeader?.storyChat?.canChat && (
					<StoryAskBar storyId={storyId} canEdit={canEdit} onChatChange={setQuestionChatId} />
				)}
			</div>
		</div>
	);
}

/** A reader of a shared story asks about it in a quick question: the story has no chat of theirs to quote it in. */
function askAboutSharedStoryElement({ text, block, intent }: StoryElementCitation) {
	requestAsk({ chatId: null, selection: { text, block, intent } });
}
