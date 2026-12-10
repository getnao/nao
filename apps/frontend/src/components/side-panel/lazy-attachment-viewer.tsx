import { lazy, Suspense } from 'react';
import type { ComponentProps } from 'react';
import type { AttachmentViewer } from '@/components/side-panel/attachment-viewer';

import { Spinner } from '@/components/ui/spinner';

const AttachmentViewerComponent = lazy(() =>
	import('@/components/side-panel/attachment-viewer').then((module) => ({ default: module.AttachmentViewer })),
);

export type LazyAttachmentViewerProps = ComponentProps<typeof AttachmentViewer>;

export function LazyAttachmentViewer(props: LazyAttachmentViewerProps) {
	return (
		<Suspense
			fallback={
				<div className='flex h-full flex-1 items-center justify-center bg-background'>
					<Spinner />
				</div>
			}
		>
			<AttachmentViewerComponent {...props} />
		</Suspense>
	);
}
