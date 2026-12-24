import { memo, useMemo } from 'react';
import { Navigation } from 'lucide-react';
import type { UIMessage } from '@nao/backend/chat';
import type { GroupablePart, GroupedMessagePart } from '@/types/ai';
import {
	areGroupedMessagePartArraysEqual,
	areGroupedMessagePartsEqual,
	checkAssistantMessageHasContent,
	getGroupedPartKeys,
	groupToolCalls,
	isQueryGroupPart,
	isStoryQueryGroupPart,
	isStoryStatusPart,
	isToolGroupPart,
	isToolUIPart,
	isWorkFoldPart,
} from '@/lib/ai';
import { ToolCallsGroup } from '@/components/tool-calls/tool-calls-group';
import { QueryGroup } from '@/components/tool-calls/query-group';
import { StoryStatus } from '@/components/tool-calls/story-status';
import { StoryQueryGroup } from '@/components/tool-calls/story-query-group';
import { ToolCall } from '@/components/tool-calls';
import { AssistantReasoning } from '@/components/chat-messages/assistant-reasoning';
import { AssistantCompaction } from '@/components/chat-messages/assistant-compaction';
import { CONTINUE_PROMPT, OutputLimitNotice } from '@/components/chat-messages/output-limit-notice';
import { AssistantTextWithCitation } from '@/components/chat-messages/citation-text';
import { TextShimmer } from '@/components/ui/text-shimmer';
import { AssistantMessageActions } from '@/components/chat-messages/assistant-message-actions';
import { cn, isLast } from '@/lib/utils';
import { useChatId } from '@/hooks/use-chat-id';
import { useIsCancellingMessage } from '@/hooks/use-is-cancelling-message-store';
import { useToolCallDensity } from '@/hooks/use-tool-call-density';
import { getOriginalTimestamp, useAnswerTiming, useWorkDurationMs } from '@/hooks/use-answer-duration';
import { formatDuration } from '@/components/subagent/use-subagent-duration';
import { AssistantMessageProvider, useAssistantMessage } from '@/contexts/assistant-message';
import { useAgentError, useOptionalAgentActions } from '@/contexts/agent.provider';

export const AssistantMessage = memo(
	({
		message,
		isSettled,
		isRunning,
		isLastMessage,
		storyIntroMessageId,
		answerStartedAt,
	}: {
		message: UIMessage;
		isSettled: boolean;
		isRunning: boolean;
		isLastMessage: boolean;
		storyIntroMessageId: string | undefined;
		answerStartedAt: number | undefined;
	}) => {
		const chatId = useChatId();
		const [toolCallDensity] = useToolCallDensity();
		const messageParts = useMemo(
			() => groupToolCalls(message.parts, toolCallDensity),
			[message.parts, toolCallDensity],
		);
		const hasContent = useMemo(() => checkAssistantMessageHasContent(message), [message]);
		const isCancelling = useIsCancellingMessage(message.id);
		const isCompacting = message.parts.at(-1)?.type === 'data-compactionSummaryStarted';
		const showActions = message.id !== storyIntroMessageId;
		const hasFeedback = message.feedback != null;
		const { startedAt, durationMs } = useAnswerTiming(answerStartedAt, getOriginalTimestamp(message), isSettled);
		const hasLogoRow = useMemo(() => hasRowLedByLogo(messageParts), [messageParts]);

		if (!message.parts.length && isSettled) {
			return null;
		}

		if (isCancelling && isSettled && !hasContent) {
			return null;
		}

		return (
			<AssistantMessageProvider
				messageId={message.id}
				isSettled={isSettled}
				startedAt={startedAt}
				durationMs={durationMs}
			>
				<div className={cn('group px-3 flex flex-col gap-2 bg-transparent')}>
					<MessageParts parts={messageParts} />

					{isSettled &&
						(message.stopReason === 'length' ? (
							<CutOffAnswerNotice canContinue={isLastMessage && !isRunning} />
						) : (
							!hasContent && <EmptyResponseNotice isLastMessage={isLastMessage} />
						))}

					{isCompacting ? <AssistantCompaction /> : !isSettled && !hasLogoRow && <TextShimmer showLogo />}

					{chatId && showActions && !(isLastMessage && isRunning) && (
						<AssistantMessageActions
							message={message}
							chatId={chatId}
							className={cn(
								'transition-opacity duration-200',
								isLastMessage && 'animate-rise',
								isLastMessage || hasFeedback ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
							)}
						/>
					)}
				</div>
			</AssistantMessageProvider>
		);
	},
);

export const MessageParts = memo(
	({ parts }: { parts: GroupedMessagePart[] }) => {
		const { isSettled } = useAssistantMessage();
		const keys = getGroupedPartKeys(parts);
		const hasSingleWorkFold = parts.filter(isWorkFoldPart).length === 1;
		return parts.map((part, i) => {
			return (
				<MessagePart
					key={keys[i]}
					part={part}
					isPartSettled={isSettled || !isPartActive(part, parts)}
					isSingleWorkFold={hasSingleWorkFold}
				/>
			);
		});
	},
	(previous, next) => areGroupedMessagePartArraysEqual(previous.parts, next.parts),
);

export const MessagePart = memo(
	({
		part,
		isPartSettled,
		isSingleWorkFold = true,
	}: {
		part: GroupedMessagePart;
		isPartSettled: boolean;
		isSingleWorkFold?: boolean;
	}) => {
		if (isToolGroupPart(part)) {
			return <WorkingToolCallsGroup parts={part.parts} isSettled={isPartSettled} />;
		}

		if (isWorkFoldPart(part)) {
			return <WorkFold parts={part.parts} isSettled={isPartSettled} showsDuration={isSingleWorkFold} />;
		}

		if (isQueryGroupPart(part)) {
			return <QueryGroup parts={part.parts} isSettled={isPartSettled} />;
		}

		if (isStoryStatusPart(part)) {
			return <StoryStatus toolPart={part.part} />;
		}

		if (isStoryQueryGroupPart(part)) {
			return <StoryQueryGroup parts={part.parts} isSettled={isPartSettled} />;
		}

		if (isToolUIPart(part)) {
			return <ToolCall toolPart={part} />;
		}

		const isPartStreaming = !isPartSettled && 'state' in part && part.state === 'streaming';

		switch (part.type) {
			case 'text':
				return <AssistantTextWithCitation text={part.text} isStreaming={isPartStreaming} />;
			case 'reasoning':
				return <AssistantReasoning text={part.text} isStreaming={isPartStreaming} />;
			case 'data-compaction':
				return <AssistantCompaction part={part.data} />;
			case 'data-steer':
				return <SteeredMessage text={part.data.text} />;
			default:
				return null;
		}
	},
	(previous, next) =>
		previous.isPartSettled === next.isPartSettled &&
		previous.isSingleWorkFold === next.isSingleWorkFold &&
		areGroupedMessagePartsEqual(previous.part, next.part),
);

/** A fold holds the running work even when a visual it moved ahead of is the last part on screen. */
function isPartActive(part: GroupedMessagePart, parts: GroupedMessagePart[]): boolean {
	return isWorkFoldPart(part) ? part.endsWithWork : isLast(part, parts);
}

/**
 * The work of a turn as one row: "Working for 6s · Running query on orders" while it runs, then "Worked for 9s".
 * The answer is timed as a whole, so after a steer splits the work into several rows, none of them shows a time.
 */
function WorkFold({
	parts,
	isSettled,
	showsDuration,
}: {
	parts: GroupablePart[];
	isSettled: boolean;
	showsDuration: boolean;
}) {
	const [toolCallDensity] = useToolCallDensity();
	const workElapsed = useWorkElapsed(isSettled);
	const elapsed = showsDuration ? workElapsed : '';
	return (
		<ToolCallsGroup
			parts={parts}
			isSettled={isSettled}
			settledTitle={`Worked${elapsed}`}
			workingLabel={`Working${elapsed}`}
			isExpandable={toolCallDensity !== 'hidden'}
		/>
	);
}

/** A compact or detailed group of tool calls, led by the logo and "Working for 6s" while it is the step running. */
function WorkingToolCallsGroup({ parts, isSettled }: { parts: GroupablePart[]; isSettled: boolean }) {
	const elapsed = useWorkElapsed(isSettled);
	return <ToolCallsGroup parts={parts} isSettled={isSettled} workingLabel={`Working${elapsed}`} />;
}

function useWorkElapsed(isSettled: boolean): string {
	const { startedAt, durationMs } = useAssistantMessage();
	const workDurationMs = useWorkDurationMs(startedAt, !isSettled, durationMs);
	return workDurationMs === undefined ? '' : ` for ${formatDuration(workDurationMs)}`;
}

/** A row led by the logo while it works already shows the answer is in progress, so the loader under the message would repeat it. */
function hasRowLedByLogo(parts: GroupedMessagePart[]): boolean {
	const lastPart = parts.at(-1);
	const hasWorkingFold = parts.some((part) => isWorkFoldPart(part) && part.endsWithWork);
	return hasWorkingFold || (lastPart !== undefined && isToolGroupPart(lastPart));
}

function CutOffAnswerNotice({ canContinue }: { canContinue: boolean }) {
	const actions = useOptionalAgentActions();
	const onContinue =
		canContinue && actions && !actions.isReadonly
			? () => void actions.queueOrSendMessage({ text: CONTINUE_PROMPT })
			: undefined;
	return <OutputLimitNotice onContinue={onContinue} />;
}

function EmptyResponseNotice({ isLastMessage }: { isLastMessage: boolean }) {
	const error = useAgentError();
	if (isLastMessage && error) {
		return null;
	}
	return <div className='text-muted-foreground italic text-sm'>No response</div>;
}

function SteeredMessage({ text }: { text: string }) {
	return (
		<div className='flex flex-col items-end gap-1 my-1'>
			<span className='flex items-center gap-1 text-xs text-muted-foreground'>
				<Navigation className='size-3' />
				Steered mid-answer
			</span>
			<div className='rounded-2xl px-3 py-2 bg-panel text-card-foreground max-w-xl whitespace-pre-wrap'>
				{text}
			</div>
		</div>
	);
}
