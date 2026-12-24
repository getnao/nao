import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { UIMessage, UIToolPart } from '@nao/backend/chat';
import type { StoryBlockEditPayload, StoryKitBlockChange, StoryTableFormatEditRequest } from '@nao/shared/story-app';
import type { pageRender } from '@nao/shared/tools';
import type { ChartEditorView } from '@/components/tool-calls/display-chart-edit-dialog';
import { KitChartEditDialog, KitTableFormatDialog } from '@/components/custom-story/custom-story-block-edit';
import { useAgentMessagesGetter, useOptionalAgentActions } from '@/contexts/agent.provider';
import { useSourceQuery } from '@/hooks/use-source-query';
import { trpc } from '@/main';

const DESCRIPTION = 'Changes are saved to the chat.';

export type InlinePageEdit =
	| { kind: 'chart'; request: StoryBlockEditPayload; view?: ChartEditorView }
	| { kind: 'table'; request: StoryTableFormatEditRequest };

interface InlinePageEditDialogProps {
	chatId: string;
	messageId: string;
	toolCallId: string;
	edit: InlinePageEdit;
	onClose: () => void;
}

/** Edits a block of a page shown in the chat: the page is rebuilt from its changed app.jsx and replaced in its message. */
export function InlinePageEditDialog({ chatId, messageId, toolCallId, edit, onClose }: InlinePageEditDialogProps) {
	const queryClient = useQueryClient();
	const agent = useOptionalAgentActions();
	const getMessages = useAgentMessagesGetter();
	const { sourceQuery } = useSourceQuery(edit.kind === 'chart' ? edit.request.config.query_id : undefined);
	const { mutateAsync, isPending } = useMutation(
		trpc.story.editInlinePageBlock.mutationOptions({
			onSuccess: (output) => {
				agent?.setMessages(withPageOutput(getMessages(), { messageId, toolCallId }, output));
				void queryClient.invalidateQueries({ queryKey: [['chat', 'get']] });
			},
		}),
	);
	const dialog = {
		onSaveChange: (change: StoryKitBlockChange) =>
			mutateAsync({ chatId, messageId, toolCallId, block: edit.request.block, change }),
		isSaving: isPending,
		description: DESCRIPTION,
		onClose,
	};

	return edit.kind === 'chart' ? (
		<KitChartEditDialog payload={edit.request} sourceQuery={sourceQuery} initialView={edit.view} {...dialog} />
	) : (
		<KitTableFormatDialog request={edit.request} {...dialog} />
	);
}

function withPageOutput(
	messages: UIMessage[],
	page: { messageId: string; toolCallId: string },
	output: pageRender.Output,
): UIMessage[] {
	const isPage = (part: UIMessage['parts'][number]): part is UIToolPart<'page_render'> =>
		part.type === 'tool-page_render' && part.toolCallId === page.toolCallId;
	return messages.map((message) =>
		message.id === page.messageId
			? {
					...message,
					parts: message.parts.map((part) => (isPage(part) ? ({ ...part, output } as typeof part) : part)),
				}
			: message,
	);
}
