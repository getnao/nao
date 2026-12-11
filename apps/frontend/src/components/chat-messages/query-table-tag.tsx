import { formatQueryTableTag, replaceQueryTableTag } from '@nao/shared/query-table';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { QueryTable } from '@nao/shared/query-table';
import type { UIMessage } from '@nao/backend/chat';
import { QueryTableCard } from '@/components/query-table-card';
import { useAgentMessagesGetter, useOptionalAgentContext } from '@/contexts/agent.provider';
import { useAssistantMessageId } from '@/contexts/assistant-message';
import { useChatId } from '@/hooks/use-chat-id';
import { trpc } from '@/main';

/** A `<query-table>` tag of an answer; edits rewrite the tag in the saved message. */
export function QueryTableTag({ tag, table }: { tag: string; table: QueryTable }) {
	const messageId = useAssistantMessageId();
	const agent = useOptionalAgentContext();
	const getMessages = useAgentMessagesGetter();
	const chatId = useChatId();
	const queryClient = useQueryClient();
	const isEditable = Boolean(agent && chatId && messageId && !agent.isReadonly && !agent.isRunning);

	const { mutateAsync: updateQueryTable } = useMutation(
		trpc.chat.updateQueryTable.mutationOptions({
			onSuccess: () => queryClient.invalidateQueries({ queryKey: [['chat', 'get']] }),
		}),
	);

	const saveTable = async (next: QueryTable) => {
		if (!chatId || !messageId) {
			return;
		}
		const previousMessages = getMessages();
		agent?.setMessages(replaceTagInMessage(previousMessages, messageId, tag, formatQueryTableTag(next)));
		try {
			await updateQueryTable({ chatId, messageId, previousTag: tag, table: next });
		} catch (error) {
			agent?.setMessages(previousMessages);
			throw error;
		}
	};

	return <QueryTableCard table={table} onSave={isEditable ? saveTable : undefined} />;
}

/** Rewrites the tag in the answer it was edited in, as the server does. */
function replaceTagInMessage(
	messages: UIMessage[],
	messageId: string,
	previousTag: string,
	nextTag: string,
): UIMessage[] {
	return messages.map((message) => {
		if (message.id !== messageId) {
			return message;
		}
		const partIndex = message.parts.findIndex((part) => part.type === 'text' && part.text.includes(previousTag));
		const part = message.parts[partIndex];
		if (part?.type !== 'text') {
			return message;
		}
		const text = replaceQueryTableTag(part.text, previousTag, nextTag) ?? part.text;
		return {
			...message,
			parts: message.parts.map((current, index) => (index === partIndex ? { ...part, text } : current)),
		};
	});
}
