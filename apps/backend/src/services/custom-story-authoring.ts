import type { DBStory, DBStoryVersion } from '../db/abstractSchema';
import { db, type DBExecutor } from '../db/db';
import * as sharedStoryQueries from '../queries/shared-story.queries';
import type { VersionProvenance } from '../queries/story.queries';
import * as storyQueries from '../queries/story.queries';
import type { StoryFileInput } from '../queries/story-file.queries';
import * as storyFileQueries from '../queries/story-file.queries';
import * as storyFolderQueries from '../queries/story-folder.queries';
import { formatStoryFiles } from '../utils/story-file-format';
import { normalizeStoryFilePath } from '../utils/story-file-path';
import { extractStoryNarratives } from '../utils/story-kit-narratives';
import { queueCustomStoryThumbnail } from './custom-story-thumbnail';
import { buildStoryApp } from './story-app-build';
import { scaffoldCustomStoryFiles } from './story-scaffold';

export type CustomStoryPublishResult =
	| { ok: true; version: number; files: string[] }
	| { ok: false; buildErrors: string[]; files: string[] };

interface StoryOwner {
	userId: string;
	projectId: string;
}

export async function createCustomStoryDraft({
	files: requestedFiles,
	...storyData
}: storyQueries.StoryOwnership & {
	slug: string;
	title: string;
	files: StoryFileInput[];
}): Promise<{ story: DBStory; files: string[] }> {
	const initialFiles = scaffoldCustomStoryFiles(storyData.title, await formatStoryFiles(requestedFiles));
	return db.transaction(async (tx) => {
		const story = await storyQueries.createCustomStory(storyData, tx);
		const files = await storyFileQueries.seedDraftFiles(story.id, initialFiles, tx);
		return { story, files: files.map((file) => file.path) };
	});
}

export function mergeCustomStoryDraftFiles(
	current: StoryFileInput[],
	changes: { files: StoryFileInput[]; deletePaths: string[] },
): StoryFileInput[] {
	const deletePaths = changes.deletePaths.map(normalizeStoryFilePath);
	const byPath = new Map(current.map((file) => [file.path, { path: file.path, content: file.content }]));
	const missing = deletePaths.filter((path) => !byPath.has(path));
	if (missing.length > 0) {
		throw new Error(`Not in the draft: ${missing.join(', ')}. Nothing was changed.`);
	}
	for (const path of deletePaths) {
		byPath.delete(path);
	}
	for (const file of changes.files) {
		const path = normalizeStoryFilePath(file.path);
		byPath.set(path, { path, content: file.content });
	}
	return [...byPath.values()];
}

export async function applyCustomStoryDraftChanges(
	storyId: string,
	changes: { files: StoryFileInput[]; deletePaths: string[] },
): Promise<string[]> {
	const files = await formatStoryFiles(changes.files);
	const deletePaths = changes.deletePaths.map(normalizeStoryFilePath);
	const draft = new Set((await storyFileQueries.listDraftFiles(storyId)).map((file) => file.path));
	const missing = deletePaths.filter((path) => !draft.has(path));
	if (missing.length > 0) {
		throw new Error(`Not in the draft: ${missing.join(', ')}. Nothing was changed.`);
	}

	await db.transaction(async (tx) => {
		for (const path of deletePaths) {
			await storyFileQueries.deleteDraftFile(storyId, path, tx);
		}
		for (const file of files) {
			await storyFileQueries.writeDraftFile(storyId, file, tx);
		}
	});
	return (await storyFileQueries.listDraftFiles(storyId)).map((file) => file.path);
}

export async function publishCustomStoryDraft(
	story: DBStory,
	owner: StoryOwner,
	version: { source: DBStoryVersion['source'] } & VersionProvenance,
): Promise<CustomStoryPublishResult> {
	const draft = await storyFileQueries.listDraftFiles(story.id);
	const build = await buildStoryApp(draft.map((file) => ({ path: file.path, content: file.content })));
	if (!build.ok) {
		return { ok: false, buildErrors: build.errors, files: draft.map((file) => file.path) };
	}
	const previousVersion = await storyQueries.getLatestVersionByStoryId(story.id);

	const published = await db.transaction(async (tx) => {
		if (!storyFileQueries.hasSameFiles(await storyFileQueries.listDraftFiles(story.id, tx), draft)) {
			throw new Error('The draft changed while it was being built. Publish again.');
		}
		const cut = await storyFileQueries.cutVersionFromDraft(
			{ storyId: story.id, action: 'publish', ...version },
			tx,
		);
		await storyFileQueries.setVersionBundle(cut.version.id, build.app, tx);
		if (cut.version.version === 1 && !(await isSharedWithProject(story.id, owner.projectId, tx))) {
			await storyFolderQueries.saveStoryInPrivateRoot(owner.userId, owner.projectId, story.id, tx);
		}
		return cut;
	});
	if (previousVersion) {
		await dropFrozenNarrativesOfEditedSources(story.id, previousVersion.id, draft);
	}
	queueCustomStoryThumbnail(story.id, published.version.id);
	return { ok: true, version: published.version.version, files: published.files.map((file) => file.path) };
}

/** A frozen narrative rewrites the text written in its source, so it only outlives a publish that keeps that text. */
async function dropFrozenNarrativesOfEditedSources(
	storyId: string,
	previousVersionId: string,
	publishedFiles: { path: string; content: string }[],
): Promise<void> {
	const previousSources = extractStoryNarratives(await storyFileQueries.listVersionFiles(previousVersionId));
	const publishedTexts = new Map(extractStoryNarratives(publishedFiles).map(({ id, text }) => [id, text]));
	const unchangedIds = previousSources.filter(({ id, text }) => publishedTexts.get(id) === text).map(({ id }) => id);
	await storyQueries.keepOnlyFrozenStoryNarratives(storyId, unchangedIds);
}

/** A draft filed in Home before its first publish has no folder, only a share with the whole project. */
async function isSharedWithProject(storyId: string, projectId: string, executor: DBExecutor): Promise<boolean> {
	const share = await sharedStoryQueries.getSharedStoryInfo(storyId, projectId, executor);
	return share?.visibility === 'project';
}
