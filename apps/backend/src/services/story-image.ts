import { isImageMediaType } from '@nao/shared/attachments';
import { isReadableSource, parseSourceLocation } from '@nao/shared/readable-source';
import type { StoryApp, StoryQueryResult } from '@nao/shared/story-app';
import {
	findClassicStoryImageSources,
	findDirectStoryImageSources,
	findEmbeddableStoryImageSources,
	findMarkdownImageSources,
	findStoryAttachmentIds,
	findStoryImageSources,
	findStoryImageTemplates,
	isHostReadStoryImage,
	isStoryImageFilledFromRows,
	isStoryImageMediaType,
	isStoryImageTemplateBlocked,
	MAX_STORY_IMAGE_BYTES,
	readEmbeddableStoryImages,
	storyAppCode,
	storyAttachmentId,
	storyAttachmentSource,
	storyImageMediaTypeFromPath,
	type StoryImageResult,
} from '@nao/shared/story-image';
import { substituteStoryParameters } from '@nao/shared/story-parameter-template';
import { getStoryParametersFromCode, resolveStoryParameters } from '@nao/shared/story-segments';

import * as imageQueries from '../queries/image.queries';
import * as storyQueries from '../queries/story.queries';
import * as storyImageQueries from '../queries/story-image.queries';
import { buildImageDataUrl, parseImageDataUrl } from '../utils/image';
import { loadImage } from '../utils/sharp';
import { chunk } from '../utils/utils';
import { getReadableSources, READABLE_SOURCES_SETTINGS, readSource, type SourceFile } from './source-reader';

const CONCURRENT_IMAGE_READS = 3;
const MAX_STORY_IMAGE_CHARS_PER_REQUEST = 20 * 1024 * 1024;
const REQUEST_BUDGET_MESSAGE = 'Too many large images were asked for at once.';
const NOT_READABLE_MESSAGE = `nao cannot read this image source. Ask an admin to add it in ${READABLE_SOURCES_SETTINGS}.`;
const NOT_IN_STORY_MESSAGE = 'This attached image is not part of this story.';
const NOT_SHOWN_MESSAGE = 'This story does not show this image.';
const LARGE_IMAGE_BYTES = 512 * 1024;
const MAX_IMAGE_SIDE = 2000;
const JPEG_QUALITY = 85;
const SHRINKABLE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/avif']);

/** nao reads each image with its own credentials and hands it back as a `data:` URL, as the frame reaches no host. */
export async function readStoryImages(
	story: { id: string; projectId: string },
	sources: string[],
): Promise<Record<string, StoryImageResult>> {
	const readableSources = await getReadableSources(story.projectId);
	return readStoryImageBatch(sources, (src) => readStoryImage(story.id, src, readableSources));
}

/** A reader outside the project gets only the images the story's markdown shows, not any file of a readable source. */
export async function readClassicStoryImages(
	story: { id: string; projectId: string; code: string },
	sources: string[],
): Promise<Record<string, StoryImageResult>> {
	const shown = new Set(findClassicStoryImageSources(story.code));
	const readableSources = await getReadableSources(story.projectId);
	return readStoryImageBatch(sources, async (src) =>
		shown.has(src) ? readStoryImage(story.id, src, readableSources) : { error: NOT_SHOWN_MESSAGE },
	);
}

/**
 * Someone outside the project only gets the images the story shows, not every image the project can read. Rows are
 * only loaded when the code alone does not name every image asked for.
 */
export async function readStoryImagesShownByStory(
	story: {
		id: string;
		projectId: string;
		app: StoryApp | null;
		loadQueries: () => Promise<Record<string, StoryQueryResult>>;
	},
	sources: string[],
): Promise<Record<string, StoryImageResult>> {
	const shown = story.app ? await findShownStoryImages(storyAppCode(story.app), story.loadQueries, sources) : [];
	const images = shown.length > 0 ? await readStoryImages(story, shown) : {};
	return Object.fromEntries(sources.map((src) => [src, images[src] ?? { error: NOT_SHOWN_MESSAGE }]));
}

/** The images a printed, emailed or thumbnailed story embeds, since that page cannot ask nao for them. */
export async function readStoryImagesForExport(
	storyId: string,
	app: StoryApp,
	queries: Record<string, StoryQueryResult>,
): Promise<Record<string, string>> {
	const readableSources = await getStoryReadableSources(storyId);
	const isReadable = (src: string) => isReadableSource(src, readableSources);
	const sources = findEmbeddableStoryImageSources(storyAppCode(app), queries, { isWanted: isReadable });
	return readImagesForExport(storyId, sources, readableSources);
}

export async function readClassicStoryImagesForExport(storyId: string, code: string): Promise<Record<string, string>> {
	const sources = findDefaultClassicStoryImageSources(code).filter(isHostReadStoryImage);
	if (sources.length === 0) {
		return {};
	}
	return readImagesForExport(storyId, sources, await getStoryReadableSources(storyId));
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

export async function findBlockedMarkdownImageSources(projectId: string, code: string): Promise<string[]> {
	const sourceImages = findClassicStoryImageSources(code).filter(
		(src) => isHostReadStoryImage(src) && storyAttachmentId(src) === null,
	);
	if (sourceImages.length === 0) {
		return [];
	}
	const readableSources = await getReadableSources(projectId);
	return sourceImages.filter((src) => !isReadableSource(src, readableSources));
}

/**
 * Only images attached in the chat that publishes can join the story, so nobody shows an image from a conversation
 * they cannot read. Without a chat, only the images the story already shows are kept. Returns the images publishing
 * links to the story, and the attachments it cannot link.
 */
export async function findStoryAttachmentsToLink(
	storyId: string | null,
	chatId: string | null,
	files: string[],
): Promise<{ imageIds: string[]; unknownSources: string[] }> {
	const imageIds = findStoryAttachmentIds(files);
	const linked = new Set(storyId ? await storyImageQueries.listStoryImageIds(storyId, imageIds) : []);
	const unlinked = imageIds.filter((imageId) => !linked.has(imageId));
	const fromChat = new Set(chatId ? await imageQueries.listChatImageIds(chatId, unlinked) : []);
	return {
		imageIds: [...fromChat],
		unknownSources: unlinked.filter((imageId) => !fromChat.has(imageId)).map(storyAttachmentSource),
	};
}

/** A copy shows the attached images of the files it copies, and no other image of its source. */
export async function copyStoryAttachments(sourceStoryId: string, copyStoryId: string, files: string[]): Promise<void> {
	const imageIds = await storyImageQueries.listStoryImageIds(sourceStoryId, findStoryAttachmentIds(files));
	await storyImageQueries.linkStoryImages(copyStoryId, imageIds);
}

export function describeBlockedStoryImages(sources: string[]): string {
	return `It shows images from sources nao cannot read in this project (${sources.join(', ')}). Ask the user whether to go on without them; an admin can add them in ${READABLE_SOURCES_SETTINGS}.`;
}

export function describeBlockedStoryImagesToEditor(sources: string[]): string {
	return `This story shows images from sources nao cannot read in this project (${sources.join(', ')}). Remove them, or ask an admin to add them in ${READABLE_SOURCES_SETTINGS}.`;
}

export function describeUnknownStoryAttachments(sources: string[]): string {
	return `It shows attached images that are neither in this conversation nor already in the story (${sources.join(', ')}). Use the attachment:// link written next to an image the user attached here, or ask them to attach the image again.`;
}

export function describeUnknownStoryAttachmentsToEditor(sources: string[]): string {
	return `This story shows attached images that are not part of it (${sources.join(', ')}). Remove them, or add the image from the chat it was attached in.`;
}

/** A downloaded or emailed story renders each parameter with its default. */
function findDefaultClassicStoryImageSources(code: string): string[] {
	const defaults = resolveStoryParameters(getStoryParametersFromCode(code));
	return findMarkdownImageSources(substituteStoryParameters(code, defaults));
}

async function getStoryReadableSources(storyId: string): Promise<string[]> {
	const projectId = await storyQueries.getStoryProjectId(storyId);
	return projectId ? getReadableSources(projectId) : [];
}

function readImagesForExport(
	storyId: string,
	sources: string[],
	readableSources: string[],
): Promise<Record<string, string>> {
	return readEmbeddableStoryImages(sources, (batch) =>
		readStoryImageBatch(batch, (src) => readStoryImage(storyId, src, readableSources)),
	);
}

async function findShownStoryImages(
	code: string[],
	loadQueries: () => Promise<Record<string, StoryQueryResult>>,
	sources: string[],
): Promise<string[]> {
	const requested = new Set(sources);
	const isWanted = (src: string) => requested.has(src);
	const attached = findStoryAttachmentIds(code).map(storyAttachmentSource).filter(isWanted);
	const shownByCode = [...attached, ...findStoryImageSources(code, {}, { isWanted })];
	if (shownByCode.length === requested.size) {
		return shownByCode;
	}
	const queries = await loadQueries();
	const shownByRows = new Set(findStoryImageSources(code, queries, { isWanted }));
	const templates = findStoryImageTemplates(code);
	const computed = [...requested].filter(
		(src) => !shownByRows.has(src) && isStoryImageFilledFromRows(src, templates, queries),
	);
	return [...attached, ...shownByRows, ...computed];
}

/** A few images load at a time and the request stops once its budget is spent, so one call cannot fill the server's memory. */
async function readStoryImageBatch(
	sources: string[],
	readImage: (src: string) => Promise<StoryImageResult>,
): Promise<Record<string, StoryImageResult>> {
	const results: Record<string, StoryImageResult> = {};
	let totalChars = 0;
	for (const group of chunk([...new Set(sources)], CONCURRENT_IMAGE_READS)) {
		const isOverBudget = totalChars >= MAX_STORY_IMAGE_CHARS_PER_REQUEST;
		const groupResults = isOverBudget
			? group.map((): StoryImageResult => ({ error: REQUEST_BUDGET_MESSAGE }))
			: await Promise.all(group.map(readImage));
		for (const [index, src] of group.entries()) {
			const result = groupResults[index];
			totalChars += 'dataUri' in result ? result.dataUri.length : 0;
			results[src] = result;
		}
	}
	return results;
}

async function readStoryImage(storyId: string, src: string, readableSources: string[]): Promise<StoryImageResult> {
	const attachmentId = storyAttachmentId(src);
	const result = attachmentId
		? await readStoryAttachment(storyId, attachmentId)
		: await readSourceImage(src, readableSources);
	return 'dataUri' in result ? { dataUri: await shrinkLargeImage(result.dataUri) } : result;
}

/**
 * Photos are often far larger than a story shows them, so large ones are resized and re-encoded: a story full of
 * them still fits a download or an email. Animations and vector images are kept as they are.
 */
async function shrinkLargeImage(dataUri: string): Promise<string> {
	const image = parseImageDataUrl(dataUri);
	if (!image || image.data.length <= LARGE_IMAGE_BYTES || !SHRINKABLE_MEDIA_TYPES.has(image.mediaType)) {
		return dataUri;
	}
	try {
		const source = await loadImage(image.data);
		const { pages = 1 } = await source.metadata();
		if (pages > 1) {
			return dataUri;
		}
		const { isOpaque } = await source.clone().stats();
		const resized = source
			.rotate()
			.resize({ width: MAX_IMAGE_SIDE, height: MAX_IMAGE_SIDE, fit: 'inside', withoutEnlargement: true });
		const mediaType = isOpaque ? 'image/jpeg' : 'image/png';
		const shrunk = await (
			isOpaque ? resized.jpeg({ quality: JPEG_QUALITY, mozjpeg: true }) : resized.png()
		).toBuffer();
		return shrunk.length < image.data.length ? buildImageDataUrl(mediaType, shrunk.toString('base64')) : dataUri;
	} catch {
		return dataUri;
	}
}

async function readStoryAttachment(storyId: string, imageId: string): Promise<StoryImageResult> {
	const image = await storyImageQueries.getStoryImage(storyId, imageId);
	if (!image || !isImageMediaType(image.mediaType)) {
		return { error: NOT_IN_STORY_MESSAGE };
	}
	return { dataUri: buildImageDataUrl(image.mediaType, image.data) };
}

async function readSourceImage(src: string, readableSources: string[]): Promise<StoryImageResult> {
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
