import { ToolCallWrapper } from './tool-call-wrapper';
import type { ShowInGraphResult } from '@nao/shared/context-editor';
import type { ToolCallComponentProps } from '.';
import { useToolCallContext } from '@/contexts/tool-call';

interface ListGraphNodesOutput {
	nodes: { id: string; name: string; toolCalls: number }[];
	totalCount: number;
}

export const ListGraphNodesToolCall = ({ toolPart }: ToolCallComponentProps) => {
	const { isSettled } = useToolCallContext();
	const output = toolPart.output as ListGraphNodesOutput | undefined;
	return (
		<ToolCallWrapper
			title={isSettled ? 'Looked at the context graph' : 'Looking at the context graph...'}
			badge={output && `${output.totalCount}`}
		>
			{output && output.nodes.length > 0 && (
				<ul className='flex flex-col gap-1 p-3 text-xs'>
					{output.nodes.map((node) => (
						<li key={node.id} className='flex gap-2'>
							<span className='min-w-0 flex-1 truncate'>{node.name}</span>
							<span className='text-muted-foreground tabular-nums'>{node.toolCalls}</span>
						</li>
					))}
				</ul>
			)}
		</ToolCallWrapper>
	);
};

export const GetGraphNodeToolCall = ({ toolPart }: ToolCallComponentProps) => {
	const { isSettled } = useToolCallContext();
	const name = (toolPart.output as { name?: string } | undefined)?.name;
	if (!isSettled) {
		return <ToolCallWrapper title='Reading the graph...' />;
	}
	return <ToolCallWrapper title={name ? `Read the links of ${name}` : 'Could not find the node'} />;
};

export const ShowInGraphToolCall = ({ toolPart }: ToolCallComponentProps) => {
	const { isSettled } = useToolCallContext();
	const output = toolPart.output as ShowInGraphResult | undefined;
	if (!isSettled || !output) {
		return <ToolCallWrapper title={isSettled ? 'Could not show the graph' : 'Showing in the graph...'} />;
	}
	const { highlightedIds, caption } = output.change;
	return (
		<ToolCallWrapper
			title={caption ?? 'Showed in the graph'}
			badge={highlightedIds.length > 0 ? `${highlightedIds.length}` : undefined}
		>
			{output.notFound.length > 0 && (
				<p className='p-3 text-xs text-muted-foreground'>Not in the graph: {output.notFound.join(', ')}</p>
			)}
		</ToolCallWrapper>
	);
};
