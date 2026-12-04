import { createFileRoute, Outlet } from '@tanstack/react-router';

import { SharedStoryUnavailable } from '@/components/shared-story-unavailable';

export const Route = createFileRoute('/shared-story')({
	component: SharedStoryLayout,
	notFoundComponent: () => <SharedStoryUnavailable />,
	errorComponent: () => <SharedStoryUnavailable />,
});

function SharedStoryLayout() {
	return (
		<div className='flex h-screen min-h-0 min-w-0 flex-col bg-background text-foreground antialiased'>
			<Outlet />
		</div>
	);
}
