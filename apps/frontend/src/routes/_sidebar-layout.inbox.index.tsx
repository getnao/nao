import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CatchBoundary, createFileRoute, useNavigate, useRouterState } from '@tanstack/react-router';
import { CheckCheck, Columns2, Rows3 } from 'lucide-react';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { ErrorComponentProps } from '@tanstack/react-router';
import type { AutomationFeedItem, InboxLayout, NotificationFeedItem } from '@/components/automations-feed';
import type { FeedReadStatus } from '@/components/feed-filter-bar';
import type { InboxSearch } from '@/lib/inbox-actions';
import { AutomationsFeed, inboxLayoutStorage, isTypingTarget } from '@/components/automations-feed';
import { applyFeedFilters, FeedFilterBar, useFeedFilters } from '@/components/feed-filter-bar';
import { InboxActionsBar, InboxReviewHeader, remainingReviewItems } from '@/components/inbox-actions-bar';
import { CHAT_REVIEW_DECLINE_COPY } from '@/components/inbox-request-actions';
import { MobileHeader } from '@/components/mobile-header';
import { SidePanel } from '@/components/side-panel/side-panel';
import { SidePanelHeader } from '@/components/side-panel/side-panel-header';
import { StoryContentLoading } from '@/components/side-panel/story-content-loading';
import { StoryRouteError } from '@/components/story-access-error';
import { StoryRouteContent } from '@/components/story-route-content';
import { SidePanelProvider, useSidePanelActions } from '@/contexts/side-panel';
import { StoryPanelHostProvider } from '@/contexts/story-panel-host';
import { useSidePanel } from '@/hooks/use-side-panel';
import {
	getItemStoryId,
	getReview,
	isInboxProblem,
	isPendingApproverRequest,
	waitingActionItems,
} from '@/lib/inbox-actions';
import { foldFeedItems, unreadFeedEvents } from '@/lib/inbox-folds';
import { getSafeRedirectPath } from '@/lib/safe-redirect';
import { invalidateChatReviewCaches } from '@/hooks/use-chat-reviews';
import { Button } from '@/components/ui/button';
import { IconSegmentedToggle } from '@/components/ui/icon-segmented-toggle';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { useEffectiveUserGroupFeatures } from '@/hooks/use-effective-user-group-features';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { usePermissions } from '@/hooks/use-permissions';
import { useSession } from '@/lib/auth-client';
import { invalidateStoriesCaches } from '@/lib/stories-cache';
import { trpc } from '@/main';
import {
	NOTIFICATION_LIST_LIMIT,
	useNotificationMutations,
	useNotifications,
	useUnreadAutomationRunCount,
	useUnreadCount,
} from '@/queries/use-notifications';

const READ_STATUS_OPTIONS: { value: FeedReadStatus; label: string }[] = [
	{ value: 'all', label: 'All' },
	{ value: 'unread', label: 'Unread' },
];

const LAYOUT_OPTIONS: { value: InboxLayout; label: string; icon: typeof Columns2 }[] = [
	{ value: 'split', label: 'Reading pane', icon: Columns2 },
	{ value: 'rows', label: 'Rows', icon: Rows3 },
];

export const Route = createFileRoute('/_sidebar-layout/inbox/')({
	validateSearch: (search: Record<string, unknown>): InboxSearch => ({
		item: typeof search.item === 'string' ? search.item : undefined,
		review: typeof search.review === 'string' ? search.review : undefined,
	}),
	component: InboxPage,
});

function InboxPage() {
	const navigate = useNavigate();
	const search = Route.useSearch();
	const queryClient = useQueryClient();
	const { data: session } = useSession();
	const currentUserName = session?.user?.name ?? null;
	const { isViewer } = usePermissions();
	const config = useQuery(trpc.system.getPublicConfig.queryOptions());
	const automationsEnabled = config.data?.automationsEnabled === true && !isViewer;
	const project = useQuery(trpc.project.getCurrent.queryOptions());
	const { automationCreationEnabled } = useEffectiveUserGroupFeatures();
	const canCreateAutomation = automationsEnabled && automationCreationEnabled;

	const automations = useQuery({ ...trpc.automation.list.queryOptions(), enabled: automationsEnabled });
	const feed = useQuery(
		trpc.automation.feed.queryOptions(
			{},
			{
				enabled: automationsEnabled,
				refetchInterval: (query) => (query.state.data?.some(isFeedItemRunning) ? 1_500 : false),
			},
		),
	);
	const notifications = useNotifications(true);
	const { markRead, markAllRead } = useNotificationMutations();
	const cancelRun = useMutation(trpc.automation.cancelRun.mutationOptions());
	const invalidateAutomationFeedCaches = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: trpc.automation.feed.queryKey() }),
			queryClient.invalidateQueries({ queryKey: trpc.automation.unreadCount.queryKey() }),
		]);
	const markRunRead = useMutation(
		trpc.automation.markRunRead.mutationOptions({ onSuccess: invalidateAutomationFeedCaches }),
	);
	const markAllRunsRead = useMutation(
		trpc.automation.markAllRunsRead.mutationOptions({ onSuccess: invalidateAutomationFeedCaches }),
	);

	async function handleCancelRun(runId: string) {
		await cancelRun.mutateAsync({ runId });
		await queryClient.invalidateQueries({ queryKey: trpc.automation.feed.queryKey() });
	}

	function handleOpenNotification(notificationId: string, linkUrl: string | null) {
		openNotification(notificationId, linkUrl, { ...search, item: toNotificationFeedItemId(notificationId) });
	}

	/** The row shown first is never selected, so the inbox entry saves it to land on it again, even once read. */
	function openNotification(notificationId: string, linkUrl: string | null, fromInbox: InboxSearch) {
		markRead.mutate({ notificationId });
		const path = getSafeRedirectPath(linkUrl);
		if (path) {
			void setInboxSearch(fromInbox).then(() => navigate({ href: path, state: { fromInbox } }));
		}
	}

	/** Reading a folded row reads all its events, and only its newest one comes back unread, which is enough to show it. */
	function handleSetRead(item: AutomationFeedItem, read: boolean) {
		if (read) {
			setReadThisVisitIds((ids) => new Set(ids).add(item.id));
		}
		for (const event of read ? unreadFeedEvents(item) : [item]) {
			setEventRead(event, read);
		}
	}

	function setEventRead(item: AutomationFeedItem, read: boolean) {
		const readAt = read ? new Date() : null;
		if (item.kind === 'automation') {
			const queryKey = trpc.automation.feed.queryKey({});
			queryClient.setQueryData(queryKey, (runs) =>
				runs?.map((run) => (run.run.id === item.run.id ? { ...run, run: { ...run.run, readAt } } : run)),
			);
			markRunRead.mutate(
				{ runId: item.run.id, read },
				{ onError: () => queryClient.invalidateQueries({ queryKey }) },
			);
		} else {
			const queryKey = trpc.notification.list.queryKey({ limit: NOTIFICATION_LIST_LIMIT });
			queryClient.setQueryData(queryKey, (list) =>
				list?.map((notification) =>
					notification.id === item.notification.id ? { ...notification, readAt } : notification,
				),
			);
			markRead.mutate(
				{ notificationId: item.notification.id, read },
				{ onError: () => queryClient.invalidateQueries({ queryKey }) },
			);
		}
	}

	function handleReadStatusChange(readStatus: FeedReadStatus) {
		setReadThisVisitIds(new Set());
		setFilters({ ...filters, readStatus });
	}

	function handleMarkAllRead() {
		markAllRead.mutate();
		if (automationsEnabled) {
			markAllRunsRead.mutate();
		}
	}

	function invalidateRequestCaches() {
		invalidateStoriesCaches(queryClient);
		return Promise.all([
			queryClient.invalidateQueries({
				queryKey: trpc.notification.list.queryKey({ limit: NOTIFICATION_LIST_LIMIT }),
			}),
			queryClient.invalidateQueries({ queryKey: trpc.notification.unreadCount.queryKey() }),
			queryClient.invalidateQueries({ queryKey: trpc.storyShare.pathKey() }),
			invalidateChatReviewCaches(queryClient),
		]);
	}
	const rowSecurityDecision = useMutation(
		trpc.storyShare.reviewRowSecurityBypass.mutationOptions({ onSettled: invalidateRequestCaches }),
	);
	const chatReviewDecision = useMutation(
		trpc.chatReview.decide.mutationOptions({ onSettled: invalidateRequestCaches }),
	);
	const [decidedItemId, setDecidedItemId] = useState<string | null>(null);
	const isReviewPending = rowSecurityDecision.isPending || chatReviewDecision.isPending;
	const decisionError = rowSecurityDecision.error ?? chatReviewDecision.error;
	const { mutate: decideRowSecurity, reset: resetRowSecurityDecision } = rowSecurityDecision;
	const { mutate: decideChatReview, reset: resetChatReviewDecision } = chatReviewDecision;

	const handleReviewRequest = useCallback(
		(item: AutomationFeedItem, isApproved: boolean, note?: string) => {
			const review = getReview(item);
			if (!review || isReviewPending) {
				return;
			}
			setDecidedItemId(item.id);
			resetRowSecurityDecision();
			resetChatReviewDecision();
			if (review.kind === 'chat_review') {
				decideChatReview({
					reviewId: review.reviewId,
					verdict: isApproved ? 'approved' : 'needs_changes',
					comment: note,
				});
				return;
			}
			decideRowSecurity({
				storyId: review.storyId,
				isApproved,
				note,
				audienceLabel: review.audienceLabel ?? undefined,
			});
		},
		[isReviewPending, decideChatReview, decideRowSecurity, resetChatReviewDecision, resetRowSecurityDecision],
	);

	const automationItems = automations.data ?? [];
	const notificationItems = useMemo(
		() => (notifications.data ?? []).map(toNotificationFeedItem),
		[notifications.data],
	);
	const feedItems = useMemo(
		() => foldFeedItems(mergeFeedItems(feed.data ?? [], notificationItems)),
		[feed.data, notificationItems],
	);
	const unreadNotificationCount = useUnreadCount(project.data?.id).data ?? 0;
	const unreadRunCount = useUnreadAutomationRunCount(automationsEnabled, project.data?.id).data ?? 0;
	const hasUnread = unreadNotificationCount > 0 || unreadRunCount > 0;
	const [filters, setFilters] = useFeedFilters();
	const [readThisVisitIds, setReadThisVisitIds] = useState<ReadonlySet<string>>(
		() => new Set(search.item ? [search.item] : []),
	);
	const [layout, setLayout] = useLocalStorage(inboxLayoutStorage);
	const reviewId = search.review ?? null;
	const setInboxSearch = useCallback(
		(next: InboxSearch) =>
			navigate({ to: '/inbox', search: (previous) => ({ ...previous, ...next }), replace: true }),
		[navigate],
	);
	const setReviewId = useCallback(
		(id: string | null) => setInboxSearch({ review: id ?? undefined }),
		[setInboxSearch],
	);
	const setSelectedItemId = useCallback(
		(id: string | null) => setInboxSearch({ item: id ?? undefined }),
		[setInboxSearch],
	);
	const displayedItems = useMemo(
		() => applyFeedFilters(feedItems, filters, currentUserName, readThisVisitIds),
		[feedItems, filters, currentUserName, readThisVisitIds],
	);
	const waitingItems = useMemo(() => waitingActionItems(feedItems), [feedItems]);
	const reviewItem = waitingItems.find((item) => item.id === reviewId) ?? null;
	const reviewIndex = reviewItem ? waitingItems.findIndex((item) => item.id === reviewItem.id) : -1;
	const reviewingFeedId = isReviewPending ? decidedItemId : null;
	const reviewError =
		decisionError && decidedItemId ? { itemId: decidedItemId, message: decisionError.message } : null;
	const isLoading = config.isLoading || notifications.isLoading || (automationsEnabled && feed.isLoading);
	const reviewCursorRef = useRef(0);
	if (reviewIndex >= 0) {
		reviewCursorRef.current = reviewIndex;
	}

	const skipReview = useCallback(() => {
		setReviewId(waitingItems[reviewIndex + 1]?.id ?? null);
	}, [reviewIndex, setReviewId, waitingItems]);

	const goPreviousReview = useCallback(() => {
		if (reviewIndex <= 0) {
			return;
		}
		setReviewId(waitingItems[reviewIndex - 1]?.id ?? null);
	}, [reviewIndex, setReviewId, waitingItems]);

	useEffect(() => {
		if (!reviewId || reviewItem || isLoading) {
			return;
		}
		const nextId = waitingItems[Math.min(reviewCursorRef.current, waitingItems.length - 1)]?.id ?? null;
		if (nextId !== reviewId) {
			setReviewId(nextId);
		}
	}, [isLoading, reviewId, reviewItem, setReviewId, waitingItems]);

	useEffect(() => {
		if (!reviewItem) {
			return undefined;
		}
		const current = reviewItem;
		function handleKeyDown(event: KeyboardEvent) {
			if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || isTypingTarget(event.target)) {
				return;
			}
			if ((event.key === 'a' || event.key === 'A') && isPendingApproverRequest(current)) {
				event.preventDefault();
				handleReviewRequest(current, true);
				return;
			}
			if ((event.key === 'd' || event.key === 'D') && isPendingApproverRequest(current)) {
				event.preventDefault();
				handleReviewRequest(current, false);
				return;
			}
			if (event.key === 'ArrowRight') {
				event.preventDefault();
				skipReview();
				return;
			}
			if (event.key === 'ArrowLeft') {
				event.preventDefault();
				goPreviousReview();
			}
		}
		window.addEventListener('keydown', handleKeyDown);
		return () => window.removeEventListener('keydown', handleKeyDown);
	}, [goPreviousReview, handleReviewRequest, reviewItem, skipReview]);

	const actionsBar = (
		<InboxActionsBar count={waitingItems.length} onReview={() => setReviewId(waitingItems[0]?.id ?? null)} />
	);

	const reviewContainerRef = useRef<HTMLDivElement>(null);
	const storyPanelRef = useRef<HTMLDivElement>(null);
	const storyPanel = useSidePanel({ containerRef: reviewContainerRef, sidePanelRef: storyPanelRef });
	const reviewStoryId = reviewItem ? getItemStoryId(reviewItem) : null;
	const { close: closeStoryPanel } = storyPanel;

	useEffect(() => {
		if (!reviewStoryId) {
			closeStoryPanel();
		}
	}, [reviewStoryId, closeStoryPanel]);

	/** A problem stays unread while its story is open beside it, or reading it would take it out of the pile. */
	function handleOpenReviewItem(notificationId: string, linkUrl: string | null) {
		if (!reviewStoryId) {
			openNotification(notificationId, linkUrl, search);
			return;
		}
		if (reviewItem && !isInboxProblem(reviewItem)) {
			markRead.mutate({ notificationId });
		}
		storyPanel.open(null);
	}

	return (
		<div className='flex h-full flex-1 flex-col overflow-hidden bg-background'>
			<MobileHeader />
			{reviewItem ? (
				<SidePanelProvider
					isVisible={storyPanel.isVisible}
					currentStorySlug={storyPanel.currentStorySlug}
					currentStoryChatId={storyPanel.currentStoryChatId}
					setCurrentStorySlug={storyPanel.setCurrentStorySlug}
					currentStoryTabIndex={storyPanel.currentStoryTabIndex}
					setCurrentStoryTabIndex={storyPanel.setCurrentStoryTabIndex}
					chatId={null}
					open={storyPanel.open}
					close={storyPanel.close}
					isReadonlyMode
				>
					<InboxReviewHeader
						index={reviewIndex}
						total={waitingItems.length}
						canDecide={isPendingApproverRequest(reviewItem) && !isReviewPending}
						declineLabel={
							getReview(reviewItem)?.kind === 'chat_review' ? CHAT_REVIEW_DECLINE_COPY.label : undefined
						}
						onApprove={() => handleReviewRequest(reviewItem, true)}
						onDecline={() => handleReviewRequest(reviewItem, false)}
						onPrevious={goPreviousReview}
						onSkip={skipReview}
						onClose={() => setReviewId(null)}
					/>
					<div ref={reviewContainerRef} className='flex min-h-0 flex-1'>
						<div className='flex min-w-0 flex-1 flex-col'>
							<AutomationsFeed
								items={[reviewItem]}
								mode='review'
								isLoading={false}
								hasAutomations={false}
								canCreateAutomation={false}
								onSetRead={handleSetRead}
								onOpenNotification={handleOpenReviewItem}
								onReviewRequest={handleReviewRequest}
								reviewingRequestId={reviewingFeedId}
								reviewError={reviewError}
								upcomingItems={remainingReviewItems(waitingItems, reviewItem.id)}
							/>
						</div>
						{storyPanel.content && (
							<SidePanel
								containerRef={reviewContainerRef}
								sidePanelRef={storyPanelRef}
								resizeHandleRef={storyPanel.resizeHandleRef}
								isAnimating={storyPanel.isAnimating}
								className='bg-muted/20'
							>
								{reviewStoryId && <ReviewStoryPanel key={reviewStoryId} storyId={reviewStoryId} />}
							</SidePanel>
						)}
					</div>
				</SidePanelProvider>
			) : (
				<>
					<header className='flex items-center justify-between gap-3 border-b px-4 py-2 md:px-6'>
						<h1 className='text-foreground font-medium'>Inbox</h1>
						<div className='flex items-center gap-1'>
							<IconSegmentedToggle
								options={LAYOUT_OPTIONS}
								value={layout}
								onValueChange={setLayout}
								className='mr-2 hidden md:flex'
							/>
							<SegmentedControl
								label='Show'
								options={READ_STATUS_OPTIONS}
								value={filters.readStatus}
								onChange={handleReadStatusChange}
								className='mr-1'
							/>
							{!isLoading && feedItems.length > 0 && (
								<FeedFilterBar
									filters={filters}
									onChange={setFilters}
									items={feedItems}
									showAutomations={automationsEnabled}
									currentUserName={currentUserName}
								/>
							)}
							<SimpleTooltip content='Mark all as read'>
								<Button
									variant='ghost'
									className='h-8 px-2 text-muted-foreground'
									aria-label='Mark all as read'
									onClick={handleMarkAllRead}
									disabled={!hasUnread || markAllRead.isPending || markAllRunsRead.isPending}
								>
									<CheckCheck className='size-4' />
								</Button>
							</SimpleTooltip>
						</div>
					</header>
					{!isLoading && feedItems.length > 0 && displayedItems.length === 0 ? (
						<div className='flex min-h-0 flex-1 flex-col'>
							{actionsBar}
							<FeedNoMatches isUnreadOnly={filters.readStatus === 'unread'} />
						</div>
					) : (
						<AutomationsFeed
							items={displayedItems}
							layout={layout}
							isLoading={isLoading}
							hasAutomations={automationItems.length > 0}
							canCreateAutomation={canCreateAutomation}
							onSetRead={handleSetRead}
							onCancelRun={handleCancelRun}
							cancellingRunId={cancelRun.isPending ? (cancelRun.variables?.runId ?? null) : null}
							onOpenNotification={handleOpenNotification}
							onReviewRequest={handleReviewRequest}
							reviewingRequestId={reviewingFeedId}
							reviewError={reviewError}
							listHeader={actionsBar}
							initialSelectedId={search.item ?? null}
							onSelectedIdChange={setSelectedItemId}
						/>
					)}
				</>
			)}
		</div>
	);
}

function ReviewStoryPanel({ storyId }: { storyId: string }) {
	const loadedAt = useRouterState({ select: (state) => state.loadedAt });
	const navigate = useNavigate();
	const search = Route.useSearch();
	const { close } = useSidePanelActions();
	const panelHost = useMemo(
		() => ({
			onClose: close,
			onExpand: () => navigate({ to: '/stories/$storyId', params: { storyId }, state: { fromInbox: search } }),
		}),
		[close, navigate, search, storyId],
	);

	return (
		<StoryPanelHostProvider value={panelHost}>
			<div className='flex h-full flex-col'>
				<CatchBoundary getResetKey={() => `${storyId}:${loadedAt}`} errorComponent={ReviewStoryError}>
					<Suspense fallback={<ReviewStoryLoading />}>
						<div className='flex min-h-0 flex-1'>
							<StoryRouteContent storyId={storyId} isReadonly />
						</div>
					</Suspense>
				</CatchBoundary>
			</div>
		</StoryPanelHostProvider>
	);
}

function ReviewStoryLoading() {
	return (
		<>
			<SidePanelHeader title='Story' />
			<StoryContentLoading />
		</>
	);
}

function ReviewStoryError({ error }: ErrorComponentProps) {
	return (
		<>
			<SidePanelHeader title='Story' />
			<StoryRouteError error={error} />
		</>
	);
}

function FeedNoMatches({ isUnreadOnly }: { isUnreadOnly: boolean }) {
	return (
		<div className='flex flex-1 flex-col items-center justify-center px-4 py-16 text-center'>
			<CheckCheck className='mb-3 size-6 text-muted-foreground' />
			<h2 className='text-sm font-medium'>{isUnreadOnly ? 'You are all caught up' : 'No matching activity'}</h2>
			<p className='mt-1 text-sm text-muted-foreground'>
				{isUnreadOnly
					? 'Nothing unread matches your filters.'
					: 'Nothing matches your current filters. Try clearing or adjusting them.'}
			</p>
		</div>
	);
}

type NotificationListItem = {
	id: string;
	category: NotificationFeedItem['notification']['category'];
	title: string;
	body: string | null;
	linkUrl: string | null;
	payload: Record<string, unknown> | null;
	readAt: Date | string | null;
	createdAt: Date | string;
};

function toNotificationFeedItem(notification: NotificationListItem): NotificationFeedItem {
	return {
		kind: 'notification',
		id: toNotificationFeedItemId(notification.id),
		startedAt: notification.createdAt,
		notification: {
			id: notification.id,
			category: notification.category,
			title: notification.title,
			body: notification.body,
			linkUrl: notification.linkUrl,
			payload: notification.payload,
			readAt: notification.readAt,
		},
	};
}

function toNotificationFeedItemId(notificationId: string): string {
	return `notification:${notificationId}`;
}

function mergeFeedItems(activity: AutomationFeedItem[], notifications: NotificationFeedItem[]): AutomationFeedItem[] {
	return [...activity, ...notifications].sort(
		(a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
	);
}

function isFeedItemRunning(item: AutomationFeedItem): boolean {
	if (item.kind === 'automation') {
		return item.run.status === 'running';
	}
	return false;
}
