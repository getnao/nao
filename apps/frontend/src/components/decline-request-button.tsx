import { REVIEW_NOTE_MAX_LENGTH } from '@nao/shared/types';
import { X } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export type RequestButtonSize = 'pill' | 'default';

export type DeclineRequestCopy = {
	label: string;
	title: string;
	description: string;
	placeholder: string;
};

const DEFAULT_DECLINE_COPY: DeclineRequestCopy = {
	label: 'Decline',
	title: 'Decline this request?',
	description: 'The requester is told. A note is optional.',
	placeholder: 'Note to the requester',
};

export function getRequestButtonClassName(size: RequestButtonSize): string {
	return size === 'pill' ? 'text-sm' : 'rounded-full px-4';
}

export function DeclineRequestButton({
	disabled,
	size = 'pill',
	iconOnly,
	copy = DEFAULT_DECLINE_COPY,
	onDecline,
}: {
	disabled?: boolean;
	size?: RequestButtonSize;
	iconOnly?: boolean;
	copy?: DeclineRequestCopy;
	onDecline: (note?: string) => void;
}) {
	const [open, setOpen] = useState(false);
	const [note, setNote] = useState('');

	function submit(event: FormEvent) {
		event.preventDefault();
		onDecline(note.trim() || undefined);
		handleOpenChange(false);
	}

	function handleOpenChange(isOpen: boolean) {
		setOpen(isOpen);
		if (!isOpen) {
			setNote('');
		}
	}

	return (
		<>
			{iconOnly ? (
				<SimpleTooltip content={copy.label}>
					<Button
						variant='ghost'
						size='icon-xs'
						aria-label={copy.label}
						className='h-4 font-medium text-muted-foreground hover:bg-transparent hover:text-foreground'
						disabled={disabled}
						onClick={() => setOpen(true)}
					>
						<X />
					</Button>
				</SimpleTooltip>
			) : (
				<Button
					variant='outline'
					size={size}
					className={cn(getRequestButtonClassName(size), 'text-foreground')}
					disabled={disabled}
					onClick={() => setOpen(true)}
				>
					{copy.label}
				</Button>
			)}
			<Dialog open={open} onOpenChange={handleOpenChange}>
				<DialogContent>
					<form onSubmit={submit} className='flex flex-col gap-4'>
						<DialogHeader>
							<DialogTitle>{copy.title}</DialogTitle>
							<DialogDescription>{copy.description}</DialogDescription>
						</DialogHeader>
						<Textarea
							value={note}
							onChange={(event) => setNote(event.target.value)}
							placeholder={copy.placeholder}
							maxLength={REVIEW_NOTE_MAX_LENGTH}
							rows={3}
						/>
						<DialogFooter>
							<Button
								type='button'
								variant='outline'
								className='rounded-full border'
								onClick={() => handleOpenChange(false)}
							>
								Cancel
							</Button>
							<Button type='submit' className='rounded-full'>
								{copy.label}
							</Button>
						</DialogFooter>
					</form>
				</DialogContent>
			</Dialog>
		</>
	);
}
