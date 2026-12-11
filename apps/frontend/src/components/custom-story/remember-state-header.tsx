import { HistoryIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';

export function RememberStateHeader({ onRemember }: { onRemember: () => void }) {
	return (
		<div className='flex items-center justify-between gap-3 border-b px-4 py-1.5'>
			<span className='truncate text-xs text-muted-foreground'>
				Viewers start this story from scratch on every visit.
			</span>
			<Button variant='outline' size='sm' className='shrink-0 gap-1.5 rounded-full' onClick={onRemember}>
				<HistoryIcon className='size-3.5' />
				Remember state
			</Button>
		</div>
	);
}

export function rememberStatePrompt(title: string, storySlug: string): string {
	return (
		`Make the custom story "${title}" (id "${storySlug}") remember its state between visits: switch the ` +
		'useState and useReducer calls holding what a viewer would otherwise redo on every visit to useStoryState, ' +
		'or to useSharedStoryState where everyone should see the same value (for a reducer, dispatch with ' +
		'setValue((current) => reducer(current, action))), keep transient UI in useState or useReducer, then publish. ' +
		'If all state held in useState and useReducer only holds transient UI, change no component and instead add ' +
		'"rememberState": false to nao.json, then publish.'
	);
}
