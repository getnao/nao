import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, useRouter } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Folder, GitFork, Info, TimerIcon, Upload } from 'lucide-react';
import { SYSTEM_EXAMPLE_PROJECT_ID } from '@nao/shared';
import type { ForkMetadata, UIMessage } from '@nao/backend/chat';
import type { SelectionData } from '@/components/highlight-bubble';
import type { Chat } from '@/queries/use-chat-query';
import { NEW_CHAT_ID } from '@/lib/ai';
import { ChatStoryShortcut } from '@/components/chat-story-shortcut';
import { LazyStoryViewer } from '@/components/side-panel/lazy-story-viewer';
import { DEFAULT_USAGE_SEARCH } from '@/components/settings/usage-route-search';
import { ChatAccessError } from '@/components/chat-access-error';
import { ChatArtifactsMenu, useIsChatOverviewDocked } from '@/components/chat-artifacts-menu';
import { ChatHeaderFeedback } from '@/components/chat-header-feedback';
import { ExampleProjectInfoCard } from '@/components/example-project-info-card';
import { ChatInput } from '@/components/chat-input';
import { ChatMessages } from '@/components/chat-messages/chat-messages';
import { HighlightBubble } from '@/components/highlight-bubble';
import { SidePanel } from '@/components/side-panel/side-panel';
import { MobileHeader } from '@/components/mobile-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { TrialOnboardingBanner } from '@/components/onboarding/trial-onboarding-banner';
import { useAgentContext, useAgentMessagesSelector } from '@/contexts/agent.provider';
import { useCloudSetupState } from '@/hooks/use-cloud-setup-state';
import { useOnboardingCompletion } from '@/hooks/onboarding/use-onboarding-completion';
import { useSidePanel } from '@/hooks/use-side-panel';
import { useChatPanelSections } from '@/hooks/use-user-preferences';
import { SidePanelProvider } from '@/contexts/side-panel';
import { EditableChatTitle } from '@/components/editable-chat-title';
import { useChatQuery } from '@/queries/use-chat-query';
import { useHeight } from '@/hooks/use-height';
import { ChatMonitoringDialog } from '@/components/chat-monitoring-dialog';
import { ShareDialog } from '@/components/share-dialog';
import { usePermissions } from '@/hooks/use-permissions';
import { queryClient, trpc } from '@/main';
import { SelectionProvider } from '@/contexts/text-selection';
import { chatPendingCitationStore } from '@/stores/chat-pending-citation';
import { useTrackViewDuration } from '@/hooks/use-track-view-duration';
import { getTextOffset } from '@/lib/selection-dom.utils';
import { findStories } from '@/lib/story.utils';
import { isForbiddenError, shouldShowChatAccessError } from '@/lib/trpc-error';
import { cn } from '@/lib/utils';

const SELECTION_FORK_TYPES: ForkMetadata['type'][] = ['chat_selection', 'chat_question', 'story_selection'];

export const Route = createFileRoute('/_sidebar-layout/_chat-layout/$chatId')({
	loader: ({ params: { chatId } }) => {
		if (!chatId || chatId === NEW_CHAT_ID) {
			return;
		}
		void queryClient.prefetchQuery(trpc.chat.get.queryOptions({ chatId }));
		void queryClient.prefetchQuery(trpc.sharedChat.getShareSettings.queryOptions({ chatId }));
	},
	component: RouteComponent,
});

function RouteComponent() {
	const { chatId } = Route.useParams();
	const { isViewer } = usePermissions();
	const router = useRouter();

	useEffect(() => {
		if (isViewer && chatId === NEW_CHAT_ID) {
			router.navigate({ to: '/' });
		}
	}, [isViewer, chatId, router]);

	if (isViewer && chatId === NEW_CHAT_ID) {
		return null;
	}

	return <ChatPage />;
}

function ChatPage() {
	const { isLoadingMessages, isRunning } = useAgentContext();
	const router = useRouter();
	const { chatId } = Route.useParams();
	const { role, canViewChatReplay } = usePermissions();
	const config = useQuery(trpc.system.getPublicConfig.queryOptions());
	const showAutomationLinks = role !== undefined && role !== 'viewer' && config.data?.automationsEnabled === true;
	const chat = useChatQuery({ chatId, select: selectChatHeader });
	const title = chat.data?.title;

	const isForbidden = chat.isError && isForbiddenError(chat.error);
	const shouldShowChatError = shouldShowChatAccessError(chat);
	const shouldRedirectToReplay = isForbidden && canViewChatReplay;
	const isResolvingReplayRedirect = isForbidden && role === undefined;

	useEffect(() => {
		if (shouldRedirectToReplay) {
			router.navigate({
				to: '/settings/usage/replay/$chatId',
				params: { chatId },
				search: DEFAULT_USAGE_SEARCH,
				replace: true,
			});
		}
	}, [shouldRedirectToReplay, chatId, router]);

	const isOnboardingChat = chat.data?.isOnboarding === true;
	const isSavedChat = Boolean(chatId) && chatId !== NEW_CHAT_ID;
	const shareQuery = useQuery({
		...trpc.sharedChat.getShareSettings.queryOptions({ chatId }),
		enabled: isSavedChat && !shouldShowChatError && !isOnboardingChat,
	});
	const isChatShared = !!shareQuery.data?.shareId;
	const currentProject = useQuery(trpc.project.getCurrent.queryOptions());
	const projects = useQuery(trpc.project.listForCurrentUser.queryOptions());
	const { complete: onboardingComplete } = useOnboardingCompletion(chatId, isOnboardingChat);
	const { limbo } = useCloudSetupState();
	const isExampleChat = chat.data?.projectId === SYSTEM_EXAMPLE_PROJECT_ID;
	const showTrialOnboardingBanner =
		config.data?.naoMode === 'cloud' &&
		!chat.data?.isOnboarding &&
		((currentProject.isSuccess && currentProject.data === null) || (limbo && isExampleChat));
	const isInMultipleProjects = (projects.data?.length ?? 0) > 1;
	const chatProject = isInMultipleProjects ? projects.data?.find((p) => p.id === chat.data?.projectId) : undefined;

	const containerRef = useRef<HTMLDivElement>(null);
	const [chatColumn, setChatColumn] = useState<HTMLDivElement | null>(null);
	const [panelSections] = useChatPanelSections();
	const isOverviewDocked = useIsChatOverviewDocked(chatColumn);
	const showsContextInInput = !panelSections.includes('contextWindow');
	const showsCostWarningInInput = !isOverviewDocked;
	const sidePanelRef = useRef<HTMLDivElement>(null);
	const inputAreaRef = useRef<HTMLDivElement>(null);
	const inputAreaHeight = useHeight(inputAreaRef);

	const sidePanel = useSidePanel({ containerRef, sidePanelRef });
	const latestStorySlug = useAgentMessagesSelector(findLatestStorySlug);
	const [isShareDialogOpen, setIsShareDialogOpen] = useState(false);
	const [isAnalyticsOpen, setIsAnalyticsOpen] = useState(false);

	useTrackViewDuration({ assetType: 'chat', chatId });

	const handleSelectionAsk = useCallback(
		(data: SelectionData) => {
			const { range, ...selection } = data;
			const storyMeta = resolveStoryCitationMeta(sidePanel.currentStorySlug, range);
			chatPendingCitationStore.add(chatId, { ...selection, ...storyMeta });
		},
		[chatId, sidePanel.currentStorySlug],
	);

	const isSelectionFork = SELECTION_FORK_TYPES.includes(chat.data?.forkMetadata?.type ?? 'chat');
	const headerCitation = buildHeaderCitation(isSelectionFork ? chat.data?.forkMetadata : undefined);
	const automationId = chat.data?.automationRun?.automationId;
	const isAutomationRunning = chat.data?.automationRun?.status === 'running';

	useEffect(() => {
		const openStorySlug = router.state.location.state.openStorySlug;
		if (shouldShowChatError || !openStorySlug || isLoadingMessages) {
			return;
		}

		sidePanel.open(<LazyStoryViewer chatId={chatId} storySlug={openStorySlug} />, { slug: openStorySlug, chatId });

		const timer = setTimeout(() => {
			router.history.replace(router.state.location.href, {
				...router.state.location.state,
				openStorySlug: undefined,
			});
		});
		return () => clearTimeout(timer);
	}, [shouldShowChatError, isLoadingMessages]); // eslint-disable-line react-hooks/exhaustive-deps

	if (shouldShowChatError) {
		if (shouldRedirectToReplay || isResolvingReplayRedirect) {
			return null;
		}
		return <ChatAccessError error={chat.error} onRetry={() => chat.refetch()} chatId={chatId} />;
	}
	return (
		<SidePanelProvider
			isVisible={sidePanel.isVisible}
			currentStorySlug={sidePanel.currentStorySlug}
			currentStoryChatId={sidePanel.currentStoryChatId}
			setCurrentStorySlug={sidePanel.setCurrentStorySlug}
			currentStoryTabIndex={sidePanel.currentStoryTabIndex}
			setCurrentStoryTabIndex={sidePanel.setCurrentStoryTabIndex}
			chatId={chatId}
			open={sidePanel.open}
			close={sidePanel.close}
		>
			<ChatStoryShortcut chatId={chatId} latestStorySlug={latestStorySlug} />
			<SelectionProvider resetKey={chatId}>
				<div className='flex-1 flex min-w-0 bg-background' ref={containerRef}>
					<div
						ref={setChatColumn}
						className='flex flex-col h-full flex-1 min-w-0 overflow-hidden justify-center relative'
						style={{ '--chat-input-height': `${inputAreaHeight}px` } as React.CSSProperties}
					>
						<MobileHeader
							chatId={chatId}
							title={title}
							automationId={automationId}
							showExampleProjectInfo={isExampleChat && !chat.data?.isOnboarding}
						/>

						<div className='group/header @container/chat-header absolute flex items-center justify-between top-3 inset-x-4 z-20 max-md:hidden'>
							<div className='min-w-0 max-w-[60%] flex flex-row gap-4'>
								{title && (
									<EditableChatTitle
										chatId={chatId}
										title={title}
										className='text-sm text-muted-foreground'
									/>
								)}
								{chatProject && (
									<Badge
										variant='outline'
										className='gap-1 text-muted-foreground w-fit min-w-0 shrink'
									>
										<Folder />
										<span className='truncate'>{chatProject.name}</span>
									</Badge>
								)}
								{showAutomationLinks && isAutomationRunning && (
									<Badge variant='secondary' className='gap-1 text-muted-foreground w-fit'>
										<Spinner className='size-3' />
										<span>Running...</span>
									</Badge>
								)}
								{showAutomationLinks && automationId && (
									<Badge variant='outline' className='gap-1 text-muted-foreground w-fit' asChild>
										<Link to='/automations/$automationId' params={{ automationId }}>
											<TimerIcon />
											<span>Automation config</span>
										</Link>
									</Badge>
								)}
								{chat.data?.forkMetadata && (
									<Badge
										variant='outline'
										className='gap-1 text-muted-foreground w-fit min-w-0 shrink'
									>
										<GitFork />
										<span className='truncate'>
											{chat.data.forkMetadata.type === 'story' ||
											chat.data.forkMetadata.type === 'story_selection'
												? 'Story'
												: 'Chat'}{' '}
											thread from{' '}
										</span>
										<span className='text-xs text-foreground'>
											{chat.data.forkMetadata.authorName}
										</span>
										{headerCitation && (
											<span className='truncate'>
												{' '}
												— {headerCitation.citation}: &ldquo;{headerCitation.text}&rdquo;
											</span>
										)}
									</Badge>
								)}
							</div>
							<div className='flex shrink-0 items-center justify-end gap-2'>
								{isExampleChat && !chat.data?.isOnboarding && <ExampleProjectInfoCard compact />}
								<ChatHeaderFeedback chatId={chatId} />
								<Button
									variant='ghost'
									size='icon-sm'
									className='hover:rounded-full'
									onClick={() => setIsAnalyticsOpen(true)}
									disabled={isRunning}
									aria-label='Analytics'
								>
									<Info className='size-3.5' />
								</Button>
								<Button
									variant='outline'
									size='icon-sm'
									className='rounded-full hover:rounded-full border w-auto px-2'
									onClick={() => setIsShareDialogOpen(true)}
									disabled={!isSavedChat}
									aria-label='Share Chat'
								>
									<Upload
										className={cn('size-3', isChatShared && 'text-primary')}
										strokeWidth={2.25}
									/>
									<span className='text-xs @max-md/chat-header:hidden'>
										{isChatShared ? 'Chat shared' : 'Share chat'}
									</span>
								</Button>
								<ChatArtifactsMenu
									key={chatId}
									chatId={chatId}
									chatColumn={chatColumn}
									panelClassName='right-0 mt-2'
									labelClassName='@max-md/chat-header:hidden'
								/>
							</div>
						</div>

						<div className='absolute inset-x-0 top-0 z-[5] pointer-events-none max-md:hidden'>
							<div className='h-10 bg-background' />
							<div className='h-3 bg-gradient-to-b from-background to-transparent' />
						</div>

						{isLoadingMessages ? (
							<div className='flex flex-1 items-center justify-center'>
								<Spinner />
							</div>
						) : (
							<>
								<HighlightBubble onAsk={handleSelectionAsk} disabled={isRunning} />
								<ChatMessages />
							</>
						)}
						<div className='pointer-events-none absolute inset-x-0 bottom-0 z-10 pt-8'>
							<div
								ref={inputAreaRef}
								className='pointer-events-auto bg-gradient-to-t from-background via-background via-70% to-transparent'
							>
								{showTrialOnboardingBanner && <TrialOnboardingBanner />}
								{chat.data?.isOnboarding ? (
									onboardingComplete ? (
										<div className='flex flex-col items-center gap-2 pb-4'>
											<p className='text-center text-sm font-medium text-violet'>
												Project setup successful!
											</p>
											<Button
												asChild
												className='rounded-full bg-violet text-white shadow-sm hover:bg-violet/90'
											>
												<Link to='/'>
													Start chatting
													<ArrowRight className='size-4' />
												</Link>
											</Button>
											<p className='text-center text-sm text-muted-foreground'>
												This onboarding conversation is complete.
											</p>
										</div>
									) : (
										<ChatInput
											variant='onboarding'
											showsContextWindow={showsContextInInput}
											showsConversationCostWarning={showsCostWarningInInput}
										/>
									)
								) : (
									<ChatInput
										showsContextWindow={showsContextInInput}
										showsConversationCostWarning={showsCostWarningInInput}
									/>
								)}
							</div>
						</div>
					</div>

					{sidePanel.content && (
						<SidePanel
							containerRef={containerRef}
							isAnimating={sidePanel.isAnimating}
							sidePanelRef={sidePanelRef}
							resizeHandleRef={sidePanel.resizeHandleRef}
						>
							{sidePanel.content}
						</SidePanel>
					)}
				</div>
			</SelectionProvider>
			<ShareDialog
				open={isShareDialogOpen}
				onOpenChange={setIsShareDialogOpen}
				target={{ kind: 'chat', chatId }}
			/>
			<ChatMonitoringDialog open={isAnalyticsOpen} onOpenChange={setIsAnalyticsOpen} chatId={chatId} />
		</SidePanelProvider>
	);
}

function selectChatHeader(chat: Chat) {
	return {
		title: chat.title,
		projectId: chat.projectId,
		isOnboarding: chat.isOnboarding,
		forkMetadata: chat.forkMetadata,
		automationRun: chat.automationRun,
	};
}

function findLatestStorySlug(messages: UIMessage[]): string | undefined {
	return findStories(messages).at(-1)?.id;
}

function resolveStoryCitationMeta(
	currentStorySlug: string | null,
	range: Range,
): { storySlug: string; storyChatId?: string; start: number; end: number } | null {
	if (!currentStorySlug) {
		return null;
	}

	const storyContainer = document.querySelector<HTMLElement>('[data-story-content]');
	if (!storyContainer || !storyContainer.contains(range.commonAncestorContainer)) {
		return null;
	}

	const start = getTextOffset(storyContainer, range.startContainer, range.startOffset);
	const end = getTextOffset(storyContainer, range.endContainer, range.endOffset);
	if (start < 0 || end < 0) {
		return null;
	}

	return { storySlug: currentStorySlug, storyChatId: storyContainer.dataset.storyChatId, start, end };
}

function buildHeaderCitation(meta: ForkMetadata | undefined): { citation: string; text: string } | null {
	if (!meta?.selectionText) {
		return null;
	}
	const text = meta.selectionText.length > 20 ? `${meta.selectionText.slice(0, 20)}\u2026` : meta.selectionText;
	const citation = `@chars ${meta.selectionStart}–${meta.selectionEnd}`;
	return { citation, text };
}
