import { STORY_FORMATS } from '@nao/shared/types';
import { z } from 'zod';

import type { UserStoryRow } from '../../queries/story.queries';

export const STORY_ACCESS = ['own', 'shared'] as const;

export type StoryAccess = (typeof STORY_ACCESS)[number];

export const STORY_LIST_ITEM_SCHEMA = z.object({
	id: z.string().describe('Story UUID, to pass to `get_story`.'),
	title: z.string().describe('Story title.'),
	format: z
		.enum(STORY_FORMATS)
		.describe(
			'`classic` is a markdown report; `custom` is an interactive app that only renders in nao (open `url`).',
		),
	access: z
		.enum(STORY_ACCESS)
		.describe('`own` for your stories; `shared` for stories others shared with you, which you can only read.'),
	url: z.url().describe('URL to open the story in the nao UI.'),
	chatUrl: z.url().nullable().describe('Source chat URL, or null for standalone stories.'),
	archived: z.boolean().describe('True if soft-deleted via `archive_story` (still recoverable).'),
	createdAt: z.string().describe('ISO timestamp of creation.'),
	updatedAt: z.string().describe('ISO timestamp of last edit.'),
});

export type StoryListItem = z.infer<typeof STORY_LIST_ITEM_SCHEMA>;

export function toStoryListItem(
	story: UserStoryRow,
	extra: { url: string; chatUrl: string | null; access: StoryAccess },
): StoryListItem {
	return {
		id: story.id,
		title: story.title,
		format: story.format,
		access: extra.access,
		url: extra.url,
		chatUrl: extra.chatUrl,
		archived: story.archivedAt !== null,
		createdAt: story.createdAt.toISOString(),
		updatedAt: story.updatedAt.toISOString(),
	};
}
