import { memo, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams, useRouterState } from '@tanstack/react-router';
import { Spinner } from '../ui/spinner';
import { TextShimmer } from '../ui/text-shimmer';
import { AutomationRunError } from './automation-run-error';
import { ChatError } from './chat-error';
import { FollowUpSuggestions } from './follow-up-suggestions';
import { AssistantMessage } from './assistant-message';
import { UserMessage } from './user-message';
import type { UIMessage } from '@nao/backend/chat';
import type { MessageGroup } from '@/types/ai';
import type { Chat } from '@/queries/use-chat-query';
import { groupMessages, getLastFollowUpSuggestionsToolCall, isOnboardingContextRequestMessage } from '@/lib/ai';
import {
	Conversation,
	ConversationContent,
	ConversationEmptyState,
	ConversationScrollButton,
} from '@/components/ui/conversation';
import { areArraysShallowEqual, cn, isLast } from '@/lib/utils';
import { useAgentContext, useAgentMessages } from '@/contexts/agent.provider';
import { useDebounceValue } from '@/hooks/use-debounce-value';
import { useVisibleMessages } from '@/hooks/use-visible-messages';
import { useRecentMessageGroups } from '@/hooks/use-recent-message-groups';
import { useScrollToBottomOnNewUserMessage } from '@/hooks/use-scroll-to-bottom-on-new-user-message';
import { useChatId } from '@/hooks/use-chat-id';
import { getOriginalTimestamp } from '@/hooks/use-answer-duration';
import { useChatQuery } from '@/queries/use-chat-query';
import { trpc } from '@/main';

const DEBUG_MESSAGES = false;
/** A reconnection this quick shows no loader, so it never flickers. */
const CATCH_UP_LOADER_DELAY_MS = 150;

export function ChatMessages() {
	const chatId = useParams({ strict: false }).chatId;

	// Skip fade-in animation when navigating from home after sending a message
	const fromMessageSend = useRouterState({ select: (state) => state.location.state.fromMessageSend });

	return (
		<div className={cn('mt-6 h-full min-h-0 flex', !fromMessageSend && 'animate-fade-in')} key={chatId}>
			<Conversation>
				<ConversationContent className='max-w-3xl mx-auto gap-0 pt-15 pb-0 md:pb-0 max-md:pt-0'>
					<ChatMessagesContent />
					<div className='shrink-0' style={{ height: 'var(--chat-input-height, 0px)' }} aria-hidden />
				</ConversationContent>

				<ConversationScrollButton className='bottom-[calc(var(--chat-input-height,0px)+1rem)]' />
			</Conversation>
		</div>
	);
}

export const ChatMessagesContent = memo(function ChatMessagesContent() {
	const chatId = useChatId();
	const { isRunning, isCatchingUp } = useAgentContext();
	const messages = useAgentMessages();
	const showCatchUpLoader = useDebounceValue(isCatchingUp, {
		delay: CATCH_UP_LOADER_DELAY_MS,
		skipDebounce: (value) => !value,
	});
	const { data: isAutomationRunning = false } = useChatQuery({ chatId, select: selectIsAutomationRunning });
	const effectiveIsRunning = isRunning || isAutomationRunning;
	const followUpSuggestionsToolCall = useMemo(() => getLastFollowUpSuggestionsToolCall(messages), [messages]);
	const displayableMessages = useMemo(
		() => messages.filter((message) => !isOnboardingContextRequestMessage(message)),
		[messages],
	);
	const visibleMessages = useVisibleMessages(displayableMessages);
	const messageGroups = useMemo(() => groupMessages(visibleMessages), [visibleMessages]);
	const { shownGroups, hasOlderGroups, olderGroupsSentinelRef } = useRecentMessageGroups(messageGroups);
	const lastMessageId = visibleMessages.at(-1)?.id;

	const forkMetadata = useQuery({
		...trpc.chat.getForkMetadata.queryOptions({ chatId: chatId ?? '' }),
		enabled: !!chatId,
	});
	const storyIntroMessageId =
		forkMetadata.data?.type === 'story' ? messageGroups[0]?.assistantMessages[0]?.id : undefined;

	useScrollToBottomOnNewUserMessage(messages);

	return (
		<div className='flex flex-col'>
			<div className='chat-message-groups flex flex-col gap-8 max-md:gap-0'>
				{hasOlderGroups && (
					<div ref={olderGroupsSentinelRef} className='h-px shrink-0 [overflow-anchor:none]' aria-hidden />
				)}
				{messageGroups.length === 0 ? (
					<ConversationEmptyState />
				) : (
					shownGroups.map((group) => (
						<MessageGroup
							key={group.userMessage?.id ?? group.assistantMessages[0]?.id}
							userMessage={group.userMessage}
							assistantMessages={group.assistantMessages}
							showLoader={effectiveIsRunning && isLast(group, messageGroups)}
							showCatchUpLoader={showCatchUpLoader && isLast(group, messageGroups)}
							lastMessageId={lastMessageId}
							isRunning={effectiveIsRunning && isLast(group, messageGroups)}
							storyIntroMessageId={storyIntroMessageId}
						/>
					))
				)}
			</div>

			<div className='flex flex-col gap-4 pt-4 pb-6' data-selection-ignore>
				{followUpSuggestionsToolCall && !effectiveIsRunning && (
					<FollowUpSuggestions toolPart={followUpSuggestionsToolCall} />
				)}

				<ChatError className='mt-4' />
				<AutomationRunError chatId={chatId} />
			</div>
		</div>
	);
});

function selectIsAutomationRunning(chat: Chat): boolean {
	return chat.automationRun?.status === 'running';
}

interface MessageGroupProps {
	userMessage: UIMessage | null;
	assistantMessages: UIMessage[];
	showLoader: boolean;
	showCatchUpLoader: boolean;
	lastMessageId: string | undefined;
	isRunning: boolean;
	storyIntroMessageId: string | undefined;
}

function areMessageGroupPropsEqual(previous: MessageGroupProps, next: MessageGroupProps): boolean {
	return (
		previous.userMessage === next.userMessage &&
		areArraysShallowEqual(previous.assistantMessages, next.assistantMessages) &&
		previous.showLoader === next.showLoader &&
		previous.showCatchUpLoader === next.showCatchUpLoader &&
		previous.lastMessageId === next.lastMessageId &&
		previous.isRunning === next.isRunning &&
		previous.storyIntroMessageId === next.storyIntroMessageId
	);
}

const MessageGroup = memo(
	({
		userMessage,
		assistantMessages,
		showLoader,
		showCatchUpLoader,
		lastMessageId,
		isRunning,
		storyIntroMessageId,
	}: MessageGroupProps) => {
		const messages = userMessage ? [userMessage, ...assistantMessages] : assistantMessages;
		return (
			<div className='flex flex-col gap-4 group/message'>
				{messages.map((message, index) => (
					<MessageBlock
						key={message.id}
						message={message}
						answerStartedAt={messages[index - 1] && getOriginalTimestamp(messages[index - 1])}
						isLastMessage={message.id === lastMessageId}
						isRunning={isRunning && message.id === lastMessageId}
						storyIntroMessageId={storyIntroMessageId}
					/>
				))}

				{showLoader && !assistantMessages.length && <TextShimmer showLogo className='px-3' />}
				{showCatchUpLoader && <CatchUpLoader />}
			</div>
		);
	},
	areMessageGroupPropsEqual,
);

const MessageBlock = memo(
	({
		message,
		isLastMessage,
		isRunning,
		storyIntroMessageId,
		answerStartedAt,
	}: {
		message: UIMessage;
		isLastMessage: boolean;
		isRunning: boolean;
		storyIntroMessageId: string | undefined;
		answerStartedAt: number | undefined;
	}) => {
		const isUser = message.role === 'user';

		if (DEBUG_MESSAGES) {
			return (
				<div
					className={cn(
						'flex gap-3 text-xs',
						isUser ? 'justify-end bg-primary text-primary-foreground w-min ml-auto' : 'justify-start',
					)}
				>
					<pre>{JSON.stringify(message, null, 2)}</pre>
				</div>
			);
		}

		if (isUser) {
			return <UserMessage message={message} />;
		}

		return (
			<AssistantMessage
				message={message}
				isSettled={!isLastMessage || !isRunning}
				isRunning={isRunning}
				isLastMessage={isLastMessage}
				storyIntroMessageId={storyIntroMessageId}
				answerStartedAt={answerStartedAt}
			/>
		);
	},
);

function CatchUpLoader() {
	return (
		<div className='flex items-center gap-2 px-3 text-xs text-muted-foreground animate-fade-in'>
			<Spinner className='size-3' />
			Catching up on the answer…
		</div>
	);
}
