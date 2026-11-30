import { useState, useEffect, memo, useMemo } from 'react';
import { McpToolCallsSubGroup } from './mcp-sub-group';
import { ToolCall } from './index';
import type { GroupablePart } from '@/types/ai';
import { Expandable } from '@/components/ui/expandable';
import { AssistantReasoning } from '@/components/chat-messages/assistant-reasoning';
import { useChatView } from '@/contexts/chat-view';
import { ToolGroupProvider } from '@/contexts/tool-group';
import { isReasoningPart } from '@/lib/ai';
import { groupMcpToolCalls } from '@/lib/mcp';
import { useToolGroupSummaryTitle } from '@/hooks/use-tool-group-summary-title';
import { getToolCallIds, useExpandOnToolCallReveal } from '@/hooks/use-tool-call-reveal';

interface Props {
	parts: GroupablePart[];
	isSettled: boolean;
	settledTitle?: string;
}

export const ToolCallsGroup = memo(({ parts, isSettled, settledTitle }: Props) => {
	const isLoading = !isSettled;
	const hasError = parts.some((p) => !isReasoningPart(p) && p.state === 'output-error');
	const { expandOnError } = useChatView();
	const [isExpanded, setIsExpanded] = useState(expandOnError && hasError);

	useEffect(() => {
		if (expandOnError && hasError) {
			setIsExpanded(true);
		}
	}, [expandOnError, hasError]);

	useExpandOnToolCallReveal(getToolCallIds(parts), setIsExpanded);

	const title = useToolGroupSummaryTitle({ parts, isLoading, isExpanded, settledTitle });
	const groupedParts = useMemo(() => groupMcpToolCalls(parts), [parts]);

	return (
		<Expandable
			title={title}
			expanded={isExpanded}
			onExpandedChange={setIsExpanded}
			isLoading={isLoading}
			variant='inline'
		>
			<ToolGroupProvider>
				<div className='flex flex-col gap-2'>
					{groupedParts.map((part, index) => {
						if (part.type === 'mcp-sub-group') {
							return <McpToolCallsSubGroup key={part.id} group={part} isSettled={isSettled} />;
						}
						if (isReasoningPart(part)) {
							return (
								<AssistantReasoning
									key={index}
									text={part.text}
									isStreaming={part.state === 'streaming'}
								/>
							);
						}
						return <ToolCall key={part.toolCallId} toolPart={part} />;
					})}
				</div>
			</ToolGroupProvider>
		</Expandable>
	);
});
