import { useQuery } from '@tanstack/react-query';
import { Activity, Clock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { extractStorySummary } from '../../../../backend/src/utils/story-summary';
import { StoryCard } from '../story-card';
import { Skeleton } from '../ui/skeleton';
import { TextShimmer } from '../ui/text-shimmer';
import type { ToolCallComponentProps } from '.';
import type { UIMessage, UIToolPart } from '@nao/backend/chat';
import type { QueryDataMap } from '@/components/story-embeds';
import { useStoryViewerLiveSettings } from '@/components/side-panel/hooks/use-story-viewer-live-settings';
import { LiveStorySettingsDialog } from '@/components/side-panel/live-story-settings-dialog';
import { LazyStoryViewer } from '@/components/side-panel/lazy-story-viewer';
import { StoryMoveToFolderButton } from '@/components/story-move-to-folder';
import { useStoryThemeForCurrentMode } from '@/components/story-theme-provider';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAgentMessagesSelector, useOptionalAgentContext } from '@/contexts/agent.provider';
import { isStoryOpen, useSidePanel } from '@/contexts/side-panel';
import { useActiveStoryTheme } from '@/hooks/use-active-story-theme';
import { useChatId } from '@/hooks/use-chat-id';
import { useIsLiveStoryHintDone } from '@/hooks/use-live-story-hint';
import { useRefreshStoryChat } from '@/hooks/use-refresh-story-chat';
import { useTimeAgo } from '@/hooks/use-time-ago';
import { getStoryToolPartSlug } from '@/lib/story.utils';
import { trpc } from '@/main';

const STORY_ACTION_LABELS = {
	create: { pending: 'Creating...', done: 'Created' },
	update: { pending: 'Updating...', done: 'Updated' },
	replace: { pending: 'Replacing...', done: 'Replaced' },
	publish: { pending: 'Publishing...', done: 'Published' },
	delete_files: { pending: 'Deleting files...', done: 'Deleted draft files' },
	revert: { pending: 'Reverting draft...', done: 'Reverted draft' },
	check: { pending: 'Checking...', done: 'Checked' },
} as const;

export const StoryToolCall = ({ toolPart }: ToolCallComponentProps<'story'>) => {
	const {
		open: openSidePanel,
		isVisible,
		currentStorySlug,
		currentStoryChatId,
		chatId: sidePanelChatId,
		isReadonlyMode,
	} = useSidePanel();
	const contextOrUrlChatId = useChatId();
	const input = toolPart.input;
	const isStreaming = toolPart.state === 'input-streaming';
	const output = toolPart.output;
	const chatId = output?.story_chat_id ?? contextOrUrlChatId ?? sidePanelChatId;
	const hasAutoOpenedRef = useRef(false);
	useRefreshStoryChat(toolPart);

	const finalStorySlug = getStoryToolPartSlug(toolPart);
	const canOpen = Boolean(chatId && finalStorySlug);
	const isCreateAction = input?.action === 'create' && isClassicCreate(input);
	const mountedBeforeOutputRef = useRef(toolPart.state !== 'output-available' && toolPart.state !== 'output-error');
	const isCustomPublished =
		mountedBeforeOutputRef.current && output?.format === 'custom' && output.success && input?.action === 'publish';

	const isInInteractiveContext = Boolean(contextOrUrlChatId);

	const { data: latestStory } = useQuery({
		...trpc.story.getLatest.queryOptions({
			chatId: chatId ?? '',
			storySlug: finalStorySlug ?? '',
		}),
		enabled: !isStreaming && canOpen && !isReadonlyMode,
	});
	const liveOffer = useMakeStoryLiveOffer({
		toolCallId: toolPart.toolCallId,
		story: chatId && finalStorySlug ? { chatId, slug: finalStorySlug } : null,
		conversationChatId: contextOrUrlChatId ?? sidePanelChatId,
		isLive: latestStory?.isLive,
	});
	const summary = extractStorySummary(latestStory?.code ?? output?.code ?? '');
	const projectStoryTheme = useActiveStoryTheme();
	const storyTheme = useStoryThemeForCurrentMode(latestStory?.theme) ?? projectStoryTheme;

	useEffect(() => {
		const shouldAutoOpen = (isCreateAction && isStreaming) || isCustomPublished;
		if (hasAutoOpenedRef.current || !shouldAutoOpen || !canOpen || !chatId || !finalStorySlug) {
			return;
		}

		const story = { slug: finalStorySlug, chatId };
		// Do not re-open if the same story is already visible.
		if (isStoryOpen({ isVisible, currentStorySlug, currentStoryChatId }, story)) {
			hasAutoOpenedRef.current = true;
			return;
		}

		openSidePanel(
			<LazyStoryViewer
				chatId={chatId}
				storySlug={finalStorySlug}
				isReadonlyMode={isInInteractiveContext ? false : undefined}
			/>,
			story,
		);
		hasAutoOpenedRef.current = true;
	}, [
		isCreateAction,
		isCustomPublished,
		isStreaming,
		canOpen,
		chatId,
		finalStorySlug,
		isVisible,
		currentStorySlug,
		currentStoryChatId,
		openSidePanel,
		isInInteractiveContext,
	]);

	if (toolPart.state === 'output-error') {
		return <StoryError message={toolPart.errorText ?? 'The story could not be saved.'} />;
	}

	if (!input) {
		const partialAction = (toolPart as { input?: { action?: string } }).input?.action;
		const loadingLabel =
			partialAction === 'check'
				? 'Checking story'
				: partialAction === 'update' || partialAction === 'replace'
					? 'Updating story'
					: 'Creating story';

		return (
			<div className='my-2 -mx-3 flex items-center gap-3 rounded-xl border p-4'>
				<Skeleton className='size-8 rounded-lg' />
				<Skeleton className='h-4 w-40' />
				<TextShimmer text={loadingLabel} className='ml-auto text-xs' />
			</div>
		);
	}

	if (output?.error) {
		return <StoryError message={output.error} />;
	}

	const isCustomStory = (latestStory?.format ?? output?.format ?? input.format) === 'custom';
	const title = latestStory?.title ?? output?.title ?? input.title ?? finalStorySlug;
	const labels = STORY_ACTION_LABELS[input.action ?? 'create'] ?? STORY_ACTION_LABELS.create;
	const statusLabel = isStreaming
		? labels.pending
		: `${labels.done}${output?.version ? ` · v${output.version}` : ''}`;

	const handleOpen = () => {
		if (!canOpen || !chatId || !finalStorySlug) {
			return;
		}
		openSidePanel(
			<LazyStoryViewer
				chatId={chatId}
				storySlug={finalStorySlug}
				isReadonlyMode={isInInteractiveContext ? false : undefined}
			/>,
			{ slug: finalStorySlug, chatId },
		);
	};

	return (
		<>
			<StoryCard
				title={title ?? 'Story'}
				isCustomStory={isCustomStory}
				summary={summary}
				storyId={latestStory?.storyId}
				version={latestStory?.version}
				theme={storyTheme}
				queryData={latestStory?.queryData as QueryDataMap | null | undefined}
				canOpen={canOpen}
				onOpen={handleOpen}
				actions={latestStory && <StoryMoveToFolderButton storyId={latestStory.storyId} />}
				status={
					<>
						<span className='text-xs text-muted-foreground'>{statusLabel}</span>
						{latestStory?.isLive && latestStory?.cachedAt && (
							<LiveStoryTimestamp cachedAt={latestStory.cachedAt} />
						)}
						{liveOffer.isVisible && <MakeStoryLivePill onClick={() => liveOffer.setSettingsOpen(true)} />}
					</>
				}
			/>
			{liveOffer.isSettingsOpen && chatId && finalStorySlug && (
				<MakeStoryLiveDialog
					chatId={chatId}
					storySlug={finalStorySlug}
					onClose={() => liveOffer.setSettingsOpen(false)}
				/>
			)}
		</>
	);
};

/**
 * Offers live mode on the latest card of a story once the user has seen the hint on the live toggle of a few stories,
 * so the offer stays in the conversation without covering it.
 */
function useMakeStoryLiveOffer({
	toolCallId,
	story,
	conversationChatId,
	isLive,
}: {
	toolCallId: string;
	story: StoryLocation | null;
	conversationChatId?: string | null;
	isLive?: boolean;
}) {
	const agent = useOptionalAgentContext();
	const isHintDone = useIsLiveStoryHintDone();
	const isLatestStoryCard = useAgentMessagesSelector(
		(messages) => !!story && findLastSavedStoryCallId(messages, story, conversationChatId) === toolCallId,
	);
	const [isSettingsOpen, setSettingsOpen] = useState(false);

	const isVisible =
		isHintDone && isLive === false && isLatestStoryCard && !!agent && !agent.isReadonly && !agent.isRunning;

	return { isVisible, isSettingsOpen, setSettingsOpen };
}

/** Sits in the card's status line, inside the button that opens the story, so it is a span that keeps clicks to itself. */
function MakeStoryLivePill({ onClick }: { onClick: () => void }) {
	const handleClick = (event: React.MouseEvent) => {
		event.stopPropagation();
		onClick();
	};

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span
					onClick={handleClick}
					className='flex cursor-pointer items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium text-foreground hover:bg-secondary @max-sm/story-card:hidden'
				>
					<Activity className='size-3 text-primary' strokeWidth={2.25} />
					Make live
				</span>
			</TooltipTrigger>
			<TooltipContent>Re-run this story's queries on a schedule</TooltipContent>
		</Tooltip>
	);
}

function MakeStoryLiveDialog({
	chatId,
	storySlug,
	onClose,
}: {
	chatId: string;
	storySlug: string;
	onClose: () => void;
}) {
	const live = useStoryViewerLiveSettings({ chatId, storySlug });

	return (
		<LiveStorySettingsDialog
			open
			onOpenChange={(open) => {
				if (!open) {
					onClose();
				}
			}}
			story={{ chatId, storySlug }}
			isLive={live.isLive}
			isLiveTextDynamic={live.isLiveTextDynamic}
			cacheSchedule={live.cacheSchedule}
			cacheScheduleDescription={live.cacheScheduleDescription}
			isUpdating={live.isUpdating}
			proposeLive
			onSaveSettings={live.handleSaveSettings}
		/>
	);
}

/** A story is identified by its chat and slug: two chats can each hold a story with the same slug. */
interface StoryLocation {
	chatId: string;
	slug: string;
}

/** The call id of the last story tool call that saved this story, whose card carries the story's live offer. */
function findLastSavedStoryCallId(
	messages: UIMessage[],
	story: StoryLocation,
	conversationChatId?: string | null,
): string | undefined {
	for (let m = messages.length - 1; m >= 0; m--) {
		const parts = messages[m]?.parts ?? [];
		for (let p = parts.length - 1; p >= 0; p--) {
			const part = parts[p];
			if (part.type === 'tool-story' && isSavedCallOfStory(part, story, conversationChatId)) {
				return part.toolCallId;
			}
		}
	}
	return undefined;
}

function isSavedCallOfStory(
	part: UIToolPart<'story'>,
	story: StoryLocation,
	conversationChatId?: string | null,
): boolean {
	const isSaved = part.state === 'output-available' && !!part.output?.success && !part.output.error;
	const chatId = part.output?.story_chat_id ?? conversationChatId;
	return isSaved && chatId === story.chatId && getStoryToolPartSlug(part) === story.slug;
}

function StoryError({ message }: { message: string }) {
	return (
		<div className='my-2 rounded-xl border border-red-500/20 bg-red-500/5 p-4 text-sm text-red-400'>{message}</div>
	);
}

function LiveStoryTimestamp({ cachedAt }: { cachedAt: string | Date }) {
	const timestampMs = new Date(cachedAt).getTime();
	const timeAgo = useTimeAgo(timestampMs);

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<div className='flex items-center gap-1 rounded-full bg-secondary/50 px-1.5 py-0.5 text-[10px] text-muted-foreground'>
					<Clock className='size-3' />
					<span>Updated {timeAgo.humanReadable.toLowerCase()}</span>
				</div>
			</TooltipTrigger>
			<TooltipContent>Updated {new Date(cachedAt).toLocaleString()}</TooltipContent>
		</Tooltip>
	);
}

function isClassicCreate(input: { format?: 'classic' | 'custom'; code?: string }): boolean {
	return input.format === 'classic' || (input.format === undefined && input.code !== undefined);
}
