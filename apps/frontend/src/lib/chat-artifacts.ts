import { extractStoryReferenceIds, extractStoryReferenceTags } from '@nao/shared';
import { isQueryResultPart } from '@nao/shared/execute-sql-parts';
import { getMessageDocuments, isToolUIPart } from './ai';
import { areStoriesEqual, findStories } from './story.utils';
import type { UIMessage, UIMessagePart } from '@nao/backend/chat';
import type { ChatPanelSection } from '@nao/shared/types';
import type { StorySummary } from './story.utils';

export interface FileArtifact {
	path: string;
	filename: string;
	origin: 'uploaded' | 'created';
}

export interface QueryArtifact {
	id: string;
	title?: string;
	columns: string[];
	rowCount: number;
	toolCallId: string;
}

/** An existing story of another conversation, handed over by the agent or mentioned by the user. */
export interface MentionedStoryArtifact {
	storyId: string;
	title?: string;
}

export interface ChatArtifacts {
	stories: StorySummary[];
	/** The stories laid out as a slide deck. */
	slideStoryIds: string[];
	mentionedStories: MentionedStoryArtifact[];
	files: FileArtifact[];
	queries: QueryArtifact[];
}

type MessageArtifacts = Omit<ChatArtifacts, 'stories' | 'slideStoryIds'> & {
	/** Slugs or ids of the stories whose source holds a slide deck. */
	slideStoryKeys: string[];
	storySlugsById: [id: string, slug: string][];
};

/** Where the agent saves the user's files; it also writes story files, which the stories section covers. */
const STORAGE_PATH_PREFIX = '/home/';
const STORY_FILE_PATH_REGEX = /^\/stories\/([^/]+)\//;
const SLIDES_TAG = '<Slides';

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
		files: mergeLatestBy(
			messageArtifacts.flatMap((message) => message.files),
			(file) => file.path,
		),
		queries: mergeLatestBy(
			messageArtifacts.flatMap((message) => message.queries),
			(query) => query.id,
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

export function countChatArtifacts(artifacts: ChatArtifacts, sections: readonly ChatPanelSection[]): number {
	const counts: Record<ChatPanelSection, number> = {
		stories: artifacts.stories.length,
		queries: artifacts.queries.length,
		files: artifacts.files.length,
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
			areListsEqual(left.files, right.files, areFileArtifactsEqual) &&
			areListsEqual(left.queries, right.queries, areQueryArtifactsEqual))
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
		files: message.role === 'user' ? listUploadedFiles(message) : listWrittenFiles(message),
		queries: message.parts.map(toQueryArtifact).filter((query) => query !== undefined),
		slideStoryKeys: message.parts.flatMap(listSlideStoryKeys),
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

function listUploadedFiles(message: UIMessage): FileArtifact[] {
	return getMessageDocuments(message).map(({ path, filename }) => ({ path, filename, origin: 'uploaded' }));
}

function listWrittenFiles(message: UIMessage): FileArtifact[] {
	return message.parts
		.flatMap(listSavedPaths)
		.filter((path) => path.startsWith(STORAGE_PATH_PREFIX))
		.map((path) => ({ path, filename: path.split('/').pop() ?? path, origin: 'created' }));
}

function findSlideStoryIds(stories: StorySummary[], messageArtifacts: MessageArtifacts[]): string[] {
	const slugById = new Map(messageArtifacts.flatMap((message) => message.storySlugsById));
	const slideSlugs = new Set(
		messageArtifacts.flatMap((message) => message.slideStoryKeys).map((key) => slugById.get(key) ?? key),
	);
	return stories.filter((story) => slideSlugs.has(story.id)).map((story) => story.id);
}

/** A story is a deck once a successful story call or a write to one of its files holds a `<Slides>` element. */
function listSlideStoryKeys(part: UIMessagePart): string[] {
	if (part.type === 'tool-story') {
		const { input, output } = part;
		const sources = [input?.code, output?.code, ...(input?.files ?? []).map((file) => file?.content)];
		return output?.success && sources.some(isSlidesSource) ? [output.id] : [];
	}
	if ((part.type !== 'tool-write' && part.type !== 'tool-str_replace') || part.state !== 'output-available') {
		return [];
	}
	const storyKey = STORY_FILE_PATH_REGEX.exec(part.input.file_path)?.[1];
	const source = part.type === 'tool-write' ? part.input.content : part.input.new_string;
	return storyKey && isSlidesSource(source) ? [storyKey] : [];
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

function areFileArtifactsEqual(left: FileArtifact, right: FileArtifact): boolean {
	return left.path === right.path && left.filename === right.filename && left.origin === right.origin;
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
