import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { parseStoryTabs, parseStreamingStoryTabs, stripStoryTabsMarkup } from '@nao/shared/story-tabs';
import { ShareDialog } from '../share-dialog';
import { StoryUnsavedChangesDialog } from '../story-unsaved-changes-dialog';
import { StoryEditor } from './story-editor';
import { LiveStorySettingsDialog } from './live-story-settings-dialog';
import { ArchivedBanner } from './story-archived-banner';
import { StoryContentLoading } from './story-content-loading';
import { StoryHeader } from './story-header';
import { StoryPreview } from './story-preview';
import { StoryCodeView } from './story-code-view';
import { StoryTabsBar } from './story-tabs-bar';
import { StoryTabbedEditor } from './story-tabbed-editor';
import { useStoryViewerAgentState } from './hooks/use-story-viewer-agent-state';
import { useStoryViewerContent } from './hooks/use-story-viewer-content';
import { useStoryViewerEnlarge } from './hooks/use-story-viewer-enlarge';
import { useStoryViewerLiveSettings } from './hooks/use-story-viewer-live-settings';
import { useStoryViewerSharing } from './hooks/use-story-viewer-sharing';
import { useStoryViewerStreamScroll } from './hooks/use-story-viewer-stream-scroll';
import { useStoryViewerSwitchStory } from './hooks/use-story-viewer-switch-story';
import { useStoryViewerVersionActions } from './hooks/use-story-viewer-version-actions';
import { useStoryViewerVersions } from './hooks/use-story-viewer-versions';
import { useStoryViewerViewMode } from './hooks/use-story-viewer-view-mode';
import type { ShareSource, StoryFormat } from '@nao/shared/types';
import type { CustomStoryViewerAccess, StoryElementAsk } from '@nao/shared/story-app';
import type { Editor as TiptapEditor } from '@tiptap/react';
import type { StoryCodeViewHandle } from './story-code-view';
import type { CodeSelection } from '@/stores/ask-bar';
import { StoryMonitoringDialog } from '@/components/story-monitoring-dialog';
import { StoryAccessError, StoryMovedNotice } from '@/components/story-access-error';
import { ActionErrorBanner } from '@/components/custom-story/custom-story-body';
import { CustomStoryViewer } from '@/components/custom-story/custom-story-viewer';
import { ReadonlyCustomStoryViewer } from '@/components/custom-story/readonly-custom-story-viewer';
import { MentionedStoriesProvider } from '@/contexts/mentioned-stories';
import { useSidePanel, useSidePanelActions } from '@/contexts/side-panel';
import { useChatActivity } from '@/hooks/use-chat-activity';
import { useActiveStoryTab } from '@/hooks/use-active-story-tab';
import { useCitedElementFollower } from '@/hooks/use-cited-element-follower';
import { useCodeRevealFollower } from '@/hooks/use-code-reveal';
import { useDragAutoScroll } from '@/hooks/use-drag-auto-scroll';
import { useRetryStaleStoryRefresh } from '@/hooks/use-retry-stale-story-refresh';
import { useStoryVersionQueryData } from '@/hooks/use-story-version-query-data';
import { useTrackViewDuration } from '@/hooks/use-track-view-duration';
import { selectStoryEditorCode, useStoryEditBuffer } from '@/hooks/use-story-edit-buffer';
import { useStoryEditTransitions } from '@/hooks/use-story-edit-transitions';
import { useStoryExitGuard } from '@/hooks/use-story-exit-guard';
import { useCloseViewsWhenUneditable, useStoryEditSession } from '@/hooks/use-story-edit-session';
import { StoryEditPresenceBanner } from '@/components/story-edit-presence-banner';
import { StoryElementPicker } from '@/components/story-element-picker';
import { useElementSelectionMode } from '@/hooks/use-element-selection-mode';
import { ReadonlyAgentMessagesProvider, useOptionalAgentContext } from '@/contexts/agent.provider';
import { StoryChartEditProvider } from '@/contexts/story-chart-edit';
import { StoryMapEditProvider } from '@/contexts/story-map-edit';
import { StoryTableEditProvider } from '@/contexts/story-table-edit';
import { StoryEmbedDataProvider } from '@/contexts/story-embed-data';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useRegisterStoryBeforeAgentSend } from '@/contexts/story-before-agent-send';
import { StoryThemeProvider, useStoryThemeForCurrentMode } from '@/components/story-theme-provider';
import { chatPendingCitationStore } from '@/stores/chat-pending-citation';
import { toAskCitation, toCodeAsk } from '@/stores/ask-bar';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

interface StoryViewerProps {
	chatId: string;
	storySlug: string;
	isReadonlyMode?: boolean;
	initialTabIndex?: number;
}

export function StoryViewer(props: StoryViewerProps) {
	const {
		isReadonlyMode: contextReadonlyMode,
		isReplay,
		shareSource,
		open,
		chatId: conversationChatId,
	} = useSidePanel();
	const isReadonlyMode = isReplay ? contextReadonlyMode : (props.isReadonlyMode ?? contextReadonlyMode);
	const viewerAccess = useMemo(
		() => (isReadonlyMode ? readonlyViewerAccess(props.chatId, shareSource, isReplay) : null),
		[isReadonlyMode, isReplay, props.chatId, shareSource],
	);
	const { format, movedStory, error, retry } = useStoryFormat(
		props.chatId,
		props.storySlug,
		isReadonlyMode,
		viewerAccess,
	);
	const openStoryInSidePanel = useCallback(
		(story: { chatId: string; slug: string }) => {
			open(<StoryViewer chatId={story.chatId} storySlug={story.slug} />, story);
		},
		[open],
	);

	if (error) {
		return (
			<ClosableSidePanelNotice>
				<StoryAccessError error={error} onRetry={retry} />
			</ClosableSidePanelNotice>
		);
	}
	if (movedStory) {
		return (
			<ClosableSidePanelNotice>
				<StoryMovedNotice ownerName={movedStory.ownerName} storyId={movedStory.storyId} />
			</ClosableSidePanelNotice>
		);
	}
	if (format === null) {
		return <StoryContentLoading />;
	}
	if (format === 'custom' && viewerAccess) {
		return <ReadonlyCustomStoryViewer chatId={props.chatId} storySlug={props.storySlug} access={viewerAccess} />;
	}
	if (isReadonlyMode) {
		return <ClassicStoryViewer {...props} />;
	}
	return (
		<MentionedStoriesProvider chatId={conversationChatId ?? props.chatId} openInSidePanel={openStoryInSidePanel}>
			{format === 'custom' ? (
				<CustomStoryViewer chatId={props.chatId} storySlug={props.storySlug} />
			) : (
				<ClassicStoryViewer {...props} />
			)}
		</MentionedStoriesProvider>
	);
}

function useStoryFormat(
	chatId: string,
	storySlug: string,
	isReadonlyMode: boolean,
	viewerAccess: CustomStoryViewerAccess | null,
): { format: StoryFormat | null; movedStory?: MovedStory | null; error: unknown; retry: () => void } {
	const ownerQuery = useQuery({
		...trpc.story.listVersions.queryOptions({ chatId, storySlug }),
		enabled: !isReadonlyMode,
	});
	const viewerQuery = useQuery({
		...trpc.customStoryViewer.getFormat.queryOptions({
			access: viewerAccess ?? { kind: 'replay', chatId },
			storySlug,
		}),
		enabled: viewerAccess !== null,
	});
	if (!isReadonlyMode) {
		return {
			format: ownerQuery.isPending ? null : (ownerQuery.data?.format ?? 'classic'),
			movedStory: ownerQuery.data?.movedStory,
			error: ownerQuery.data ? null : ownerQuery.error,
			retry: () => void ownerQuery.refetch(),
		};
	}
	if (viewerAccess) {
		return {
			format: viewerQuery.isPending ? null : (viewerQuery.data?.format ?? 'classic'),
			movedStory: viewerQuery.data?.movedStory,
			error: null,
			retry: () => void viewerQuery.refetch(),
		};
	}
	return { format: 'classic', error: null, retry: () => undefined };
}

type MovedStory = { ownerName: string; storyId: string | null };

function ClosableSidePanelNotice({ children, className }: { children: React.ReactNode; className?: string }) {
	const { close } = useSidePanelActions();
	return (
		<div className={cn('relative flex h-full', className)}>
			<Button
				variant='ghost'
				size='icon-sm'
				className='absolute top-2 left-4 z-10 hover:rounded-full'
				onClick={close}
				aria-label='Close'
			>
				<X className='size-3.5' strokeWidth={2.25} />
			</Button>
			{children}
		</div>
	);
}

function readonlyViewerAccess(
	chatId: string,
	shareSource: ShareSource | null,
	isReplay: boolean,
): CustomStoryViewerAccess | null {
	if (shareSource?.type === 'chat' && shareSource.shareId) {
		return { kind: 'sharedChat', shareId: shareSource.shareId };
	}
	return isReplay ? { kind: 'replay', chatId } : null;
}

function ClassicStoryViewer({ chatId, storySlug, isReadonlyMode: readonlyProp, initialTabIndex }: StoryViewerProps) {
	const tiptapEditorRef = useRef<TiptapEditor | null>(null);
	const codeViewRef = useRef<StoryCodeViewHandle | null>(null);
	const tabbedEditCodeRef = useRef<(() => string) | null>(null);
	const [isCodeValid, setIsCodeValid] = useState(true);
	const scrollContainerRef = useRef<HTMLDivElement | null>(null);
	const {
		close: closeSidePanel,
		isVisible: isSidePanelVisible,
		currentStorySlug,
		isReadonlyMode: contextReadonlyMode,
		isReplay,
		registerBeforeChange,
		shareSource,
		setCurrentStorySlug,
		setCurrentStoryTabIndex,
		chatId: conversationChatId,
	} = useSidePanel();
	const citingChatId = conversationChatId ?? chatId;
	const isReadonlyMode = isReplay ? contextReadonlyMode : (readonlyProp ?? contextReadonlyMode);
	const readonlyAccess = useMemo(
		() => (isReadonlyMode ? readonlyViewerAccess(chatId, shareSource, isReplay) : null),
		[isReadonlyMode, chatId, shareSource, isReplay],
	);
	const { viewMode, setViewMode } = useStoryViewerViewMode();

	const outerAgent = useOptionalAgentContext();
	const outerAgentHasCorrectChat = outerAgent?.chatId === chatId;
	const chatQuery = useQuery({
		...trpc.chat.get.queryOptions({ chatId }),
		staleTime: Infinity,
		enabled: !outerAgentHasCorrectChat,
	});
	const chatMessages = outerAgentHasCorrectChat ? undefined : (chatQuery.data?.messages ?? null);

	const isChatAgentRunning = useChatActivity(chatId).running;

	const { data: viewedStory } = useQuery({
		...trpc.story.listVersions.queryOptions({ chatId, storySlug }),
		enabled: !isReadonlyMode,
	});
	const { allStories, draftStory, latestStoryOutputVersion, isAgentRunning, isStoryUpdating, isStoryInterrupted } =
		useStoryViewerAgentState(storySlug, chatMessages, isChatAgentRunning, viewedStory?.id ?? null);
	const resolvedStorySlug = draftStory?.id ?? storySlug;
	const prevSlugRef = useRef(resolvedStorySlug);
	const {
		versions,
		storyId,
		storyTitle: storedTitle,
		archivedAt,
		currentVersion,
		currentVersionNumber,
		storedVersionNumber,
		latestVersionNumber,
		isViewingLatest,
		goToVersion,
		goToLatestVersion,
	} = useStoryViewerVersions({
		chatId,
		storySlug: resolvedStorySlug,
		isAgentRunning,
		latestStoryOutputVersion,
		isReadonlyMode,
	});
	const {
		storyTitle,
		storyCode,
		isStreaming: isStoryStreaming,
		queryData,
		cachedAt,
		lastRefreshFailure,
		needsRefresh,
		theme,
		isLoading: isContentLoading,
		isSaved: isStorySaved,
	} = useStoryViewerContent({
		storySlug,
		resolvedStorySlug,
		chatId,
		draftStory,
		currentVersion,
		storedTitle,
		isViewingLatest,
		isStoryInterrupted,
		isReadonlyMode,
		readonlyAccess,
	});
	const storyTheme = useStoryThemeForCurrentMode(theme);
	const { queryData: versionQueryData, isPending: isVersionQueryDataPending } = useStoryVersionQueryData({
		chatId,
		storySlug: resolvedStorySlug,
		versionNumber: storedVersionNumber,
		isViewingLatest,
		latestQueryData: queryData ?? null,
	});
	const storyBuffer = useStoryEditBuffer(storyCode ?? '');
	const isCodeDirty = storyBuffer.isDirty;
	const previewSourceCode = isCodeDirty ? storyBuffer.getCode() : (storyCode ?? '');
	const tabs = isStoryStreaming ? parseStreamingStoryTabs(previewSourceCode) : parseStoryTabs(previewSourceCode);
	const isTabbedStory = Boolean(tabs?.length);
	const [activeTab, setActiveTabIndex] = useActiveStoryTab({
		tabs,
		storySlug: resolvedStorySlug,
		initialIndex: initialTabIndex,
		followNewTabs: isStoryStreaming,
	});
	useTrackViewDuration({
		assetType: 'story',
		chatId,
		storySlug: resolvedStorySlug,
		storyId,
		versionNumber: storedVersionNumber > 0 ? storedVersionNumber : undefined,
	});

	const { handleSave, saveCurrentVersion, handleRestore, isSaving, saveError } = useStoryViewerVersionActions({
		chatId,
		storySlug: resolvedStorySlug,
		storyTitle,
		currentVersionCode: currentVersion?.code ?? storyCode,
		currentVersionNumber: storedVersionNumber > 0 ? storedVersionNumber : undefined,
		latestVersionNumber,
		hasUnsavedChanges: storyBuffer.isDirty,
		isViewingLatest,
		goToLatestVersion,
		codeViewRef,
		getCurrentCode: storyBuffer.getCode,
		viewMode,
		setViewMode,
		onVersionSaved: storyBuffer.markSaved,
	});
	const isDirty = storyBuffer.isDirty;
	const presence = useStoryEditSession({
		target: !isReadonlyMode && storyId ? { storyId, chatId, storySlug: resolvedStorySlug } : null,
		isEditing: viewMode !== 'preview' || isCodeDirty,
		conversationChatId: citingChatId,
	});
	useCloseViewsWhenUneditable(presence.canEdit || isDirty, () => {
		if (viewMode !== 'preview') {
			setViewMode('preview');
		}
	});
	const exitGuard = useStoryExitGuard({
		isDirty,
		canSave: viewMode !== 'code' || isCodeValid,
		save: saveCurrentVersion,
		discard: storyBuffer.discard,
	});
	const transitions = useStoryEditTransitions({
		viewMode,
		setViewMode,
		isDirty,
		isCodeValid,
		isSaving,
		requestExit: exitGuard.requestExit,
	});
	useCodeRevealFollower(resolvedStorySlug, () => transitions.requestViewMode('code'));
	useCitedElementFollower(resolvedStorySlug, () => {
		if (viewMode === 'code') {
			void transitions.requestViewMode('preview');
		}
	});
	const handleAskAboutCode = useCallback(
		(selection: CodeSelection) => {
			chatPendingCitationStore.add(
				citingChatId,
				toAskCitation(toCodeAsk(selection, { storySlug: resolvedStorySlug, storyChatId: chatId })),
			);
		},
		[citingChatId, resolvedStorySlug, chatId],
	);
	const [isSelectingElements, setIsSelectingElements] = useElementSelectionMode();
	const canSelectElements = !isReadonlyMode && viewMode === 'preview';
	const handleAskAboutElement = useCallback(
		(ask: StoryElementAsk) => {
			chatPendingCitationStore.addStoryElement(
				citingChatId,
				{ chatId, slug: resolvedStorySlug },
				{ ...ask, intent: 'ask' },
			);
		},
		[citingChatId, chatId, resolvedStorySlug],
	);
	useEffect(() => registerBeforeChange(exitGuard.requestExit), [exitGuard.requestExit, registerBeforeChange]);
	const handleBeforeAgentSend = useCallback(async () => {
		if (!isDirty) {
			return { canSend: true };
		}
		if (viewMode === 'code' && !isCodeValid) {
			return { canSend: false };
		}
		const result = await saveCurrentVersion();
		if (result !== 'saved' && result !== 'unchanged') {
			return { canSend: false };
		}
		return {
			canSend: true,
			afterSend: () => setViewMode('preview'),
		};
	}, [isCodeValid, isDirty, saveCurrentVersion, setViewMode, viewMode]);
	useRegisterStoryBeforeAgentSend({
		chatId,
		enabled: !isReadonlyMode && isSidePanelVisible && currentStorySlug === resolvedStorySlug,
		guard: handleBeforeAgentSend,
	});
	const { isShareDialogOpen, setIsShareDialogOpen, isShared } = useStoryViewerSharing({
		chatId,
		storySlug: resolvedStorySlug,
	});
	const [isAnalyticsOpen, setIsAnalyticsOpen] = useState(false);
	const {
		isLive,
		isLiveTextDynamic,
		cacheSchedule,
		cacheScheduleDescription,
		isUpdating: isLiveUpdating,
		isRefreshing,
		handleSaveSettings,
		handleRefreshData,
	} = useStoryViewerLiveSettings({ chatId, storySlug: resolvedStorySlug });
	useRetryStaleStoryRefresh({
		storyKey: `${chatId}/${resolvedStorySlug}`,
		needsRefresh,
		isRefreshing,
		refresh: handleRefreshData,
	});
	const [isLiveSettingsOpen, setIsLiveSettingsOpen] = useState(false);
	const { handleEnlarge } = useStoryViewerEnlarge({ storyId });

	const handleOpenShare = useCallback(() => setIsShareDialogOpen(true), [setIsShareDialogOpen]);
	const handleOpenAnalytics = useCallback(() => setIsAnalyticsOpen(true), []);
	const handleOpenLiveSettings = useCallback(() => setIsLiveSettingsOpen(true), []);

	const renderStoryViewer = useCallback(
		(nextStorySlug: string) => (
			<StoryViewer chatId={chatId} storySlug={nextStorySlug} isReadonlyMode={readonlyProp} />
		),
		[chatId, readonlyProp],
	);
	const { switchStory } = useStoryViewerSwitchStory({ chatId, renderStoryViewer });
	const handleSelectVersion = useCallback(
		(versionNumber: number) => exitGuard.requestExit(() => goToVersion(versionNumber)),
		[exitGuard, goToVersion],
	);

	useEffect(() => {
		if (viewMode !== 'code') {
			setIsCodeValid(true);
		}
	}, [viewMode]);

	useEffect(() => {
		if (prevSlugRef.current !== resolvedStorySlug) {
			prevSlugRef.current = resolvedStorySlug;
			setActiveTabIndex(0);
		}
	}, [resolvedStorySlug, setActiveTabIndex]);

	useEffect(() => {
		setCurrentStorySlug(resolvedStorySlug);
	}, [resolvedStorySlug, setCurrentStorySlug]);

	useEffect(() => {
		setCurrentStoryTabIndex(activeTab);
	}, [activeTab, setCurrentStoryTabIndex]);

	useStoryViewerStreamScroll({
		scrollContainerRef,
		isAppendingContent: isStoryStreaming,
		code: storyCode,
		viewMode,
	});
	useDragAutoScroll(scrollContainerRef);

	if (!storyCode) {
		if (chatQuery.isLoading) {
			return (
				<div className='flex h-full items-center justify-center'>
					<Spinner />
				</div>
			);
		}
		return (
			<ClosableSidePanelNotice className='items-center justify-center text-muted-foreground text-sm'>
				{isAgentRunning ? 'Waiting for story stream...' : 'No Story content available.'}
			</ClosableSidePanelNotice>
		);
	}

	const editCode = selectStoryEditorCode({
		persistedCode: storyCode,
		bufferCode: storyBuffer.getCode(),
		isDirty: storyBuffer.isDirty,
		isSaving,
	});
	const editTabs = parseStoryTabs(editCode);
	const isEditTabbedStory = Boolean(editTabs?.length);
	const codeDraft = selectStoryEditorCode({
		persistedCode: storyCode,
		bufferCode: storyBuffer.getCode(),
		isDirty: storyBuffer.isDirty,
		isSaving,
	});
	const content = (
		<div className='flex h-full flex-col'>
			<StoryHeader
				title={storyTitle}
				chatId={chatId}
				storySlug={resolvedStorySlug}
				storyId={storyId}
				shareSource={shareSource}
				allStories={allStories}
				onSwitchStory={switchStory}
				viewMode={viewMode}
				onViewModeChange={transitions.requestViewMode}
				elementSelection={
					isReadonlyMode
						? undefined
						: {
								isSelecting: canSelectElements && isSelectingElements,
								onSelectingChange: setIsSelectingElements,
								disabled: !canSelectElements,
							}
				}
				currentVersion={currentVersionNumber}
				versions={versions}
				versionNumber={currentVersion?.version}
				versionDate={currentVersion?.createdAt}
				onSelectVersion={handleSelectVersion}
				isViewingLatest={isViewingLatest}
				onRestore={handleRestore}
				onSave={handleSave}
				onCancel={transitions.requestCancel}
				onShare={handleOpenShare}
				onOpenAnalytics={handleOpenAnalytics}
				onEnlarge={handleEnlarge}
				isShared={isShared}
				isAgentRunning={isAgentRunning}
				isEditLocked={!presence.canEdit}
				isStoryUpdating={isStoryUpdating}
				isSaving={isSaving}
				isReadonlyMode={isReadonlyMode}
				isReplay={isReplay}
				isLive={isLive}
				isLiveUpdating={isLiveUpdating}
				isRefreshing={isRefreshing}
				onRefreshData={handleRefreshData}
				onOpenLiveSettings={handleOpenLiveSettings}
				onClose={closeSidePanel}
				isCodeDirty={isCodeDirty}
				isCodeValid={isCodeValid}
				cachedAt={cachedAt}
				lastRefreshFailure={lastRefreshFailure}
			/>

			<StoryEditPresenceBanner presence={presence} />
			{saveError && <ActionErrorBanner message={saveError} />}
			{Boolean(archivedAt) && <ArchivedBanner chatId={chatId} storySlug={resolvedStorySlug} />}

			{viewMode === 'preview' && isTabbedStory && tabs && (
				<StoryThemeProvider theme={storyTheme} className='h-auto'>
					<StoryTabsBar
						tabs={tabs.map((tab) => ({ title: tab.title }))}
						activeIndex={activeTab}
						onSelect={setActiveTabIndex}
						contentClassName='px-6'
					/>
				</StoryThemeProvider>
			)}

			<div ref={scrollContainerRef} className='flex-1 min-h-0 overflow-auto'>
				{renderWithEditProvider(
					!isReadonlyMode &&
						isViewingLatest &&
						!archivedAt &&
						!isAgentRunning &&
						presence.canEdit &&
						viewMode !== 'edit' &&
						!isCodeDirty,
					{
						chatId,
						storySlug: resolvedStorySlug,
						storyTitle,
						storyCode,
						storyVersion: storedVersionNumber > 0 ? storedVersionNumber : undefined,
					},
					viewMode === 'preview' ? (
						isContentLoading ? (
							<StoryContentLoading />
						) : (
							<StoryElementPicker
								isPicking={canSelectElements && isSelectingElements}
								storySlug={resolvedStorySlug}
								onPick={handleAskAboutElement}
							>
								<StoryPreview
									code={
										isTabbedStory && tabs
											? tabs[activeTab].innerCode
											: stripStoryTabsMarkup(codeDraft)
									}
									fullCode={codeDraft}
									cacheSchedule={cacheSchedule}
									queryData={versionQueryData}
									chatId={chatId}
									storyId={storyId}
									storySlug={resolvedStorySlug}
									viewerAccess={readonlyAccess}
									versionKey={isViewingLatest ? undefined : currentVersionNumber}
									filtersEnabled={isViewingLatest && isStorySaved && !isStoryUpdating && !isCodeDirty}
									isStreaming={isStoryStreaming}
									isDataPending={isVersionQueryDataPending}
									isViewingLatest={isViewingLatest}
									theme={storyTheme}
								/>
							</StoryElementPicker>
						)
					) : viewMode === 'edit' ? (
						<StoryEmbedDataProvider value={versionQueryData}>
							<StoryThemeProvider
								theme={storyTheme}
								className='h-auto min-h-full bg-background text-foreground'
							>
								<div inert={!presence.canEdit} className={cn(!presence.canEdit && 'opacity-60')}>
									{isEditTabbedStory ? (
										<StoryTabbedEditor
											code={editCode}
											editorRef={tiptapEditorRef}
											onSave={handleSave}
											onChange={storyBuffer.handleCodeChange}
											getCodeRef={tabbedEditCodeRef}
											barContentClassName='px-6'
											contentClassName='p-6'
										/>
									) : (
										<StoryEditor
											code={editCode}
											editorRef={tiptapEditorRef}
											onSave={handleSave}
											onChange={storyBuffer.handleCodeChange}
										/>
									)}
								</div>
							</StoryThemeProvider>
						</StoryEmbedDataProvider>
					) : (
						<StoryCodeView
							code={codeDraft}
							storySlug={resolvedStorySlug}
							readOnly={isReadonlyMode || !presence.canEdit}
							codeRef={codeViewRef}
							onCodeChange={storyBuffer.handleCodeChange}
							onValidChange={setIsCodeValid}
							onSave={handleSave}
							onAskAboutCode={isReadonlyMode ? undefined : handleAskAboutCode}
						/>
					),
				)}
			</div>

			<ShareDialog
				open={isShareDialogOpen}
				onOpenChange={setIsShareDialogOpen}
				target={{ kind: 'story', chatId: chatId, storySlug: resolvedStorySlug }}
				onStoryTransferred={closeSidePanel}
			/>

			<StoryMonitoringDialog
				open={isAnalyticsOpen}
				onOpenChange={setIsAnalyticsOpen}
				storyId={storyId}
				layout='dialog'
			/>

			<LiveStorySettingsDialog
				open={isLiveSettingsOpen}
				onOpenChange={setIsLiveSettingsOpen}
				story={{ chatId, storySlug: resolvedStorySlug }}
				isLive={isLive}
				isLiveTextDynamic={isLiveTextDynamic}
				cacheSchedule={cacheSchedule}
				cacheScheduleDescription={cacheScheduleDescription}
				isUpdating={isLiveUpdating}
				onSaveSettings={handleSaveSettings}
			/>
			<StoryUnsavedChangesDialog {...exitGuard.dialogProps} />
		</div>
	);

	if (!chatMessages) {
		return content;
	}

	return <ReadonlyAgentMessagesProvider messages={chatMessages}>{content}</ReadonlyAgentMessagesProvider>;
}

function renderWithEditProvider(
	enabled: boolean,
	params: { chatId: string; storySlug: string; storyTitle: string; storyCode: string; storyVersion?: number },
	children: React.ReactNode,
) {
	return (
		<StoryChartEditProvider
			chatId={params.chatId}
			storySlug={params.storySlug}
			storyTitle={params.storyTitle}
			storyCode={params.storyCode}
			storyVersion={params.storyVersion}
			enabled={enabled}
		>
			<StoryTableEditProvider
				chatId={params.chatId}
				storySlug={params.storySlug}
				storyTitle={params.storyTitle}
				storyCode={params.storyCode}
				storyVersion={params.storyVersion}
				enabled={enabled}
			>
				<StoryMapEditProvider
					chatId={params.chatId}
					storySlug={params.storySlug}
					storyTitle={params.storyTitle}
					storyCode={params.storyCode}
					storyVersion={params.storyVersion}
					enabled={enabled}
				>
					{children}
				</StoryMapEditProvider>
			</StoryTableEditProvider>
		</StoryChartEditProvider>
	);
}
