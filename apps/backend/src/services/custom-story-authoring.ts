import type { DBStory, DBStoryVersion } from '../db/abstractSchema';
import { call, runStepsInTransaction, type Steps } from '../db/query-steps';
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
import { saveStoryVersionAdditionsSteps, type StoryVersionAdditions } from './story-question';
import { scaffoldCustomStoryFiles } from './story-scaffold';

export type CustomStoryPublishResult =
	| { ok: true; version: number; files: string[]; isUnchanged?: boolean }
	| { ok: false; buildErrors: string[]; files: string[] };

interface DraftChanges {
	files: StoryFileInput[];
	deletePaths: string[];
}

export class CustomStoryDraftChangeError extends Error {}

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
	return runStepsInTransaction(function* () {
		const story = yield* storyQueries.createCustomStorySteps(storyData);
		const files = yield* storyFileQueries.seedDraftFilesSteps(story.id, initialFiles);
		return { story, files: files.map((file) => file.path) };
	});
}

export async function applyCustomStoryDraftChanges(storyId: string, changes: DraftChanges): Promise<string[]> {
	const { files, deletePaths } = await prepareDraftChanges(storyId, changes);
	await runStepsInTransaction(function* () {
		for (const path of deletePaths) {
			yield* storyFileQueries.deleteDraftFileSteps(storyId, path);
		}
		for (const file of files) {
			yield* storyFileQueries.writeDraftFileSteps(storyId, file);
		}
	});
	return (await storyFileQueries.listDraftFiles(storyId)).map((file) => file.path);
}

/** The files a new draft or a draft change would publish, formatted and checked like a real write, without saving them. */
export async function previewCustomStoryFiles(
	storyId: string | null,
	changes: DraftChanges,
): Promise<StoryFileInput[]> {
	if (!storyId) {
		return storyFileQueries.normalizeFileSet(await formatStoryFiles(changes.files));
	}
	const { draft, files, deletePaths } = await prepareDraftChanges(storyId, changes);
	const contentByPath = new Map(draft.map((file) => [file.path, file.content]));
	for (const path of deletePaths) {
		contentByPath.delete(path);
	}
	for (const file of files) {
		contentByPath.set(normalizeStoryFilePath(file.path), file.content);
	}
	return storyFileQueries.normalizeFileSet([...contentByPath].map(([path, content]) => ({ path, content })));
}

/** A draft that holds the files of the latest version cuts no new version, but its additions still join the story. */
export async function publishCustomStoryDraft(
	story: DBStory,
	owner: StoryOwner,
	version: { source: DBStoryVersion['source'] } & VersionProvenance,
	additions: StoryVersionAdditions = {},
): Promise<CustomStoryPublishResult> {
	const draft = await storyFileQueries.listDraftFiles(story.id);
	const previousVersion = await storyQueries.getLatestVersionByStoryId(story.id);
	if (previousVersion && (await isDraftPublishedAs(draft, previousVersion.id))) {
		await runStepsInTransaction(() => saveStoryVersionAdditionsSteps(story.id, additions));
		return { ok: true, version: previousVersion.version, files: draft.map((file) => file.path), isUnchanged: true };
	}
	const build = await buildStoryApp(draft.map((file) => ({ path: file.path, content: file.content })));
	if (!build.ok) {
		return { ok: false, buildErrors: build.errors, files: draft.map((file) => file.path) };
	}

	const published = await runStepsInTransaction(function* () {
		if (!storyFileQueries.hasSameFiles(yield* storyFileQueries.listDraftFilesSteps(story.id), draft)) {
			throw new Error('The draft changed while it was being built. Publish again.');
		}
		yield* saveStoryVersionAdditionsSteps(story.id, additions);
		const cut = yield* storyFileQueries.cutVersionFromDraftSteps({
			storyId: story.id,
			action: 'publish',
			...version,
		});
		yield* storyFileQueries.setVersionBundleSteps(cut.version.id, build.app);
		if (cut.version.version === 1 && !(yield* isSharedWithProject(story.id, owner.projectId))) {
			yield* storyFolderQueries.saveStoryInPrivateRootSteps(owner.userId, owner.projectId, story.id);
		}
		return cut;
	});
	if (previousVersion) {
		await dropFrozenNarrativesOfEditedSources(story.id, previousVersion.id, draft);
	}
	queueCustomStoryThumbnail(story.id, published.version.id);
	return { ok: true, version: published.version.version, files: published.files.map((file) => file.path) };
}

async function prepareDraftChanges(storyId: string, changes: DraftChanges) {
	const files = await formatStoryFiles(changes.files);
	const deletePaths = changes.deletePaths.map(normalizeStoryFilePath);
	const draft = await storyFileQueries.listDraftFiles(storyId);
	const draftPaths = new Set(draft.map((file) => file.path));
	const missing = deletePaths.filter((path) => !draftPaths.has(path));
	if (missing.length > 0) {
		throw new CustomStoryDraftChangeError(`Not in the draft: ${missing.join(', ')}. Nothing was changed.`);
	}
	return { draft, files, deletePaths };
}

async function isDraftPublishedAs(draft: StoryFileInput[], storyVersionId: string): Promise<boolean> {
	return storyFileQueries.hasSameFiles(draft, await storyFileQueries.listVersionFiles(storyVersionId));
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
function* isSharedWithProject(storyId: string, projectId: string): Steps<boolean> {
	const share = yield* call({
		sync: (transaction) => sharedStoryQueries.getSharedStoryInfoSqlite(storyId, projectId, transaction),
		promise: (executor) => sharedStoryQueries.getSharedStoryInfo(storyId, projectId, executor),
	});
	return share?.visibility === 'project';
}
