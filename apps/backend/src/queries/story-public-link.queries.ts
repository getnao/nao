import { and, eq, inArray, isNull } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';

export type StoryPublicLinkTarget = { storyId: string; projectId: string };

export async function getStoryPublicLinkToken(storyId: string): Promise<string | null> {
	const [row] = await db
		.select({ token: s.storyPublicLink.token })
		.from(s.storyPublicLink)
		.where(eq(s.storyPublicLink.storyId, storyId))
		.limit(1)
		.execute();
	return row?.token ?? null;
}

/** A story keeps the token it already has, so turning the link on twice never breaks a link already sent. */
export async function createStoryPublicLink(link: {
	storyId: string;
	projectId: string;
	token: string;
	createdByUserId: string;
}): Promise<string | null> {
	await db
		.insert(s.storyPublicLink)
		.values(link)
		.onConflictDoNothing({ target: s.storyPublicLink.storyId })
		.execute();
	return getStoryPublicLinkToken(link.storyId);
}

/** An archived story's link stops opening until the story is restored. */
export async function findStoryPublicLinkTarget(token: string): Promise<StoryPublicLinkTarget | null> {
	const [row] = await db
		.select({ storyId: s.storyPublicLink.storyId, projectId: s.storyPublicLink.projectId })
		.from(s.storyPublicLink)
		.innerJoin(s.story, eq(s.story.id, s.storyPublicLink.storyId))
		.where(and(eq(s.storyPublicLink.token, token), isNull(s.story.archivedAt)))
		.limit(1)
		.execute();
	return row ?? null;
}

export async function listProjectPublicLinkStoryIds(projectId: string): Promise<string[]> {
	const rows = await db
		.select({ storyId: s.storyPublicLink.storyId })
		.from(s.storyPublicLink)
		.where(eq(s.storyPublicLink.projectId, projectId))
		.execute();
	return rows.map((row) => row.storyId);
}

export async function deleteStoryPublicLinks(storyIds: string[]): Promise<void> {
	if (storyIds.length === 0) {
		return;
	}
	await db.delete(s.storyPublicLink).where(inArray(s.storyPublicLink.storyId, storyIds)).execute();
}
