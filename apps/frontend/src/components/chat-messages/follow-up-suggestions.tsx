import { useLayoutEffect, useMemo, useRef } from 'react';
import { CornerDownRight } from 'lucide-react';
import { Button } from '../ui/button';
import type { UIToolPart } from '@nao/backend/chat';
import { useSetChatInputCallback } from '@/contexts/set-chat-input-callback';
import { useChatId } from '@/hooks/use-chat-id';
import { cn } from '@/lib/utils';
import { useHighlightedFollowUpIndex, useShowFollowUpSuggestions } from '@/stores/follow-up-suggestions';

export const FollowUpSuggestions = ({ toolPart }: { toolPart: UIToolPart<'suggest_follow_ups'> }) => {
	if (toolPart.state === 'input-streaming' || !toolPart.input?.suggestions.length) {
		return null;
	}

	return <FollowUpSuggestionList suggestions={toolPart.input.suggestions} />;
};

function FollowUpSuggestionList({ suggestions: allSuggestions }: { suggestions: string[] }) {
	const suggestions = useMemo(() => [...new Set(allSuggestions)], [allSuggestions]);
	const setPromptCallback = useSetChatInputCallback();
	const chatId = useChatId();
	const highlightedIndex = useHighlightedFollowUpIndex(chatId);
	const listRef = useRef<HTMLDivElement>(null);
	const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const highlightRef = useRef<HTMLDivElement>(null);
	useShowFollowUpSuggestions(chatId, suggestions);

	useLayoutEffect(() => {
		const list = listRef.current;
		const button = buttonRefs.current[highlightedIndex];
		const highlight = highlightRef.current;
		if (!list || !button || !highlight) {
			return;
		}
		const moveHighlight = () => {
			highlight.style.top = `${button.offsetTop}px`;
			highlight.style.height = `${button.offsetHeight}px`;
		};
		moveHighlight();
		const resizeObserver = new ResizeObserver(moveHighlight);
		resizeObserver.observe(list);
		return () => resizeObserver.disconnect();
	}, [highlightedIndex]);

	return (
		<div className='relative isolate'>
			<div
				ref={highlightRef}
				data-slot='follow-up-highlight'
				aria-hidden
				className={cn(
					'pointer-events-none absolute inset-x-0 -z-10 rounded-lg bg-accent dark:bg-accent/50',
					'transition-[top,height,opacity] duration-200 ease-out',
					highlightedIndex === -1 && 'opacity-0',
				)}
			/>
			<div ref={listRef} className='flex flex-col gap-1 stagger-children'>
				<p className='px-3 pb-1 text-sm text-muted-foreground'>
					Pick a suggestion below to keep going, or ask me anything else.
				</p>
				{suggestions.map((suggestion, index) => (
					<Button
						key={index}
						ref={(button) => {
							buttonRefs.current[index] = button;
						}}
						variant='ghost'
						onClick={() => setPromptCallback.fire(suggestion)}
						aria-current={index === highlightedIndex || undefined}
						className={cn(
							'justify-start gap-2 px-3 py-2 text-left rounded-lg',
							index === highlightedIndex && 'text-accent-foreground',
						)}
					>
						<CornerDownRight className='text-muted-foreground opacity-50' />
						<span className='truncate'>{suggestion}</span>
					</Button>
				))}
			</div>
		</div>
	);
}
