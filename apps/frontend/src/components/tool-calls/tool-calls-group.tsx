import { useState, useEffect, memo, useMemo } from 'react';
import { ChevronRight } from 'lucide-react';
import { McpToolCallsSubGroup } from './mcp-sub-group';
import { ToolCall } from './index';
import type { ReactNode } from 'react';
import type { GroupablePart } from '@/types/ai';
import { Expandable } from '@/components/ui/expandable';
import NaoLogoAnimated from '@/components/icons/nao-logo-animated';
import { AssistantReasoning } from '@/components/chat-messages/assistant-reasoning';
import { StoryStatus } from '@/components/tool-calls/story-status';
import { useChatView } from '@/contexts/chat-view';
import { ToolGroupProvider } from '@/contexts/tool-group';
import { isReasoningPart, isStoryToolPart } from '@/lib/ai';
import { groupMcpToolCalls } from '@/lib/mcp';
import { cn } from '@/lib/utils';
import { useToolGroupSummaryTitle } from '@/hooks/use-tool-group-summary-title';
import { getToolCallIds, useExpandOnToolCallReveal } from '@/hooks/use-tool-call-reveal';

const LOGO_EXIT_MS = 300;

interface Props {
	parts: GroupablePart[];
	isSettled: boolean;
	settledTitle?: string;
	/** Turns the group into a work row: the logo leads it, and this label precedes the current step while it runs. */
	workingLabel?: string;
	isExpandable?: boolean;
}

export const ToolCallsGroup = memo(({ parts, isSettled, settledTitle, workingLabel, isExpandable = true }: Props) => {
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

	const title = useToolGroupSummaryTitle({ parts, isLoading, isExpanded: isExpanded && isExpandable, settledTitle });
	const groupedParts = useMemo(() => groupMcpToolCalls(parts), [parts]);
	const isWorkRow = workingLabel !== undefined;
	const displayedTitle: ReactNode =
		isLoading && isWorkRow ? <WorkingTitle label={workingLabel} step={title} /> : title;

	if (!isExpandable) {
		return (
			<div className='flex min-w-0 items-center text-sm select-none'>
				{isWorkRow && <LeavingWorkLogo isWorking={isLoading} />}
				<p className={cn('truncate', isLoading && !isWorkRow && 'text-shimmer')}>{displayedTitle}</p>
			</div>
		);
	}

	return (
		<Expandable
			title={displayedTitle}
			expanded={isExpanded}
			onExpandedChange={setIsExpanded}
			isLoading={isLoading && !isWorkRow}
			leadingIcon={isWorkRow ? <WorkRowIcon isWorking={isLoading} isExpanded={isExpanded} /> : undefined}
			triggerClassName={isWorkRow ? 'group/work-row' : undefined}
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
						if (isStoryToolPart(part)) {
							return <StoryStatus key={part.toolCallId} toolPart={part} />;
						}
						return <ToolCall key={part.toolCallId} toolPart={part} />;
					})}
				</div>
			</ToolGroupProvider>
		</Expandable>
	);
});

function WorkingTitle({ label, step }: { label: string; step: string }) {
	return (
		<>
			<span className='tabular-nums'>{label}</span>
			<span className='text-muted-foreground/60'> · </span>
			<span className='text-shimmer'>{step}</span>
		</>
	);
}

/** The logo stands in for the chevron while the work runs; hovering or opening the row brings the chevron back. */
function WorkRowIcon({ isWorking, isExpanded }: { isWorking: boolean; isExpanded: boolean }) {
	const showsLogo = isWorking && !isExpanded;
	return (
		<span
			className={cn(
				'relative flex h-3 items-center transition-[width] duration-300 ease-out',
				isWorking ? 'w-[21px]' : 'w-3',
			)}
		>
			{showsLogo && <WorkLogo className='transition-opacity duration-150 group-hover/work-row:opacity-0' />}
			<ChevronRight
				size={12}
				strokeWidth={3.25}
				className={cn(
					'absolute left-0 transition-[transform,opacity] duration-200',
					isExpanded && 'rotate-90',
					showsLogo && 'opacity-0 group-hover/work-row:opacity-100',
				)}
			/>
		</span>
	);
}

/** A row that cannot open leaves only its title once the work is done: the logo fades and shrinks while the title slides into its place. */
function LeavingWorkLogo({ isWorking }: { isWorking: boolean }) {
	const [isShown, setIsShown] = useState(isWorking);
	if (isWorking && !isShown) {
		setIsShown(true);
	}

	useEffect(() => {
		if (isWorking) {
			return;
		}
		const timer = setTimeout(() => setIsShown(false), LOGO_EXIT_MS);
		return () => clearTimeout(timer);
	}, [isWorking]);

	if (!isShown) {
		return null;
	}
	return (
		<span
			className={cn(
				'flex shrink-0 items-center overflow-hidden transition-[width,margin-right,opacity,transform] duration-300 ease-out',
				isWorking ? 'mr-2 w-[21px] scale-100 opacity-100' : 'mr-0 w-0 scale-50 opacity-0',
			)}
		>
			<WorkLogo />
		</span>
	);
}

function WorkLogo({ className }: { className?: string }) {
	return (
		<NaoLogoAnimated
			width={21}
			height={12}
			durationSeconds={2.2}
			loop
			title=''
			className={cn('shrink-0', className)}
		/>
	);
}
