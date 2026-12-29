export function SharedStoryUnavailable({ message = 'This link is no longer valid.' }: { message?: string }) {
	return (
		<div className='flex min-h-0 min-w-0 flex-1 items-center justify-center px-4 py-10 text-center text-sm text-muted-foreground'>
			{message}
		</div>
	);
}
