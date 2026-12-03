import { useCallback, useEffect, useRef } from 'react';
import type { UIMessage } from '@nao/backend/chat';

import { useAgentMessagesSelector } from '@/contexts/agent.provider';
import { useChatId } from '@/hooks/use-chat-id';
import { getToolName, haveSameToolCallIds, isToolSettled, isToolUIPart } from '@/lib/ai';
import { useChatQuery } from '@/queries/use-chat-query';

interface SettledToolOutput<Output> {
	toolCallId: string;
	output: Output;
}

/** The tool calls already handed to the page, per conversation. */
export type HandledToolCalls = Map<string, Set<string>>;

/**
 * Hands the output of each call the agent makes to a tool over to the page, once, as it settles.
 * A resumed conversation's past calls were already handed over when they were made.
 *
 * `handledToolCalls` must outlive this hook: the chat unmounts when its panel is collapsed, and a call handed over
 * again on reopening would overwrite what the user changed on the page since.
 */
export function useNewToolOutputs<Output>({
	toolName,
	isResumed,
	handledToolCalls,
	onOutput,
}: {
	toolName: string;
	isResumed: boolean;
	handledToolCalls: HandledToolCalls;
	onOutput: (output: Output) => void;
}) {
	const chatId = useChatId();
	const listOutputs = useCallback(
		(messages: UIMessage[]) => listSettledOutputs<Output>(messages, toolName),
		[toolName],
	);
	const settledOutputs = useAgentMessagesSelector(listOutputs, haveSameToolCallIds);
	const savedMessages = useChatQuery({ chatId }).data?.messages;
	const onOutputRef = useRef(onOutput);
	onOutputRef.current = onOutput;

	useEffect(() => {
		if (!chatId) {
			return;
		}
		const handledToolCallIds = handledToolCalls.get(chatId);
		if (!handledToolCallIds) {
			if (!isResumed) {
				handledToolCalls.set(chatId, handOutputsOver(settledOutputs, new Set(), onOutputRef.current));
			} else if (savedMessages) {
				const pastOutputs = listSettledOutputs<Output>(savedMessages, toolName);
				const pastToolCallIds = new Set(pastOutputs.map(({ toolCallId }) => toolCallId));
				handledToolCalls.set(chatId, handOutputsOver(settledOutputs, pastToolCallIds, onOutputRef.current));
			}
			return;
		}
		handOutputsOver(settledOutputs, handledToolCallIds, onOutputRef.current);
	}, [chatId, handledToolCalls, isResumed, settledOutputs, savedMessages, toolName]);
}

function handOutputsOver<Output>(
	settledOutputs: SettledToolOutput<Output>[],
	handledToolCallIds: Set<string>,
	onOutput: (output: Output) => void,
): Set<string> {
	for (const { toolCallId, output } of settledOutputs) {
		if (handledToolCallIds.has(toolCallId)) {
			continue;
		}
		handledToolCallIds.add(toolCallId);
		onOutput(output);
	}
	return handledToolCallIds;
}

function listSettledOutputs<Output>(messages: UIMessage[], toolName: string): SettledToolOutput<Output>[] {
	return messages.flatMap((message) =>
		message.parts.flatMap((part) => {
			if (!isToolUIPart(part) || getToolName(part) !== toolName) {
				return [];
			}
			if (!isToolSettled(part) || part.state !== 'output-available') {
				return [];
			}
			return [{ toolCallId: part.toolCallId, output: part.output as Output }];
		}),
	);
}
