import { CornerDownRight } from 'lucide-react';
import { Button } from '../ui/button';
import type { UIToolPart } from '@nao/backend/chat';
import { useSetChatInputCallback } from '@/contexts/set-chat-input-callback';

export const FollowUpSuggestions = ({ toolPart }: { toolPart: UIToolPart<'suggest_follow_ups'> }) => {
	const setPromptCallback = useSetChatInputCallback();

	if (toolPart.state === 'input-streaming' || !toolPart.input?.suggestions.length) {
		return null;
	}

	return (
		<div key={'suggestions'} className='flex flex-col gap-1 stagger-children'>
			<p className='px-3 pb-1 text-sm text-muted-foreground'>
				Pick a suggestion below to keep going, or ask me anything else.
			</p>
			{toolPart.input.suggestions.map((suggestion, index) => (
				<Button
					key={index}
					variant='ghost'
					onClick={() => setPromptCallback.fire(suggestion)}
					className='justify-start gap-2 px-3 py-2 text-left rounded-lg'
				>
					<CornerDownRight className='text-muted-foreground opacity-50' />
					<span className='truncate'>{suggestion}</span>
				</Button>
			))}
		</div>
	);
};
