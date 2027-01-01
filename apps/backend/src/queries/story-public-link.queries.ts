import { and, eq, inArray, isNull } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import { rows, runStepsInTransaction, type Steps, write } from '../db/query-steps';

export type StoryPublicLinkTarget = { storyId: string; projectId: string };

export type PublicLinkChangeActor = { userId: string | null; projectId: string };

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
}): Promise<{ token: string; isNew: boolean } | null> {
	const [created] = await db
		.insert(s.storyPublicLink)
		.values(link)
		.onConflictDoNothing({ target: s.storyPublicLink.storyId })
		.returning({ token: s.storyPublicLink.token })
		.execute();
	if (created) {
		return { token: created.token, isNew: true };
	}
	const token = await getStoryPublicLinkToken(link.storyId);
	return token ? { token, isNew: false } : null;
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

export function turnOffStoryPublicLinks(storyIds: string[], actor: PublicLinkChangeActor): Promise<string[]> {
	return runStepsInTransaction(() => turnOffStoryPublicLinksSteps(storyIds, actor));
}

/**
 * Turning a link off deletes it, so the activity log is what keeps who turned it off and when. A story that stops
 * being shared loses its link in the same transaction, with no user when a permission change unshared it.
 */
export function* turnOffStoryPublicLinksSteps(storyIds: string[], actor: PublicLinkChangeActor): Steps<string[]> {
	if (storyIds.length === 0) {
		return [];
	}
	const turnedOff = yield* rows((executor) =>
		executor
			.delete(s.storyPublicLink)
			.where(inArray(s.storyPublicLink.storyId, storyIds))
			.returning({ storyId: s.storyPublicLink.storyId }),
	);
	if (turnedOff.length === 0) {
		return [];
	}
	yield* write((executor) =>
		executor.insert(s.activity).values(
			turnedOff.map(({ storyId }) => ({
				projectId: actor.projectId,
				userId: actor.userId,
				type: 'story.public_link_disabled' as const,
				trigger: actor.userId ? ('manual' as const) : ('system' as const),
				storyId,
			})),
		),
	);
	return turnedOff.map(({ storyId }) => storyId);
}
