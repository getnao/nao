import { useEffect, useRef } from 'react';

import type { StorySummary } from '@nao/shared/types';

import type { QueryDataMap } from '@/components/story-embeds';
import { StoryThumbnail } from '@/components/story-thumbnail';

type StoryPreviewPayload = {
	title: string;
	summary: StorySummary | null;
	queryData: QueryDataMap | null;
	imageDataUrl: string | null;
};

declare global {
	interface Window {
		__NAO_STORY_PREVIEW__?: StoryPreviewPayload;
	}
}

export function SlackStoryPreviewImage() {
	const preview = window.__NAO_STORY_PREVIEW__;
	const imageRef = useRef<HTMLImageElement>(null);

	useEffect(() => {
		if (!preview) {
			return;
		}

		const markReady = async () => {
			await Promise.all([document.fonts.ready, imageRef.current?.decode() ?? Promise.resolve()]);
			await new Promise<void>((resolve) => {
				requestAnimationFrame(() => {
					requestAnimationFrame(() => resolve());
				});
			});
			document.documentElement.dataset.naoStoryPreviewReady = 'true';
		};
		void markReady();
	}, [preview]);

	if (!preview) {
		return null;
	}

	return (
		<div data-slack-story-preview className='relative h-[200px] w-[400px] overflow-hidden bg-background'>
			{preview.imageDataUrl ? (
				<img
					ref={imageRef}
					src={preview.imageDataUrl}
					alt=''
					className='absolute inset-0 size-full object-cover object-top'
				/>
			) : (
				<div
					className='absolute top-0 left-0 h-[93%] w-[93%] origin-top-left'
					style={{ transform: 'scale(1.075)' }}
				>
					<StoryThumbnail
						summary={preview.summary!}
						queryData={preview.queryData}
						className='absolute inset-0'
					/>
				</div>
			)}

			<div className='pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-background via-background/90 to-transparent' />

			<div className='absolute inset-x-0 bottom-3 text-center'>
				<div className='text-sm font-medium text-foreground'>{preview.title}</div>
				<div className='text-xs text-muted-foreground'>Story preview — open in nao to view the full story</div>
			</div>
		</div>
	);
}
