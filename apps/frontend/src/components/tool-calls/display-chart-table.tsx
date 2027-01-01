import { sanitizeConditionalFormats } from '@nao/shared/conditional-formatting';
import { useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FilePlus, Pencil } from 'lucide-react';
import { DataTableCard } from '../data-table-card';
import { Button } from '../ui/button';
import { AddChartToStoryMenu } from '../add-to-story-menu';
import { ToolCallWrapper } from './tool-call-wrapper';
import { LazyTableFormatEditDialog } from './lazy-edit-dialogs';
import type { ColumnConditionalFormats } from '@nao/shared/conditional-formatting';
import type { displayChart } from '@nao/shared/tools';
import type { UIMessage, UIToolPart } from '@nao/backend/chat';
import { useAgentMessagesGetter, useAgentRunning, useOptionalAgentActions } from '@/contexts/agent.provider';
import { useChatId } from '@/hooks/use-chat-id';
import { useEditableChatStories } from '@/hooks/use-mentioned-stories';
import { useSourceQuery } from '@/hooks/use-source-query';
import { trpc } from '@/main';

const EMPTY_COLUMNS: string[] = [];
const EMPTY_ROWS: Record<string, unknown>[] = [];

interface DisplayChartTableProps {
	config?: displayChart.TableInput;
	outputError?: string;
	toolCallId: string;
}

export function DisplayChartTable({ config, outputError, toolCallId }: DisplayChartTableProps) {
	const agent = useOptionalAgentActions();
	const isAgentRunning = useAgentRunning();
	const getMessages = useAgentMessagesGetter();
	const chatId = useChatId();
	const queryClient = useQueryClient();
	const [isEditOpen, setIsEditOpen] = useState(false);

	const isEditable = Boolean(agent && !agent.isReadonly && !isAgentRunning);
	const targetStories = useEditableChatStories(isEditable);
	const isPersistingRef = useRef(false);
	const { sourceData, isLoadingRows } = useSourceQuery(config?.query_id);

	const { mutateAsync: updateChart, isPending: isUpdatingChart } = useMutation(
		trpc.chart.updateConfig.mutationOptions({
			onSuccess: () => queryClient.invalidateQueries({ queryKey: [['chat', 'get']] }),
		}),
	);

	const columns = sourceData?.columns ?? EMPTY_COLUMNS;
	const rows = (sourceData?.data as Record<string, unknown>[] | undefined) ?? EMPTY_ROWS;
	const conditionalFormats = useMemo(
		() => sanitizeConditionalFormats(config?.conditional_formats) ?? {},
		[config?.conditional_formats],
	);

	const headerActions = useMemo(
		() =>
			isEditable ? (
				<>
					{targetStories.length > 0 && (
						<AddChartToStoryMenu label='Add table to' toolCallId={toolCallId} stories={targetStories}>
							<Button
								variant='ghost-muted'
								size='icon-xs'
								className='hover:rounded-full hover:bg-accent/70'
								title='Add to story'
							>
								<FilePlus className='size-3 text-muted-foreground/70' />
							</Button>
						</AddChartToStoryMenu>
					)}
					<Button
						variant='ghost-muted'
						size='icon-xs'
						className='hover:rounded-full hover:bg-accent/70'
						onClick={() => setIsEditOpen(true)}
						title='Edit formatting'
					>
						<Pencil className='size-3 text-muted-foreground/70' />
					</Button>
				</>
			) : null,
		[isEditable, targetStories, toolCallId],
	);

	const persistFormats = async (nextFormats: ColumnConditionalFormats) => {
		if (!config || isPersistingRef.current) {
			return;
		}
		isPersistingRef.current = true;
		const previousMessages = getMessages();
		const nextConfig: displayChart.TableInput = { ...config, conditional_formats: nextFormats };
		agent?.setMessages(applyTableConfigToMessages(previousMessages, toolCallId, nextConfig));
		try {
			await updateChart({ toolCallId, config: nextConfig });
		} catch (err) {
			agent?.setMessages(previousMessages);
			throw err;
		} finally {
			isPersistingRef.current = false;
		}
	};

	if (outputError) {
		return (
			<ToolCallWrapper defaultExpanded title='Could not display the table'>
				<div className='p-4 text-red-400 text-sm'>{outputError}</div>
			</ToolCallWrapper>
		);
	}

	if (!config || isLoadingRows) {
		return (
			<div className='my-2 text-foreground/50 text-sm' data-replay-target-id={toolCallId}>
				Loading table...
			</div>
		);
	}

	if (!sourceData?.data || sourceData.data.length === 0) {
		return (
			<div className='my-2 text-foreground/50 text-sm' data-replay-target-id={toolCallId}>
				Could not display the table because the data is missing.
			</div>
		);
	}

	return (
		<div className='my-2' data-replay-target-id={toolCallId}>
			<DataTableCard
				data={rows}
				columns={columns}
				title={config.title}
				chatId={chatId ?? undefined}
				conditionalFormats={conditionalFormats}
				headerActions={headerActions}
				className='-mx-3'
			/>

			{isEditable && isEditOpen && (
				<LazyTableFormatEditDialog
					open={isEditOpen}
					onOpenChange={setIsEditOpen}
					columns={columns}
					data={rows}
					formats={conditionalFormats}
					onSave={persistFormats}
					isSaving={isUpdatingChart}
					description='Apply conditional formatting to columns. Changes are saved to the chat.'
				/>
			)}
		</div>
	);
}

function applyTableConfigToMessages(
	messages: UIMessage[],
	toolCallId: string,
	config: displayChart.TableInput,
): UIMessage[] {
	return messages.map((message) => {
		let changed = false;
		const parts = message.parts.map((part) => {
			if (part.type !== 'tool-display_chart') {
				return part;
			}
			const toolPart = part as UIToolPart<'display_chart'>;
			if (toolPart.toolCallId !== toolCallId) {
				return part;
			}
			changed = true;
			return { ...toolPart, input: config } as typeof part;
		});
		return changed ? { ...message, parts } : message;
	});
}
