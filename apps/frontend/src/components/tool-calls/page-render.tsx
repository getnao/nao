import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BookmarkPlus, Maximize2 } from 'lucide-react';
import { useState } from 'react';
import { ToolCallWrapper } from './tool-call-wrapper';
import { VisualizationSkeleton } from './visualization-skeleton';
import type { StoryApp } from '@nao/shared/story-app';
import type { ToolCallComponentProps } from '.';
import type { InlinePageEdit } from '@/components/inline-page-edit-dialog';
import { InlinePageEditDialog } from '@/components/inline-page-edit-dialog';
import { InlinePageFrame } from '@/components/inline-page-frame';
import { SidePanelHeader } from '@/components/side-panel/side-panel-header';
import { StoryViewer } from '@/components/side-panel/story-viewer';
import { Button } from '@/components/ui/button';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { useAgentRunning, useOptionalAgentActions } from '@/contexts/agent.provider';
import { useAssistantMessage } from '@/contexts/assistant-message';
import { useSidePanel } from '@/contexts/side-panel';
import { useToolCallContext } from '@/contexts/tool-call';
import { useChatId } from '@/hooks/use-chat-id';
import { invalidateStoriesCaches } from '@/lib/stories-cache';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

const PAGE_ACTION_CLASS = 'rounded-full hover:bg-accent/70';
const PAGE_ACTION_ICON_CLASS = 'size-3 text-muted-foreground/70';

/** A page the agent shows in the conversation; it expands into the side panel and can be kept as a story. */
export const PageRenderToolCall = ({ toolPart }: ToolCallComponentProps<'page_render'>) => {
	const sidePanel = useSidePanel();
	const { isSettled } = useToolCallContext();
	const { messageId } = useAssistantMessage();
	const conversationChatId = useChatId();
	const agent = useOptionalAgentActions();
	const isAgentRunning = useAgentRunning();
	const [edit, setEdit] = useState<InlinePageEdit | null>(null);
	const chatId = conversationChatId ?? sidePanel.chatId;
	const title = toolPart.input?.title ?? 'Page';
	const { app, code, heights } = toolPart.output ?? {};
	const errors = toolPart.output?.errors ?? (toolPart.errorText ? [toolPart.errorText] : []);

	if (errors.length > 0) {
		return (
			<ToolCallWrapper title='Page not shown'>
				<pre className='m-0 p-2 text-xs whitespace-pre-wrap text-destructive'>{errors.join('\n')}</pre>
			</ToolCallWrapper>
		);
	}
	if (!app || !chatId) {
		return isSettled ? null : <VisualizationSkeleton label='Rendering page' revealTargetId={toolPart.toolCallId} />;
	}

	const expand = () => sidePanel.open(<InlinePagePanel app={app} chatId={chatId} title={title} />);
	const isEditable = Boolean(
		code && messageId && conversationChatId && agent && !agent.isReadonly && !isAgentRunning,
	);
	const canSave = Boolean(code && conversationChatId && !sidePanel.isReadonlyMode);

	return (
		<div className='group/page relative -mx-3 my-2' data-replay-target-id={toolPart.toolCallId}>
			<div className='absolute right-3 bottom-full z-10 flex gap-1 rounded-full bg-background opacity-0 transition-opacity duration-150 group-hover/page:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100'>
				{canSave && <SaveAsStoryButton chatId={chatId} title={title} code={code!} />}
				<SimpleTooltip content='Open in side panel'>
					<Button
						variant='ghost-muted'
						size='icon-xs'
						className={PAGE_ACTION_CLASS}
						aria-label='Open in side panel'
						onClick={expand}
					>
						<Maximize2 className={PAGE_ACTION_ICON_CLASS} strokeWidth={2.25} />
					</Button>
				</SimpleTooltip>
			</div>
			<InlinePageFrame
				app={app}
				chatId={chatId}
				title={title}
				heights={heights}
				fitContent
				onEdit={isEditable ? setEdit : undefined}
			/>
			{isEditable && messageId && edit && (
				<InlinePageEditDialog
					chatId={chatId}
					messageId={messageId}
					toolCallId={toolPart.toolCallId}
					edit={edit}
					onClose={() => setEdit(null)}
				/>
			)}
		</div>
	);
};

/** Publishes the page's own app.jsx as a custom story of the chat, then opens it like any story. */
function SaveAsStoryButton({ chatId, title, code }: { chatId: string; title: string; code: string }) {
	const sidePanel = useSidePanel();
	const queryClient = useQueryClient();
	const save = useMutation(
		trpc.story.saveInlinePage.mutationOptions({
			onSuccess: ({ storySlug }) => {
				invalidateStoriesCaches(queryClient);
				void queryClient.invalidateQueries({ queryKey: trpc.story.listStories.queryKey() });
				sidePanel.open(<StoryViewer chatId={chatId} storySlug={storySlug} isReadonlyMode={false} />, {
					slug: storySlug,
					chatId,
				});
			},
		}),
	);

	return (
		<SimpleTooltip content={save.error?.message ?? 'Save as story'}>
			<Button
				variant='ghost-muted'
				size='icon-xs'
				aria-label='Save as story'
				disabled={save.isPending}
				className={PAGE_ACTION_CLASS}
				onClick={() => save.mutate({ chatId, title, code })}
			>
				<BookmarkPlus
					className={cn(PAGE_ACTION_ICON_CLASS, save.isError && 'text-destructive')}
					strokeWidth={2.25}
				/>
			</Button>
		</SimpleTooltip>
	);
}

function InlinePagePanel({ app, chatId, title }: { app: StoryApp; chatId: string; title: string }) {
	return (
		<div className='flex h-full min-h-0 flex-col bg-background'>
			<SidePanelHeader title={title} />
			<div className='flex min-h-0 flex-1 flex-col px-1 py-4'>
				<InlinePageFrame app={app} chatId={chatId} title={title} />
			</div>
		</div>
	);
}
