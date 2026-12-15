import { and, eq, inArray } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import { runSteps, type Steps, write } from '../db/query-steps';

export async function listStoryImageIds(storyId: string, imageIds: string[]): Promise<string[]> {
	if (imageIds.length === 0) {
		return [];
	}
	const rows = await db
		.select({ imageId: s.storyImage.imageId })
		.from(s.storyImage)
		.where(and(eq(s.storyImage.storyId, storyId), inArray(s.storyImage.imageId, imageIds)))
		.execute();
	return rows.map((row) => row.imageId);
}

export async function linkStoryImages(storyId: string, imageIds: string[]): Promise<void> {
	await runSteps(linkStoryImagesSteps(storyId, imageIds));
}

export function* linkStoryImagesSteps(storyId: string, imageIds: string[]): Steps<void> {
	if (imageIds.length === 0) {
		return;
	}
	yield* write((executor) =>
		executor
			.insert(s.storyImage)
			.values(imageIds.map((imageId) => ({ storyId, imageId })))
			.onConflictDoNothing(),
	);
}

export async function getStoryImage(
	storyId: string,
	imageId: string,
): Promise<{ data: string; mediaType: string } | undefined> {
	const [row] = await db
		.select({ data: s.messageImage.data, mediaType: s.messageImage.mediaType })
		.from(s.storyImage)
		.innerJoin(s.messageImage, eq(s.storyImage.imageId, s.messageImage.id))
		.where(and(eq(s.storyImage.storyId, storyId), eq(s.storyImage.imageId, imageId)))
		.execute();
	return row;
}
