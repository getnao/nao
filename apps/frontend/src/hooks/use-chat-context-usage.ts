import { useQuery } from '@tanstack/react-query';
import type { UIMessage } from '@nao/backend/chat';
import { trpc } from '@/main';
import { useChatId } from '@/hooks/use-chat-id';
import { useAgentContext, useAgentMessagesSelector } from '@/contexts/agent.provider';

/** The current chat's context and cost, read again each time a run ends. */
export function useChatContextUsage() {
	const chatId = useChatId();
	const { selectedModel, isRunning } = useAgentContext();
	const hasAssistantMessage = useAgentMessagesSelector(hasSomeAssistantMessage);

	const contextUsage = useQuery(
		trpc.chat.getContextUsage.queryOptions(
			{
				chatId: chatId ?? '',
				model: selectedModel ?? undefined,
			},
			{
				enabled: !!chatId && !isRunning && hasAssistantMessage && !!selectedModel,
				staleTime: 0,
				refetchOnWindowFocus: false,
			},
		),
	);

	return { chatId, hasAssistantMessage, contextUsage: hasAssistantMessage ? contextUsage.data : undefined };
}

function hasSomeAssistantMessage(messages: UIMessage[]): boolean {
	return messages.some((message) => message.role === 'assistant');
}
