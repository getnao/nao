import { Link } from '@tanstack/react-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MessageSquare, X, ThumbsDown, ThumbsUp, Check } from 'lucide-react';
import { FeedbackDialog } from './chat-messages/assistant-message-actions';
import { Button } from './ui/button';
import StoryIcon from './ui/story-icon';
import type { UIMessage, UIToolPart } from '@nao/backend/chat';
import type { FeedbackVote } from './chat-messages/assistant-message-actions';
import { useAgentContext, useAgentMessagesGetter, useAgentMessagesSelector } from '@/contexts/agent.provider';
import { useChatId } from '@/hooks/use-chat-id';
import { useInactivityTrigger } from '@/hooks/use-inactivity-trigger';
import { useIsConversationFeedbackRequired, useSubmitMessageFeedback } from '@/hooks/use-message-feedback';
import { useIsConversationFeedbackPromptEnabled } from '@/hooks/use-nao-mode';
import { useStoryIds } from '@/hooks/use-story-ids';
import { checkAssistantMessageHasContent, NEW_CHAT_ID } from '@/lib/ai';
import { countDisplayCharts } from '@/lib/charts.utils';
import { createLocalStorage } from '@/lib/local-storage';
import { lastUserMessagePayload } from '@/lib/mcp-auth-retry';
import { openMcpConnectPopup } from '@/lib/mcp-oauth';
import { getMcpConnectionName } from '@/lib/mcp-connection';
import { useMcpContext } from '@/contexts/mcp';
import { McpServerIcon } from '@/components/mcp-server-icon';
import { cn } from '@/lib/utils';

/**
 * Milliseconds of inactivity before we ask the user how the conversation went, indexed by how many
 * times they dismissed the prompt across all chats. Every dismissal pushes the next prompt further out.
 */
const FEEDBACK_INACTIVITY_LADDER_MS = [10_000, 15_000, 25_000, 30_000, 45_000, 60_000];
/** How many charts must exist in a chat before we offer to turn them into a story. */
const STORY_CHART_THRESHOLD = 2;
/** Message sent on behalf of the user when they accept the story suggestion. */
const STORY_SUGGESTION_MESSAGE = 'Create a story from the charts in this conversation.';

const storyProposalDisabledStorage = createLocalStorage<boolean>('nao-story-proposal-disabled', false);
const feedbackDismissCountStorage = createLocalStorage<number>('nao-feedback-prompt-dismiss-count', 0);
const feedbackDismissedChatsStorage = createLocalStorage<string[]>('nao-feedback-prompt-dismissed-chats', []);

/**
 * A floating panel that sits above the chat input and surfaces a single
 * contextual prompt. Only one suggestion is shown at a time — the story
 * suggestion takes priority over the conversation feedback prompt.
 *
 * When `isHidden` is set (e.g. the user starts typing) the panel smoothly
 * collapses and fades out instead of abruptly unmounting.
 */
export function ChatInputSuggestions({
	storyCreationEnabled,
	isHidden = false,
	mentionedConnector,
}: {
	storyCreationEnabled: boolean;
	isHidden?: boolean;
	/** A connector the message being written mentions, which still needs the user to sign in. */
	mentionedConnector?: string;
}) {
	const { isReadonly } = useAgentContext();
	const mcpAuth = useMcpAuthSuggestion(mentionedConnector);
	const story = useStorySuggestion();
	const feedback = useConversationFeedback();

	const content = renderSuggestion({ isReadonly, storyCreationEnabled, mcpAuth, story, feedback });
	const isCollapsed = !content || (isHidden && !mcpAuth.isVisible && !mcpAuth.connectedServer);
	const { ref, height } = useMeasuredHeight();

	return (
		<div
			className='overflow-hidden'
			style={{
				height: isCollapsed ? 0 : height,
				opacity: isCollapsed ? 0 : 1,
				transition: 'height 300ms ease-out, opacity 300ms ease-out',
			}}
			aria-hidden={isCollapsed}
			inert={isCollapsed}
		>
			<div ref={ref} className={cn('pb-2', isCollapsed && 'pointer-events-none')}>
				{content}
			</div>
		</div>
	);
}

/** Measures the suggestion content height so the panel can collapse to a real, transitionable pixel value. */
function useMeasuredHeight() {
	const ref = useRef<HTMLDivElement>(null);
	const [height, setHeight] = useState(0);

	useLayoutEffect(() => {
		const element = ref.current;
		if (!element) {
			return;
		}
		const observer = new ResizeObserver(() => setHeight(element.offsetHeight));
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	return { ref, height };
}

function renderSuggestion({
	isReadonly,
	storyCreationEnabled,
	mcpAuth,
	story,
	feedback,
}: {
	isReadonly: boolean | undefined;
	storyCreationEnabled: boolean;
	mcpAuth: McpAuthSuggestion;
	story: StorySuggestion;
	feedback: ConversationFeedback;
}) {
	if (isReadonly) {
		return null;
	}

	if (mcpAuth.connectedServer) {
		return <McpConnectedCard server={mcpAuth.connectedServer} />;
	}

	if (mcpAuth.isVisible && mcpAuth.server) {
		return <McpAuthCard mcpAuth={mcpAuth} server={mcpAuth.server} />;
	}

	if (storyCreationEnabled && story.isVisible) {
		return (
			<SuggestionCard
				icon={<StoryIcon className='size-5 text-primary' />}
				message='Would you want to create a story?'
			>
				<Button
					variant='ghost'
					size='sm'
					className='rounded-full text-muted-foreground'
					onClick={story.neverPropose}
				>
					Do not propose again
				</Button>
				<Button variant='ghost' size='sm' className='rounded-full' onClick={story.dismiss}>
					No
				</Button>
				<Button variant='primary-gradient' size='sm' className='rounded-full' onClick={story.accept}>
					Yes
				</Button>
			</SuggestionCard>
		);
	}

	if (feedback.showThanks) {
		return <SuggestionCard icon={<Check className='size-4 text-primary' />} message='Thanks for your feedback!' />;
	}

	if (feedback.isVisible) {
		return (
			<>
				<SuggestionCard
					icon={<MessageSquare className='size-4 text-muted-foreground' />}
					message='How did this conversation go?'
					keepActionsInline
				>
					<Button
						variant='ghost'
						size='icon-sm'
						className='hover:rounded-full'
						onClick={() => feedback.openFeedbackDialog('up')}
						disabled={feedback.isPending}
						aria-label='Good conversation'
					>
						<ThumbsUp className='size-4' />
					</Button>
					<Button
						variant='ghost'
						size='icon-sm'
						className='hover:rounded-full'
						onClick={() => feedback.openFeedbackDialog('down')}
						disabled={feedback.isPending}
						aria-label='Bad conversation'
					>
						<ThumbsDown className='size-4' />
					</Button>
					<Button
						variant='ghost'
						size='icon-sm'
						className='hover:rounded-full text-muted-foreground'
						onClick={feedback.dismiss}
						aria-label='Dismiss'
					>
						<X className='size-4' />
					</Button>
				</SuggestionCard>
				<FeedbackDialog
					open={feedback.feedbackDialogOpen}
					onOpenChange={feedback.setFeedbackDialogOpen}
					onSubmit={(explanation, vote) => feedback.vote(vote, explanation)}
					isPending={feedback.isPending}
					defaultVote={feedback.feedbackDialogVote}
				/>
			</>
		);
	}

	return null;
}

const CONNECTED_CARD_MS = 6000;

function McpAuthCard({ mcpAuth, server }: { mcpAuth: McpAuthSuggestion; server: string }) {
	const { servers } = useMcpContext();
	const isExpired = servers?.find((entry) => entry.name === server)?.oauthExpired;
	const label = getMcpConnectionName(server);

	return (
		<SuggestionCard
			icon={<McpServerIcon server={server} className='size-5' />}
			message={
				isExpired
					? `Your ${label} sign-in expired`
					: `Connect ${label} to ${mcpAuth.isMentioned ? 'use it in this message' : 'continue'}`
			}
			description={
				mcpAuth.error ??
				(isExpired
					? mcpAuth.isMentioned
						? 'Sign in again to use it in this message.'
						: 'Sign in again and nao picks up where it stopped.'
					: `nao will act with your ${label} permissions. You can disconnect any time.`)
			}
		>
			<Button variant='ghost' size='sm' className='rounded-full text-muted-foreground' onClick={mcpAuth.dismiss}>
				Not now
			</Button>
			<Button
				variant='primary-gradient'
				size='sm'
				className='rounded-full'
				onClick={mcpAuth.connect}
				disabled={mcpAuth.connecting}
			>
				{mcpAuth.connecting ? 'Connecting…' : isExpired ? 'Reconnect' : 'Connect'}
			</Button>
		</SuggestionCard>
	);
}

function McpConnectedCard({ server }: { server: string }) {
	return (
		<SuggestionCard
			icon={<McpServerIcon server={server} className='size-5' />}
			message={`${getMcpConnectionName(server)} is connected`}
			description='nao can use it in all your chats.'
		>
			<Button variant='ghost' size='sm' className='rounded-full' asChild>
				<Link to='/settings/connectors'>Manage</Link>
			</Button>
		</SuggestionCard>
	);
}

interface McpAuthSuggestion {
	connectedServer: string | null;
	isMentioned: boolean;
	isVisible: boolean;
	server: string | null;
	connecting: boolean;
	error?: string;
	connect: () => void;
	dismiss: () => void;
}

/**
 * Detects when the agent attempted an MCP tool that needs the current user to connect their
 * account, and offers an inline Connect action. On success it re-sends the user's last request.
 */
function useMcpAuthSuggestion(mentionedConnector?: string): McpAuthSuggestion {
	const { isRunning, queueOrSendMessage } = useAgentContext();
	const getAgentMessages = useAgentMessagesGetter();
	const chatId = useChatId();

	const [connecting, setConnecting] = useState(false);
	const [failure, setFailure] = useState<{ server: string; error?: string }>();
	const [resolved, setResolved] = useState<ReadonlySet<string>>(() => new Set());
	const [connectedServer, setConnectedServer] = useState<string | null>(null);
	const { refresh } = useMcpContext();

	useEffect(() => {
		setResolved(new Set());
		setFailure(undefined);
	}, [chatId]);

	useEffect(() => {
		if (!connectedServer) {
			return;
		}
		const timer = window.setTimeout(() => setConnectedServer(null), CONNECTED_CARD_MS);
		return () => window.clearTimeout(timer);
	}, [connectedServer]);

	const requestedServer = useAgentMessagesSelector(findPendingAuthServer);
	useEffect(() => {
		if (requestedServer) {
			void refresh();
		}
	}, [requestedServer, refresh]);
	const pendingServer =
		[mentionedConnector, requestedServer].find((server) => !!server && !resolved.has(server)) ?? null;
	const isMentioned = !!pendingServer && pendingServer === mentionedConnector;
	const error = failure?.server === pendingServer ? failure.error : undefined;

	const connect = useCallback(async () => {
		if (!pendingServer) {
			return;
		}
		setConnecting(true);
		setFailure(undefined);
		const result = await openMcpConnectPopup(pendingServer);
		setConnecting(false);
		if (!result.connected) {
			setFailure({ server: pendingServer, error: result.error });
			return;
		}
		setResolved((prev) => new Set(prev).add(pendingServer));
		setConnectedServer(pendingServer);
		void refresh();
		if (isMentioned) {
			return;
		}
		const payload = lastUserMessagePayload(getAgentMessages());
		if (payload) {
			void queueOrSendMessage(payload);
		}
	}, [pendingServer, isMentioned, getAgentMessages, queueOrSendMessage, refresh]);

	const dismiss = useCallback(() => {
		if (pendingServer) {
			setResolved((prev) => new Set(prev).add(pendingServer));
		}
	}, [pendingServer]);

	return {
		connectedServer,
		isMentioned,
		isVisible: !!pendingServer && (!isRunning || isMentioned),
		server: pendingServer,
		connecting,
		error,
		connect,
		dismiss,
	};
}

/** Returns the server from the most recent MCP tool call that reported it needs the user to connect. */
function findPendingAuthServer(messages: UIMessage[]): string | null {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role !== 'assistant') {
			continue;
		}
		for (let j = message.parts.length - 1; j >= 0; j--) {
			const part = message.parts[j];
			const type = (part as { type: string }).type;
			if (type !== 'dynamic-tool' && !type.startsWith('tool-')) {
				continue;
			}
			const output = (part as UIToolPart).output as { mcpAuthRequired?: boolean; server?: string } | undefined;
			if (output?.mcpAuthRequired && output.server) {
				return output.server;
			}
		}
	}
	return null;
}

interface StorySuggestion {
	isVisible: boolean;
	accept: () => void;
	dismiss: () => void;
	neverPropose: () => void;
}

function useStorySuggestion(): StorySuggestion {
	const { isRunning, queueOrSendMessage } = useAgentContext();
	const chatId = useChatId();

	const [neverPropose, setNeverPropose] = useState(() => storyProposalDisabledStorage.get() ?? false);
	const [dismissedChats, setDismissedChats] = useState<ReadonlySet<string>>(() => new Set());

	const chartCount = useAgentMessagesSelector(countDisplayCharts);
	const hasStory = useStoryIds().length > 0;

	const isPersistedChat = !!chatId && chatId !== NEW_CHAT_ID;
	const isDismissed = !!chatId && dismissedChats.has(chatId);
	const isVisible =
		isPersistedChat &&
		!isRunning &&
		!neverPropose &&
		!hasStory &&
		!isDismissed &&
		chartCount >= STORY_CHART_THRESHOLD;

	const dismiss = useCallback(() => {
		if (chatId) {
			setDismissedChats((prev) => new Set(prev).add(chatId));
		}
	}, [chatId]);

	const accept = useCallback(() => {
		void queueOrSendMessage({ text: STORY_SUGGESTION_MESSAGE });
		dismiss();
	}, [queueOrSendMessage, dismiss]);

	const handleNeverPropose = useCallback(() => {
		setNeverPropose(true);
		storyProposalDisabledStorage.set(true);
	}, []);

	return { isVisible, accept, dismiss, neverPropose: handleNeverPropose };
}

interface ConversationFeedback {
	isVisible: boolean;
	showThanks: boolean;
	isPending: boolean;
	vote: (vote: FeedbackVote, explanation?: string) => void;
	dismiss: () => void;
	feedbackDialogVote: FeedbackVote;
	feedbackDialogOpen: boolean;
	openFeedbackDialog: (vote: FeedbackVote) => void;
	setFeedbackDialogOpen: (open: boolean) => void;
}

function useConversationFeedback(): ConversationFeedback {
	const { isRunning, mode } = useAgentContext();
	const lastAssistantMessageId = useAgentMessagesSelector(findLastAssistantWithContentId);
	const hasFeedback = useAgentMessagesSelector(checkLastAssistantWithContentHasFeedback);
	const messageCount = useAgentMessagesSelector(countMessages);
	const chatId = useChatId();

	const [dismissCount, setDismissCount] = useState(() => feedbackDismissCountStorage.get() ?? 0);
	const [dismissedChats, setDismissedChats] = useState<ReadonlySet<string>>(
		() => new Set(feedbackDismissedChatsStorage.get() ?? []),
	);
	const [thanksForChat, setThanksForChat] = useState<string | null>(null);
	const [feedbackDialogVote, setFeedbackDialogVote] = useState<FeedbackVote>('down');
	const [feedbackDialogOpen, setFeedbackDialogOpen] = useState(false);
	const isFeedbackRequired = useIsConversationFeedbackRequired();
	const isPromptEnabled = useIsConversationFeedbackPromptEnabled();

	const submitFeedback = useSubmitMessageFeedback(() => {
		setThanksForChat(chatId ?? null);
		setFeedbackDialogOpen(false);
	});

	const isPersistedChat = !!chatId && chatId !== NEW_CHAT_ID;
	const isDismissed = !!chatId && dismissedChats.has(chatId);
	const isEligible =
		isPromptEnabled &&
		!isFeedbackRequired &&
		mode !== 'onboarding' &&
		isPersistedChat &&
		!isRunning &&
		!!lastAssistantMessageId &&
		!hasFeedback &&
		!isDismissed;

	const isTriggered = useInactivityTrigger({
		enabled: isEligible,
		delayMs: feedbackInactivityDelay(dismissCount),
		resetKey: `${chatId}:${messageCount}`,
	});

	const showThanks = !!chatId && thanksForChat === chatId;

	const dismissForChat = useCallback(() => {
		if (!chatId) {
			return;
		}
		setDismissedChats((prev) => {
			const next = new Set(prev).add(chatId);
			feedbackDismissedChatsStorage.set([...next]);
			return next;
		});
	}, [chatId]);

	useEffect(() => {
		if (!showThanks) {
			return;
		}
		const timer = window.setTimeout(() => {
			dismissForChat();
			setThanksForChat(null);
		}, 2_500);
		return () => window.clearTimeout(timer);
	}, [showThanks, dismissForChat]);

	const vote = useCallback(
		(value: FeedbackVote, explanation?: string) => {
			if (!chatId || !lastAssistantMessageId) {
				return;
			}
			submitFeedback.mutate({ chatId, messageId: lastAssistantMessageId, vote: value, explanation });
		},
		[chatId, lastAssistantMessageId, submitFeedback],
	);

	const openFeedbackDialog = useCallback((value: FeedbackVote) => {
		setFeedbackDialogVote(value);
		setFeedbackDialogOpen(true);
	}, []);

	const dismiss = useCallback(() => {
		dismissForChat();
		setDismissCount((prev) => {
			const next = prev + 1;
			feedbackDismissCountStorage.set(next);
			return next;
		});
	}, [dismissForChat]);

	return {
		isVisible: isEligible && isTriggered,
		showThanks,
		isPending: submitFeedback.isPending,
		vote,
		dismiss,
		feedbackDialogVote,
		feedbackDialogOpen,
		openFeedbackDialog,
		setFeedbackDialogOpen,
	};
}

function feedbackInactivityDelay(dismissCount: number): number {
	const index = Math.min(dismissCount, FEEDBACK_INACTIVITY_LADDER_MS.length - 1);
	return FEEDBACK_INACTIVITY_LADDER_MS[index];
}

export function SuggestionCard({
	icon,
	message,
	description,
	children,
	keepActionsInline = false,
}: {
	icon?: React.ReactNode;
	message: string;
	description?: string;
	children?: React.ReactNode;
	keepActionsInline?: boolean;
}) {
	return (
		<div
			data-selection-ignore
			className={cn(
				'@container group relative flex flex-wrap items-center gap-1 rounded-2xl border border-muted-foreground/25 bg-background p-2',
				icon && 'min-h-[3.25rem]',
			)}
		>
			{icon && (
				<div className='absolute left-2 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center'>
					{icon}
				</div>
			)}
			<div className={cn('min-w-0 flex-1', icon && 'ml-9')}>
				<p className='truncate text-sm font-medium text-foreground'>{message}</p>
				{description && (
					<p className='line-clamp-2 text-xs text-muted-foreground @lg:line-clamp-none'>{description}</p>
				)}
			</div>
			{children && (
				<div
					className={cn(
						'flex shrink-0 items-center gap-1',
						keepActionsInline ? 'ml-auto' : 'w-full justify-end @lg:w-auto',
						icon && !keepActionsInline && 'pl-9 @lg:pl-0',
					)}
				>
					{children}
				</div>
			)}
		</div>
	);
}

function findLastAssistantWithContentId(messages: UIMessage[]): string | undefined {
	return findLastAssistantWithContent(messages)?.id;
}

function checkLastAssistantWithContentHasFeedback(messages: UIMessage[]): boolean {
	return !!findLastAssistantWithContent(messages)?.feedback;
}

function countMessages(messages: UIMessage[]): number {
	return messages.length;
}

function findLastAssistantWithContent(messages: UIMessage[]): UIMessage | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role === 'assistant' && checkAssistantMessageHasContent(message)) {
			return message;
		}
	}
	return undefined;
}
