import { ToolCallWrapper } from './tool-call-wrapper';
import type { ToolCallComponentProps } from '.';
import { useToolCallContext } from '@/contexts/tool-call';

/** The agent's own check of a page before it shows it with `page_render`. */
export const PagePreviewToolCall = ({ toolPart: { output, errorText } }: ToolCallComponentProps<'page_preview'>) => {
	const { isSettled } = useToolCallContext();
	const problems = output
		? [...output.errors, ...(output.preview_unavailable ? [output.preview_unavailable] : [])]
		: errorText
			? [errorText]
			: [];
	const title = !isSettled
		? 'Previewing page...'
		: problems.length > 0
			? `Previewed page · ${problems.length} ${problems.length === 1 ? 'issue' : 'issues'}`
			: 'Previewed page';

	return (
		<ToolCallWrapper title={title}>
			{problems.length > 0 && (
				<pre className='m-0 p-2 text-xs whitespace-pre-wrap text-destructive'>{problems.join('\n')}</pre>
			)}
		</ToolCallWrapper>
	);
};
