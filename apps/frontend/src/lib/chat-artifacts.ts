import {
	extractReferenceMentionIds,
	extractSkillMentionNames,
	extractStoryReferenceIds,
	extractStoryReferenceTags,
	getSchemaKeyFromMentionId,
	isTableMentionId,
} from '@nao/shared';
import { isQueryResultPart } from '@nao/shared/execute-sql-parts';
import { getAttachmentRevealTargetId, getMessageDocuments, getMessageImages, isToolUIPart } from './ai';
import { areStoriesEqual, findStories } from './story.utils';
import type { UIMessage, UIMessagePart, UIToolPart } from '@nao/backend/chat';
import type { ChatPanelSection } from '@nao/shared/types';
import type { StorySummary } from './story.utils';

export interface FileArtifact {
	/** The storage path of a document, or the URL of an image sent in a message. */
	path: string;
	filename: string;
	origin: 'uploaded' | 'created';
	kind: 'document' | 'image';
	/** Where the chat shows the file: its attachment in the user's message, or the latest call that saved it. */
	revealTargetId: string;
}

export interface QueryArtifact {
	id: string;
	title?: string;
	columns: string[];
	rowCount: number;
	toolCallId: string;
}

/** A chart, table or map the agent displayed; `kind` is its chart type, or `map`. */
export interface ChartArtifact {
	toolCallId: string;
	title?: string;
	kind: string;
}

/** An existing story of another conversation, handed over by the agent or mentioned by the user. */
export interface MentionedStoryArtifact {
	storyId: string;
	title?: string;
}

/** A table, schema or skill the user mentioned; stories they mention are listed with the stories. */
export interface MentionArtifact {
	id: string;
	kind: 'table' | 'schema' | 'skill';
	label: string;
}

export interface ChatArtifacts {
	stories: StorySummary[];
	/** The stories laid out as a slide deck. */
	slideStoryIds: string[];
	mentionedStories: MentionedStoryArtifact[];
	charts: ChartArtifact[];
	files: FileArtifact[];
	queries: QueryArtifact[];
	mentions: MentionArtifact[];
}

type MessageArtifacts = Omit<ChatArtifacts, 'stories' | 'slideStoryIds'> & {
	storyFileChanges: StoryFileChange[];
	storySlugsById: [id: string, slug: string][];
};

/** What a finished call did to a custom story file: whether it now holds a slide deck, or `null` once deleted. */
interface StoryFileChange {
	/** The story slug, or its id when the call wrote through the `/stories/<id>/` path. */
	storyKey: string;
	path: string;
	isSlides: boolean | null;
}

/** Where the agent saves the user's files; it also writes story files, which the stories section covers. */
const STORAGE_PATH_PREFIX = '/home/';
const STORY_FILE_PATH_REGEX = /^\/stories\/([^/]+)\/(.+)$/;
const SLIDES_TAG = '<Slides';
const IMAGE_NAME = 'image';

const artifactsByMessages = new WeakMap<UIMessage[], ChatArtifacts>();
const artifactsByMessage = new WeakMap<UIMessage, MessageArtifacts>();

/**
 * Everything a conversation produced or received that outlives a single message.
 * Messages carried over from a forked chat are hidden from the thread, so they are left out too.
 */
export function collectChatArtifacts(messages: UIMessage[]): ChatArtifacts {
	const cached = artifactsByMessages.get(messages);
	if (cached) {
		return cached;
	}
	const visibleMessages = messages.filter((message) => !message.isForked);
	const messageArtifacts = visibleMessages.map(getMessageArtifacts);
	const stories = findStories(visibleMessages);
	const artifacts: ChatArtifacts = {
		stories,
		slideStoryIds: findSlideStoryIds(stories, messageArtifacts),
		mentionedStories: mergeMentionedStories(messageArtifacts.flatMap((message) => message.mentionedStories)),
		charts: messageArtifacts.flatMap((message) => message.charts),
		files: numberImages(
			mergeLatestBy(
				messageArtifacts.flatMap((message) => message.files),
				(file) => file.path,
			),
		),
		queries: mergeLatestBy(
			messageArtifacts.flatMap((message) => message.queries),
			(query) => query.id,
		),
		mentions: mergeLatestBy(
			messageArtifacts.flatMap((message) => message.mentions),
			(mention) => `${mention.kind}:${mention.id}`,
		),
	};
	artifactsByMessages.set(messages, artifacts);
	return artifacts;
}

/** The tool call of the latest run of a query, which is the one the conversation shows for it. */
export function findQueryToolCallId(messages: UIMessage[], queryId: string): string | undefined {
	return collectChatArtifacts(messages).queries.find((query) => query.id === queryId)?.toolCallId;
}

/** The latest agent edit of a file, which changes whenever its contents do. */
export function findLatestFileEditId(messages: UIMessage[], path: string): string | undefined {
	let latestEditId: string | undefined;
	for (const message of messages) {
		for (const part of message.parts) {
			if (isToolUIPart(part) && listSavedPaths(part).includes(path)) {
				latestEditId = part.toolCallId;
			}
		}
	}
	return latestEditId;
}

export function labelChart(chart: ChartArtifact): string {
	if (chart.title) {
		return chart.title;
	}
	return chart.kind === 'map' ? 'Untitled map' : chart.kind === 'table' ? 'Untitled table' : 'Untitled chart';
}

export function countChatArtifacts(artifacts: ChatArtifacts, sections: readonly ChatPanelSection[]): number {
	const counts: Record<ChatPanelSection, number> = {
		stories: artifacts.stories.length,
		charts: artifacts.charts.length,
		queries: artifacts.queries.length,
		files: artifacts.files.length,
		mentions: artifacts.mentions.length,
		contextWindow: 0,
		budget: 0,
	};
	return sections.reduce((total, section) => total + counts[section], 0);
}

export function areChatArtifactsEqual(left: ChatArtifacts, right: ChatArtifacts): boolean {
	return (
		left === right ||
		(areStoriesEqual(left.stories, right.stories) &&
			areListsEqual(left.slideStoryIds, right.slideStoryIds, (a, b) => a === b) &&
			areMentionedStoriesEqual(left.mentionedStories, right.mentionedStories) &&
			areListsEqual(left.charts, right.charts, areChartArtifactsEqual) &&
			areListsEqual(left.files, right.files, areFileArtifactsEqual) &&
			areListsEqual(left.queries, right.queries, areQueryArtifactsEqual) &&
			areListsEqual(left.mentions, right.mentions, (a, b) => a.id === b.id && a.kind === b.kind))
	);
}

export function areMentionedStoriesEqual(left: MentionedStoryArtifact[], right: MentionedStoryArtifact[]): boolean {
	return areListsEqual(left, right, (a, b) => a.storyId === b.storyId && a.title === b.title);
}

/** Only the streaming message is new on each chunk, so the others are read once. */
function getMessageArtifacts(message: UIMessage): MessageArtifacts {
	const cached = artifactsByMessage.get(message);
	if (cached) {
		return cached;
	}
	const artifacts: MessageArtifacts = {
		mentionedStories: listMentionedStories(message),
		charts: message.parts.map(toChartArtifact).filter((chart) => chart !== undefined),
		files: message.role === 'user' ? listUploadedFiles(message) : listWrittenFiles(message),
		queries: message.parts.map(toQueryArtifact).filter((query) => query !== undefined),
		mentions: message.role === 'user' ? listMentions(message) : [],
		storyFileChanges: message.parts.flatMap(listStoryFileChanges),
		storySlugsById: message.parts.flatMap(listStorySlugsById),
	};
	artifactsByMessage.set(message, artifacts);
	return artifacts;
}

function listMentionedStories(message: UIMessage): MentionedStoryArtifact[] {
	return message.parts.flatMap((part): MentionedStoryArtifact[] => {
		if (part.type !== 'text') {
			return [];
		}
		return message.role === 'user'
			? extractStoryReferenceIds(part.text).map((storyId) => ({ storyId, title: undefined }))
			: extractStoryReferenceTags(part.text);
	});
}

function listMentions(message: UIMessage): MentionArtifact[] {
	return message.parts.flatMap((part): MentionArtifact[] => {
		if (part.type !== 'text') {
			return [];
		}
		const references = extractReferenceMentionIds(part.text).flatMap(toReferenceMention);
		const skills = extractSkillMentionNames(part.text).map(
			(name): MentionArtifact => ({ id: name, kind: 'skill', label: name }),
		);
		return [...references, ...skills];
	});
}

function toReferenceMention(id: string): MentionArtifact[] {
	const schemaKey = getSchemaKeyFromMentionId(id);
	if (schemaKey) {
		return [{ id, kind: 'schema', label: schemaKey.split('.').pop() ?? schemaKey }];
	}
	return isTableMentionId(id) ? [{ id, kind: 'table', label: id.split('.').pop() ?? id }] : [];
}

function listUploadedFiles(message: UIMessage): FileArtifact[] {
	const images = getMessageImages(message).map(
		({ url, mediaType }, index): FileArtifact => ({
			path: url,
			filename: `${IMAGE_NAME}.${mediaType.split('/')[1]}`,
			origin: 'uploaded',
			kind: 'image',
			revealTargetId: getAttachmentRevealTargetId(message.id, 'image', index),
		}),
	);
	const documents = getMessageDocuments(message).map(
		({ path, filename }, index): FileArtifact => ({
			path,
			filename,
			origin: 'uploaded',
			kind: 'document',
			revealTargetId: getAttachmentRevealTargetId(message.id, 'document', index),
		}),
	);
	return [...images, ...documents];
}

function listWrittenFiles(message: UIMessage): FileArtifact[] {
	return message.parts.filter(isToolUIPart).flatMap((part) =>
		listSavedPaths(part)
			.filter((path) => path.startsWith(STORAGE_PATH_PREFIX))
			.map(
				(path): FileArtifact => ({
					path,
					filename: path.split('/').pop() ?? path,
					origin: 'created',
					kind: 'document',
					revealTargetId: part.toolCallId,
				}),
			),
	);
}

/** Sent images have no name, so they are numbered in the order of the conversation. */
function numberImages(files: FileArtifact[]): FileArtifact[] {
	let imageCount = 0;
	return files.map((file) =>
		file.kind === 'image'
			? { ...file, filename: file.filename.replace(IMAGE_NAME, `${IMAGE_NAME}-${++imageCount}`) }
			: file,
	);
}

/** A story is a deck while one of its files, in its latest state, holds a `<Slides>` element. */
function findSlideStoryIds(stories: StorySummary[], messageArtifacts: MessageArtifacts[]): string[] {
	const slugById = new Map(messageArtifacts.flatMap((message) => message.storySlugsById));
	const slidesByStoryFile = new Map<string, Map<string, boolean>>();
	for (const change of messageArtifacts.flatMap((message) => message.storyFileChanges)) {
		const slug = slugById.get(change.storyKey) ?? change.storyKey;
		const slidesByFile = slidesByStoryFile.get(slug) ?? new Map<string, boolean>();
		if (change.isSlides === null) {
			slidesByFile.delete(change.path);
		} else {
			slidesByFile.set(change.path, change.isSlides);
		}
		slidesByStoryFile.set(slug, slidesByFile);
	}
	return stories
		.filter((story) => [...(slidesByStoryFile.get(story.id)?.values() ?? [])].some(Boolean))
		.map((story) => story.id);
}

function listStoryFileChanges(part: UIMessagePart): StoryFileChange[] {
	if (part.type === 'tool-story') {
		return listStoryCallFileChanges(part);
	}
	if ((part.type !== 'tool-write' && part.type !== 'tool-str_replace') || part.state !== 'output-available') {
		return [];
	}
	const storyFile = parseStoryFilePath(part.input.file_path);
	const isSlides = part.type === 'tool-write' ? isSlidesSource(part.input.content) : isSlidesAfterReplace(part.input);
	return storyFile && isSlides !== undefined ? [{ ...storyFile, isSlides }] : [];
}

function listStoryCallFileChanges(part: UIToolPart<'story'>): StoryFileChange[] {
	const { input, output } = part;
	if (!output?.success) {
		return [];
	}
	if (input?.action === 'create') {
		return (input.files ?? []).flatMap((file) =>
			file?.path ? [{ storyKey: output.id, path: file.path, isSlides: isSlidesSource(file.content) }] : [],
		);
	}
	if (input?.action === 'delete_files') {
		return (input.paths ?? []).flatMap((path) =>
			path ? [{ storyKey: output.id, path: parseStoryFilePath(path)?.path ?? path, isSlides: null }] : [],
		);
	}
	return [];
}

/** Undefined when the replacement neither adds nor removes a deck. */
function isSlidesAfterReplace({ old_string, new_string }: { old_string: string; new_string: string }) {
	if (isSlidesSource(new_string)) {
		return true;
	}
	return isSlidesSource(old_string) ? false : undefined;
}

function parseStoryFilePath(filePath: string): Omit<StoryFileChange, 'isSlides'> | undefined {
	const match = STORY_FILE_PATH_REGEX.exec(filePath);
	return match ? { storyKey: match[1], path: match[2] } : undefined;
}

function listStorySlugsById(part: UIMessagePart): [string, string][] {
	if (part.type !== 'tool-story' || !part.output?.story_id) {
		return [];
	}
	return [[part.output.story_id, part.output.id]];
}

function isSlidesSource(source: string | undefined): boolean {
	return !!source?.includes(SLIDES_TAG);
}

/** The files a finished tool call created or changed. */
function listSavedPaths(part: UIMessagePart): string[] {
	if (part.type === 'tool-write' || part.type === 'tool-str_replace') {
		return part.state === 'output-available' && part.output ? [part.output.path] : [];
	}
	if (part.type === 'tool-execute_sandboxed_code') {
		return part.state === 'output-available' ? (part.output?.saved_files ?? []) : [];
	}
	return [];
}

/** In order of first reference; the agent's title wins over a mention, which has none. */
function mergeMentionedStories(references: MentionedStoryArtifact[]): MentionedStoryArtifact[] {
	const byStoryId = new Map<string, MentionedStoryArtifact>();
	for (const reference of references) {
		byStoryId.set(reference.storyId, {
			...reference,
			title: reference.title ?? byStoryId.get(reference.storyId)?.title,
		});
	}
	return [...byStoryId.values()];
}

/** An artifact seen again, such as a query re-run in place, keeps its position but takes the shape of its latest occurrence. */
function mergeLatestBy<T>(items: T[], getKey: (item: T) => string): T[] {
	const byKey = new Map<string, T>();
	for (const item of items) {
		byKey.set(getKey(item), item);
	}
	return [...byKey.values()];
}

function toQueryArtifact(part: UIMessagePart): QueryArtifact | undefined {
	if (!isQueryResultPart(part) || part.state !== 'output-available' || !part.output) {
		return undefined;
	}
	const input = part.input as { name?: string } | undefined;
	return {
		id: part.output.id,
		title: input?.name,
		columns: part.output.columns,
		rowCount: part.output.row_count,
		toolCallId: part.toolCallId,
	};
}

function toChartArtifact(part: UIMessagePart): ChartArtifact | undefined {
	if (part.type !== 'tool-display_chart' && part.type !== 'tool-display_map') {
		return undefined;
	}
	if (part.state !== 'output-available' || part.output?.error) {
		return undefined;
	}
	return {
		toolCallId: part.toolCallId,
		title: part.input.title,
		kind: part.type === 'tool-display_map' ? 'map' : part.input.chart_type,
	};
}

function areChartArtifactsEqual(left: ChartArtifact, right: ChartArtifact): boolean {
	return left.toolCallId === right.toolCallId && left.title === right.title && left.kind === right.kind;
}

function areFileArtifactsEqual(left: FileArtifact, right: FileArtifact): boolean {
	return (
		left.path === right.path &&
		left.filename === right.filename &&
		left.origin === right.origin &&
		left.revealTargetId === right.revealTargetId
	);
}

function areQueryArtifactsEqual(left: QueryArtifact, right: QueryArtifact): boolean {
	return (
		left.id === right.id &&
		left.title === right.title &&
		left.rowCount === right.rowCount &&
		left.toolCallId === right.toolCallId &&
		areListsEqual(left.columns, right.columns, (a, b) => a === b)
	);
}

function areListsEqual<T>(left: T[], right: T[], isEqual: (a: T, b: T) => boolean): boolean {
	return left.length === right.length && left.every((item, index) => isEqual(item, right[index]));
}
