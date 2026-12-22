import { Pencil } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useRenameStory } from '@/hooks/use-rename-story';

export function StoryRenameMenuItem({ onSelect }: { onSelect: () => void }) {
	return (
		<DropdownMenuItem onSelect={onSelect}>
			<Pencil strokeWidth={2.25} />
			<span>Rename</span>
		</DropdownMenuItem>
	);
}

export function StoryRenameDialog({
	storyId,
	title,
	onClose,
}: {
	storyId: string;
	title: string;
	onClose: () => void;
}) {
	const [draft, setDraft] = useState(title);
	const renameStory = useRenameStory();
	const newTitle = draft.trim();

	function handleOpenChange(open: boolean) {
		if (!open && !renameStory.isPending) {
			onClose();
		}
	}

	function handleSubmit(event: FormEvent) {
		event.preventDefault();
		if (!newTitle || renameStory.isPending) {
			return;
		}
		if (newTitle === title) {
			onClose();
			return;
		}
		renameStory.mutate({ storyId, title: newTitle }, { onSuccess: onClose });
	}

	return (
		<Dialog open onOpenChange={handleOpenChange}>
			<DialogContent className='sm:max-w-sm' aria-describedby={undefined}>
				<DialogHeader>
					<DialogTitle>Rename story</DialogTitle>
				</DialogHeader>
				<form onSubmit={handleSubmit} className='grid gap-4'>
					<Input
						value={draft}
						onChange={(event) => setDraft(event.target.value)}
						maxLength={255}
						aria-label='Story name'
					/>
					{renameStory.error && <p className='text-xs text-destructive'>{renameStory.error.message}</p>}
					<DialogFooter>
						<Button
							type='button'
							variant='ghost'
							className='rounded-full border'
							onClick={onClose}
							disabled={renameStory.isPending}
						>
							Cancel
						</Button>
						<Button
							type='submit'
							variant='primary-gradient'
							className='rounded-full'
							disabled={!newTitle || renameStory.isPending}
						>
							Save
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
