import { MessageCircle } from 'lucide-react';
import type { FormEvent } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import { askHost } from '@/lib/mcp-app-host';

const MAX_REQUEST_LENGTH = 2000;

/**
 * Edits the story by asking the assistant of the conversation, which changes it with nao's tools under the user's
 * approval. Only the story id goes with the request: its title is written by others and must not reach the assistant
 * as the user's words.
 */
export function AskHostToEditButton({ storyId }: { storyId: string }) {
	const [isOpen, setIsOpen] = useState(false);
	const [request, setRequest] = useState('');

	const send = (event: FormEvent) => {
		event.preventDefault();
		const change = request.trim();
		if (!change) {
			return;
		}
		askHost(`Edit the nao story ${storyId}: ${change}`);
		setRequest('');
		setIsOpen(false);
	};

	return (
		<Popover open={isOpen} onOpenChange={setIsOpen}>
			<PopoverTrigger asChild>
				<Button variant='outline' size='sm' className='h-7 gap-1.5 rounded-full text-xs'>
					<MessageCircle className='size-3.5 overflow-visible' strokeWidth={2.25} />
					Edit story
				</Button>
			</PopoverTrigger>
			<PopoverContent align='end' className='w-80'>
				<form className='flex flex-col gap-2' onSubmit={send}>
					<Textarea
						autoFocus
						value={request}
						maxLength={MAX_REQUEST_LENGTH}
						onChange={(event) => setRequest(event.target.value)}
						placeholder='What should change in this story?'
						className='min-h-20 text-sm'
					/>
					<Button type='submit' size='sm' className='self-end' disabled={!request.trim()}>
						Ask in the conversation
					</Button>
				</form>
			</PopoverContent>
		</Popover>
	);
}
