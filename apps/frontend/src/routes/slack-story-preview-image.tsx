import { createFileRoute } from '@tanstack/react-router';

import { SlackStoryPreviewImage } from '@/components/slack-story-preview-image';

export const Route = createFileRoute('/slack-story-preview-image')({
	component: SlackStoryPreviewImage,
});
