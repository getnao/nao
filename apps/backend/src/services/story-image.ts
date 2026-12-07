import { isReadableSource, parseSourceLocation } from '@nao/shared/readable-source';
import type { StoryApp, StoryQueryResult } from '@nao/shared/story-app';
import {
	findDirectStoryImageSources,
	findStoryImageSources,
	findStoryImageTemplates,
	isStoryImageFilledFromRows,
	isStoryImageMediaType,
	isStoryImageTemplateBlocked,
	MAX_STORY_IMAGE_BYTES,
	readEmbeddableStoryImages,
	storyAppCode,
	storyImageMediaTypeFromPath,
	type StoryImageResult,
} from '@nao/shared/story-image';

import * as storyQueries from '../queries/story.queries';
import { buildImageDataUrl } from '../utils/image';
import { chunk } from '../utils/utils';
import { getReadableSources, READABLE_SOURCES_SETTINGS, readSource, type SourceFile } from './source-reader';

const CONCURRENT_IMAGE_READS = 3;
const MAX_STORY_IMAGE_CHARS_PER_REQUEST = 20 * 1024 * 1024;
const REQUEST_BUDGET_MESSAGE = 'Too many large images were asked for at once.';
const NOT_READABLE_MESSAGE = `nao cannot read this image source. Ask an admin to add it in ${READABLE_SOURCES_SETTINGS}.`;
const NOT_SHOWN_MESSAGE = 'This story does not show this image.';

/** nao reads each image with its own credentials and hands it back as a `data:` URL, as the frame reaches no host. */
export async function readStoryImages(projectId: string, sources: string[]): Promise<Record<string, StoryImageResult>> {
	return readStoryImageBatch(await getReadableSources(projectId), sources);
}

/**
 * Someone outside the project only gets the images the story shows, not every image the project can read. Rows are
 * only loaded when the code alone does not name every image asked for.
 */
export async function readStoryImagesShownByStory(
	projectId: string,
	story: { app: StoryApp | null; loadQueries: () => Promise<Record<string, StoryQueryResult>> },
	sources: string[],
): Promise<Record<string, StoryImageResult>> {
	const shown = story.app ? await findShownStoryImages(storyAppCode(story.app), story.loadQueries, sources) : [];
	const images = shown.length > 0 ? await readStoryImages(projectId, shown) : {};
	return Object.fromEntries(sources.map((src) => [src, images[src] ?? { error: NOT_SHOWN_MESSAGE }]));
}

/** The images a printed, emailed or thumbnailed story embeds, since that page cannot ask nao for them. */
export async function readStoryImagesForExport(
	storyId: string,
	app: StoryApp,
	queries: Record<string, StoryQueryResult>,
): Promise<Record<string, string>> {
	const projectId = await storyQueries.getStoryProjectId(storyId);
	const readableSources = projectId ? await getReadableSources(projectId) : [];
	if (readableSources.length === 0) {
		return {};
	}
	const isReadable = (src: string) => isReadableSource(src, readableSources);
	const sources = findStoryImageSources(storyAppCode(app), queries, { isWanted: isReadable });
	return readEmbeddableStoryImages(sources, (batch) => readStoryImageBatch(readableSources, batch));
}

/** Template links are judged by their fixed start only: filled from every query's rows, they would block on images nobody sees. */
export async function findBlockedStoryImageSources(
	projectId: string,
	files: string[],
	queries: Record<string, StoryQueryResult>,
): Promise<string[]> {
	const readableSources = await getReadableSources(projectId);
	const isBlocked = (src: string) => !isReadableSource(src, readableSources);
	const shown = findDirectStoryImageSources(files).filter(isBlocked);
	const named = findStoryImageSources(files, queries, {
		isWanted: (src) => storyImageMediaTypeFromPath(src) !== null && isBlocked(src),
		fillsTemplates: false,
	});
	const templates = findStoryImageTemplates(files).filter((template) =>
		isStoryImageTemplateBlocked(template, readableSources),
	);
	return [...new Set([...shown, ...named, ...templates])];
}

export function describeBlockedStoryImages(sources: string[]): string {
	return `It shows images from sources nao cannot read in this project (${sources.join(', ')}). Ask the user whether to go on without them; an admin can add them in ${READABLE_SOURCES_SETTINGS}.`;
}

export function describeBlockedStoryImagesToEditor(sources: string[]): string {
	return `This story shows images from sources nao cannot read in this project (${sources.join(', ')}). Remove them, or ask an admin to add them in ${READABLE_SOURCES_SETTINGS}.`;
}

async function findShownStoryImages(
	code: string[],
	loadQueries: () => Promise<Record<string, StoryQueryResult>>,
	sources: string[],
): Promise<string[]> {
	const requested = new Set(sources);
	const isWanted = (src: string) => requested.has(src);
	const shownByCode = findStoryImageSources(code, {}, { isWanted });
	if (shownByCode.length === requested.size) {
		return shownByCode;
	}
	const queries = await loadQueries();
	const shownByRows = new Set(findStoryImageSources(code, queries, { isWanted }));
	const templates = findStoryImageTemplates(code);
	const computed = [...requested].filter(
		(src) => !shownByRows.has(src) && isStoryImageFilledFromRows(src, templates, queries),
	);
	return [...shownByRows, ...computed];
}

/** A few images load at a time and the request stops once its budget is spent, so one call cannot fill the server's memory. */
async function readStoryImageBatch(
	readableSources: string[],
	sources: string[],
): Promise<Record<string, StoryImageResult>> {
	const results: Record<string, StoryImageResult> = {};
	let totalChars = 0;
	for (const group of chunk([...new Set(sources)], CONCURRENT_IMAGE_READS)) {
		const isOverBudget = totalChars >= MAX_STORY_IMAGE_CHARS_PER_REQUEST;
		const groupResults = isOverBudget
			? group.map((): StoryImageResult => ({ error: REQUEST_BUDGET_MESSAGE }))
			: await Promise.all(group.map((src) => readStoryImage(src, readableSources)));
		for (const [index, src] of group.entries()) {
			const result = groupResults[index];
			totalChars += 'dataUri' in result ? result.dataUri.length : 0;
			results[src] = result;
		}
	}
	return results;
}

async function readStoryImage(src: string, readableSources: string[]): Promise<StoryImageResult> {
	const location = parseSourceLocation(src);
	if (!location || !isReadableSource(src, readableSources)) {
		return { error: NOT_READABLE_MESSAGE };
	}
	try {
		const image = await readSource(src, readableSources, { maxBytes: MAX_STORY_IMAGE_BYTES, accept: 'image/*' });
		return { dataUri: toDataUri(image, location.path) };
	} catch (error) {
		return { error: `Could not load the image: ${error instanceof Error ? error.message : String(error)}` };
	}
}

/** Buckets often serve `application/octet-stream`, so the file extension is the fallback for the media type. */
function toDataUri(image: SourceFile, path: string): string {
	const declared = image.contentType?.split(';')[0].trim().toLowerCase();
	const mediaType = declared && isStoryImageMediaType(declared) ? declared : storyImageMediaTypeFromPath(path);
	if (!mediaType) {
		throw new Error('The file is not a supported image.');
	}
	return buildImageDataUrl(mediaType, image.bytes.toString('base64'));
}
