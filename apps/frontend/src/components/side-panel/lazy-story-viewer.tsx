import { lazy, Suspense } from 'react';
import type { ComponentProps } from 'react';
import type { StoryViewer } from '@/components/side-panel/story-viewer';

import { Spinner } from '@/components/ui/spinner';

const StoryViewerComponent = lazy(() =>
	import('@/components/side-panel/story-viewer').then((module) => ({ default: module.StoryViewer })),
);

export type LazyStoryViewerProps = ComponentProps<typeof StoryViewer>;

export function LazyStoryViewer(props: LazyStoryViewerProps) {
	return (
		<Suspense
			fallback={
				<div className='flex h-full flex-1 items-center justify-center bg-background'>
					<Spinner />
				</div>
			}
		>
			<StoryViewerComponent {...props} />
		</Suspense>
	);
}
