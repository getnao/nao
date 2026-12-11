import { formatQueryTableTag, replaceQueryTableTag } from '@nao/shared/query-table';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { QueryTable } from '@nao/shared/query-table';
import type { UIMessage } from '@nao/backend/chat';
import { QueryTableCard } from '@/components/query-table-card';
import { useAgentMessagesGetter, useOptionalAgentContext } from '@/contexts/agent.provider';
import { useChatId } from '@/hooks/use-chat-id';
import { trpc } from '@/main';

/** A `<query-table>` tag of an answer; edits rewrite the tag in the saved message. */
export function QueryTableTag({ tag, table }: { tag: string; table: QueryTable }) {
	const agent = useOptionalAgentContext();
	const getMessages = useAgentMessagesGetter();
	const chatId = useChatId();
	const queryClient = useQueryClient();
	const isEditable = Boolean(agent && chatId && !agent.isReadonly && !agent.isRunning);

	const { mutateAsync: updateQueryTable } = useMutation(
		trpc.chat.updateQueryTable.mutationOptions({
			onSuccess: () => queryClient.invalidateQueries({ queryKey: [['chat', 'get']] }),
		}),
	);

	const saveTable = async (next: QueryTable) => {
		if (!chatId) {
			return;
		}
		const previousMessages = getMessages();
		agent?.setMessages(replaceTagInMessages(previousMessages, tag, formatQueryTableTag(next)));
		try {
			await updateQueryTable({ chatId, previousTag: tag, table: next });
		} catch (error) {
			agent?.setMessages(previousMessages);
			throw error;
		}
	};

	return <QueryTableCard table={table} onSave={isEditable ? saveTable : undefined} />;
}

/** Rewrites the latest copy of the tag, the one the server rewrites too. */
function replaceTagInMessages(messages: UIMessage[], previousTag: string, nextTag: string): UIMessage[] {
	for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
		const message = messages[messageIndex];
		if (message.role !== 'assistant') {
			continue;
		}
		for (let partIndex = message.parts.length - 1; partIndex >= 0; partIndex -= 1) {
			const part = message.parts[partIndex];
			const text = part.type === 'text' ? replaceQueryTableTag(part.text, previousTag, nextTag) : null;
			if (text === null) {
				continue;
			}
			const parts = message.parts.map((current, index) => (index === partIndex ? { ...part, text } : current));
			return messages.map((current, index) => (index === messageIndex ? { ...message, parts } : current));
		}
	}
	return messages;
}
