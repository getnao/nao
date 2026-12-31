import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { formatDate } from 'date-fns';
import type { ReactNode } from 'react';
import type { StickToBottomContext } from 'use-stick-to-bottom';
import type { UIMessage } from '@nao/backend/chat';

import type { ReplayCrumb } from '@/components/settings/replay-breadcrumb';
import type { ReplayHighlight } from '@/components/settings/usage-route-search';
import type { OpenedStory } from '@/contexts/side-panel';
import { ChatMonitoringDialog } from '@/components/chat-monitoring-dialog';
import { SidePanelProvider } from '@/contexts/side-panel';
import { SidePanel } from '@/components/side-panel/side-panel';
import { Avatar } from '@/components/ui/avatar';
import { Spinner } from '@/components/ui/spinner';
import { ChatMessagesReadonly } from '@/components/chat-messages/chat-messages-readonly';
import { ChatReviewThread } from '@/components/chat-messages/chat-review';
import { ChatStoryShortcut } from '@/components/chat-story-shortcut';
import { StoryOpenButton } from '@/components/story-open-button';
import { LazyStoryViewer } from '@/components/side-panel/lazy-story-viewer';
import { InlineStatusBar } from '@/components/settings/chats-replay-inline-status-bar';
import { ReplayConversationModels } from '@/components/settings/replay-conversation-models';
import { CopyReplayLinkButton, ReplayHeader, ReplayIconButton } from '@/components/settings/replay-header';
import { ReplayContextWindowRing } from '@/components/ui/chat-input-context-window-ring';
import { ReadonlyAgentMessagesProvider } from '@/contexts/agent.provider';
import { ChatViewProvider } from '@/contexts/chat-view';
import { ChatIdContext } from '@/hooks/use-chat-id';
import { useReplayNav } from '@/hooks/use-replay-nav';
import { useSidePanel } from '@/hooks/use-side-panel';
import { trpc } from '@/main';
import { useSession } from '@/lib/auth-client';
import { findStories } from '@/lib/story.utils';
import { revealToolCall } from '@/lib/tool-call-reveal';

type ChatsReplayPanelProps = {
	chatId: string;
	originCrumbs: ReplayCrumb[];
	highlightOnLoad?: ReplayHighlight;
	targetId?: string;
	/** Opened in the side panel once the chat loads. */
	storySlug?: string;
};

export function ChatsReplayPanel({
	chatId,
	originCrumbs,
	highlightOnLoad,
	targetId,
	storySlug,
}: ChatsReplayPanelProps) {
	const scrollContainerRef = useRef<HTMLDivElement>(null);
	const chatReplayQuery = useQuery(
		trpc.project.getChatReplay.queryOptions(
			{ chatId },
			{
				enabled: !!chatId,
				refetchOnWindowFocus: 'always',
			},
		),
	);

	const contentReady = !!chatReplayQuery.data;
	const stickContextRef = useRef<StickToBottomContext | null>(null);
	const escapeStickLock = useCallback(() => stickContextRef.current?.stopScroll(), []);
	const {
		highlightTarget,
		goToPrevFeedback,
		goToNextFeedback,
		goToPrevToolError,
		goToNextToolError,
		feedbackCurrent,
		feedbackTotal,
		currentFeedbackVote,
		toolErrorCurrent,
		toolErrorTotal,
	} = useReplayNav(scrollContainerRef, contentReady, escapeStickLock);

	const didAutoHighlight = useRef(false);
	const [missingTargetId, setMissingTargetId] = useState<string>();

	useEffect(() => {
		if (!contentReady || didAutoHighlight.current) {
			return;
		}
		const container = scrollContainerRef.current;
		if (!container) {
			return;
		}
		if (targetId && targetId !== missingTargetId) {
			didAutoHighlight.current = true;
			const target = container.querySelector<HTMLElement>(`[data-replay-target-id="${targetId}"]`);
			if (target) {
				highlightTarget(target);
			} else {
				revealToolCall(targetId, () => {
					didAutoHighlight.current = false;
					setMissingTargetId(targetId);
				});
			}
			return;
		}
		if (!highlightOnLoad) {
			return;
		}
		const targetTotal = highlightOnLoad === 'tool-error' ? toolErrorTotal : feedbackTotal;
		if (targetTotal === 0) {
			return;
		}
		didAutoHighlight.current = true;
		if (highlightOnLoad === 'tool-error') {
			goToNextToolError();
		} else {
			goToNextFeedback();
		}
	}, [
		contentReady,
		targetId,
		missingTargetId,
		highlightOnLoad,
		toolErrorTotal,
		feedbackTotal,
		goToNextToolError,
		goToNextFeedback,
		highlightTarget,
	]);

	const containerRef = useRef<HTMLDivElement>(null);
	const sidePanelRef = useRef<HTMLDivElement>(null);
	const sidePanel = useSidePanel({
		containerRef,
		sidePanelRef,
		defaultWidthRatio: 0.5,
		shouldCollapseSidebar: false,
	});
	const { data: session } = useSession();
	const replay = chatReplayQuery.data;
	const userId = session?.user?.id;
	const isOwner = userId === replay?.chatOwnerId;
	const title = replay?.title ?? 'Chat replay';
	const updatedAt = replay?.updatedAt;
	const messages = replay?.messages ?? NO_MESSAGES;
	const latestStorySlug = findStories(messages).at(-1)?.id;
	const [isAnalyticsOpen, setIsAnalyticsOpen] = useState(false);
	useOpenStoryOnLoad({ chatId, storySlug, contentReady, open: sidePanel.open });
	const renderReviewThread = useCallback(
		(message: UIMessage) => (
			<ChatReviewThread
				chatId={chatId}
				messageId={message.id}
				canDecide={(review) => review.requesterId !== userId}
			/>
		),
		[chatId, userId],
	);

	return (
		<ChatViewProvider expandOnError={true} toolCallDensity='compact'>
			<ChatIdContext.Provider value={chatId}>
				<ReadonlyAgentMessagesProvider messages={messages} chatId={chatId}>
					<SidePanelProvider
						isVisible={sidePanel.isVisible}
						currentStorySlug={sidePanel.currentStorySlug}
						currentStoryChatId={sidePanel.currentStoryChatId}
						setCurrentStorySlug={sidePanel.setCurrentStorySlug}
						currentStoryTabIndex={sidePanel.currentStoryTabIndex}
						setCurrentStoryTabIndex={sidePanel.setCurrentStoryTabIndex}
						chatId={chatId}
						isReadonlyMode={!isOwner}
						isReplay={true}
						open={sidePanel.open}
						close={sidePanel.close}
					>
						<ChatStoryShortcut chatId={chatId} latestStorySlug={latestStorySlug} />
						<div className='flex flex-col h-full flex-1 min-w-0 overflow-hidden bg-background'>
							<ReplayHeader crumbs={[...originCrumbs, { label: title }]}>
								{replay && (
									<>
										<InlineStatusBar
											className='mr-2'
											feedbackCurrent={feedbackCurrent}
											feedbackTotal={feedbackTotal}
											feedbackVote={currentFeedbackVote}
											errorCurrent={toolErrorCurrent}
											errorTotal={toolErrorTotal}
											onPrevFeedback={goToPrevFeedback}
											onNextFeedback={goToNextFeedback}
											onPrevError={goToPrevToolError}
											onNextError={goToNextToolError}
										/>
										{replay.ownerName && (
											<span className='flex items-center gap-1.5 px-2 text-xs text-muted-foreground'>
												<Avatar
													username={replay.ownerName}
													size='sm'
													className='size-5 text-[10px]'
												/>
												<span className='max-w-40 truncate'>{replay.ownerName}</span>
											</span>
										)}
										<ReplayConversationModels messageModels={replay.messageModels} />
										{updatedAt != null && (
											<span className='px-2 text-xs text-muted-foreground'>
												{formatDate(new Date(updatedAt), 'yyyy-MM-dd')}
											</span>
										)}
										<ReplayContextWindowRing chatId={chatId} />
										<ReplayIconButton label='Analytics' onClick={() => setIsAnalyticsOpen(true)}>
											<Info className='size-3.5' />
										</ReplayIconButton>
										<CopyReplayLinkButton />
										<StoryOpenButton variant='outline' />
									</>
								)}
							</ReplayHeader>

							<div className='flex flex-col flex-1 min-h-0 overflow-hidden'>
								{chatReplayQuery.isLoading ? (
									<div className='flex flex-1 items-center justify-center'>
										<Spinner />
									</div>
								) : chatReplayQuery.isError ? (
									<div className='flex-1 overflow-auto p-4 text-sm text-destructive'>
										Failed to load chat.
									</div>
								) : replay ? (
									<div ref={containerRef} className='flex h-full min-h-0'>
										<div ref={scrollContainerRef} className='flex-1 overflow-auto p-4'>
											<ChatMessagesReadonly
												messages={replay.messages}
												forkMetadata={replay.forkMetadata}
												conversationContextRef={stickContextRef}
												feedbackRecommendations={replay.feedbackRecommendations}
												messageModels={replay.messageModels}
												renderAssistantFooter={renderReviewThread}
												showTimestamps
												renderAllMessages
												showQueryDataCopies
											/>
										</div>
										{sidePanel.content && (
											<SidePanel
												containerRef={containerRef}
												isAnimating={sidePanel.isAnimating}
												sidePanelRef={sidePanelRef}
												resizeHandleRef={sidePanel.resizeHandleRef}
												variant='docked'
											>
												{sidePanel.content}
											</SidePanel>
										)}
									</div>
								) : (
									<div className='flex-1 overflow-auto p-4 text-sm text-muted-foreground'>
										Select a chat to preview.
									</div>
								)}
							</div>

							<ChatMonitoringDialog
								open={isAnalyticsOpen}
								onOpenChange={setIsAnalyticsOpen}
								chatId={chatId}
							/>
						</div>
					</SidePanelProvider>
				</ReadonlyAgentMessagesProvider>
			</ChatIdContext.Provider>
		</ChatViewProvider>
	);
}

const NO_MESSAGES: UIMessage[] = [];

function useOpenStoryOnLoad({
	chatId,
	storySlug,
	contentReady,
	open,
}: {
	chatId: string;
	storySlug: string | undefined;
	contentReady: boolean;
	open: (content: ReactNode, story?: OpenedStory) => void;
}) {
	const openedStory = useRef<string | undefined>(undefined);
	useEffect(() => {
		const story = `${chatId}/${storySlug}`;
		if (contentReady && storySlug && openedStory.current !== story) {
			openedStory.current = story;
			open(<LazyStoryViewer chatId={chatId} storySlug={storySlug} />, { slug: storySlug, chatId });
		}
	}, [chatId, storySlug, contentReady, open]);
}
