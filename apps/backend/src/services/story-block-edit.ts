import { buildStoryChartBlock, buildStoryTableBlock } from '@nao/shared';
import { isBuiltinChartType } from '@nao/shared/chart-types';
import { sanitizeConditionalFormats } from '@nao/shared/conditional-formatting';
import {
	isHtmlStoryEntry,
	type StoryApp,
	type StoryKitBlockChange,
	type StoryKitBlockRef,
} from '@nao/shared/story-app';
import { storyAttachmentSource } from '@nao/shared/story-image';
import { kitBlockFromConfig } from '@nao/shared/story-kit-block';
import { appendBlockToStoryCode } from '@nao/shared/story-tabs';
import { displayChart } from '@nao/shared/tools';

import type { DBStory, DBStoryVersion } from '../db/abstractSchema';
import { runStepsInTransaction, type Steps } from '../db/query-steps';
import * as chartImageQueries from '../queries/chart-image';
import * as chatQueries from '../queries/chat.queries';
import * as executeSqlQueries from '../queries/execute-sql.queries';
import * as imageQueries from '../queries/image.queries';
import * as storyQueries from '../queries/story.queries';
import type { StoryFileInput } from '../queries/story-file.queries';
import * as storyFileQueries from '../queries/story-file.queries';
import * as storyImageQueries from '../queries/story-image.queries';
import { formatStoryFile } from '../utils/story-file-format';
import { isViewableStoryFile, normalizeStoryFilePath } from '../utils/story-file-path';
import {
	appendKitBlock,
	applyKitBlockChange,
	findLayoutFile,
	matchesKitBlock,
	parseKitSource,
	type StoryKitAppendedBlock,
} from '../utils/story-kit-jsx';
import { extractCustomStoryQueryIds } from '../utils/story-query-data';
import { storyHasLocalState, storyUsesState } from '../utils/story-state-usage';
import { CustomStoryNotFoundError, getStoredCustomStoryQueryDataByStoryId } from './custom-story';
import { assertWriterAddsNoChatQueries, assertWriterAddsNoMarkdownChatQueries } from './custom-story-query-access';
import { queueCustomStoryThumbnail } from './custom-story-thumbnail';
import { buildStoryApp, resolveStoryEntry } from './story-app-build';
import {
	describeBlockedStoryImagesToEditor,
	describeUnknownStoryAttachmentsToEditor,
	findBlockedStoryImageSources,
	findStoryAttachmentsToLink,
} from './story-image';
import { buildStoryChatQueryCopy } from './story-question';

/** A custom story found in its chat by its slug, or outside any chat by its id. */
type CustomStoryLocator = { chatId: string; storySlug: string } | { storyId: string };

type StoryBlockEditInput = CustomStoryLocator & {
	authorId: string;
	fromMcpApp?: boolean;
	versionNumber: number;
	block: StoryKitBlockRef;
	change: StoryKitBlockChange;
};

interface StoryBlockAppendInput {
	chatId: string;
	authorId: string;
	storySlug: string;
	versionNumber: number;
	block: StoryKitBlockRef;
}

interface ClassicBlockAppendInput {
	chatId: string;
	authorId: string;
	storySlug: string;
	tabIndex?: number;
}

interface StoryImageAppendInput extends ClassicBlockAppendInput {
	sourceChatId: string;
	imageId: string;
}

interface StoryChartAppendInput extends ClassicBlockAppendInput {
	sourceChatId: string;
	toolCallId: string;
}

interface StoryVersionRestoreInput {
	chatId: string;
	authorId: string;
	storySlug: string;
	versionNumber: number;
	restoreVersionNumber: number;
}

interface StoryFilesSaveInput {
	chatId: string;
	authorId: string;
	storySlug: string;
	versionNumber: number;
	files: StoryFileInput[];
}

type StoryFilesSaveResult = { success: true; version: number } | { success: false; buildErrors: string[] };

export type StoryFilesPreviewResult =
	| {
			success: true;
			app: StoryApp;
			styles: { path: string; content: string }[];
			usesState: boolean;
			hasLocalState: boolean;
	  }
	| { success: false; buildErrors: string[] };

type EditorInput = Pick<StoryBlockEditInput, 'authorId' | 'versionNumber'>;

/** What joins the story with its new version, in the same transaction. */
interface StoryVersionAdditions {
	imageIds?: string[];
	queryCopy?: chatQueries.UpsertedMessage | null;
}

export class StoryBlockEditError extends Error {}

const SCRIPT_FILE = /\.(jsx?|tsx?)$/i;
const NEWER_VERSION_MESSAGE = 'The story has a newer version. Reload it and edit again.';
const AGENT_CHANGES_MESSAGE = 'The agent has unpublished changes to this story. Edit it once they are published.';
const ARCHIVED_MESSAGE = 'This story is archived. Unarchive it to edit it.';
const IMAGE_NOT_IN_CHAT_MESSAGE = 'This image is not part of this conversation.';
const ATTACHED_IMAGE_ALT = 'Image attached in the conversation';
const CHART_NOT_IN_CHAT_MESSAGE = 'This chart is not part of this conversation.';
const CUSTOM_CHART_IN_CLASSIC_STORY_MESSAGE = 'Custom charts can only be added to custom stories.';
const CHART_QUERY_NOT_COPYABLE_MESSAGE = 'The data of this chart cannot be added to a story of another conversation.';

export async function editCustomStoryBlock(input: StoryBlockEditInput): Promise<{ version: number }> {
	const story = await getEditableCustomStory(input);
	const draft = await loadDraftMatchingLatestVersion(story.id, input.versionNumber);

	const edit = await changeBlock(draft, input.block, input.change);
	const files = draft.map((file) => (file.path === edit.path ? edit : file));
	await assertWriterAddsNoChatQueries(story, input.authorId, files, { fromMcpApp: input.fromMcpApp });

	const build = await buildStoryApp(files);
	if (!build.ok) {
		throw new StoryBlockEditError(`This edit would break the story: ${build.errors[0]}`);
	}

	const version = await publishFileEdits(story.id, input, draft, [edit], build.app);
	return { version: version.version };
}

/** The file that writes a block, with the change applied to it. */
export async function changeBlock(
	files: StoryFileInput[],
	block: StoryKitBlockRef,
	change: StoryKitBlockChange,
): Promise<StoryFileInput> {
	const { file, kitSource, element } = locateBlock(files, block);
	const content = applyKitBlockChange(file.content, kitSource, element, change);
	return { path: file.path, content: await formatStoryFile(file.path, content) };
}

export function appendCustomStoryBlock(input: StoryBlockAppendInput): Promise<{ version: number }> {
	return appendBlock(input);
}

export async function appendCustomStoryImage(input: StoryImageAppendInput): Promise<{ version: number }> {
	const imageId = await findSourceChatImage(input);
	const latest = await storyQueries.getLatestVersionByChatAndSlug(input.chatId, input.storySlug);
	if (!latest) {
		throw new CustomStoryNotFoundError();
	}
	const block = {
		component: 'Image' as const,
		props: { src: storyAttachmentSource(imageId), alt: ATTACHED_IMAGE_ALT },
	};
	return appendBlock({ ...input, versionNumber: latest.version, block }, { imageIds: [imageId] });
}

/** Checked before a standalone story gets its chat, so a refused image leaves the story as it was. */
export async function assertChatImageCanJoinStory(
	story: Pick<DBStory, 'archivedAt'>,
	input: Pick<StoryImageAppendInput, 'sourceChatId' | 'imageId'>,
): Promise<void> {
	if (story.archivedAt) {
		throw new StoryBlockEditError(ARCHIVED_MESSAGE);
	}
	await findSourceChatImage(input);
}

/** The image goes at the end of the story, in its last tab when it has tabs, as the markdown a classic story reads. */
export async function appendClassicStoryImage(
	input: StoryImageAppendInput,
): Promise<{ version: number; tabIndex: number }> {
	const imageId = await findSourceChatImage(input);
	const image = `![${ATTACHED_IMAGE_ALT}](${storyAttachmentSource(imageId)})`;
	return appendClassicBlock(input, image, { imageIds: [imageId] });
}

/** Checked before a standalone story gets its chat, so a refused chart leaves the story as it was. */
export async function findChartThatCanJoinStory(
	story: Pick<DBStory, 'chatId' | 'archivedAt' | 'format'>,
	input: Pick<StoryChartAppendInput, 'sourceChatId' | 'toolCallId'>,
): Promise<displayChart.Input> {
	if (story.archivedAt) {
		throw new StoryBlockEditError(ARCHIVED_MESSAGE);
	}
	const chart = await chartImageQueries.getDisplayConfigInChat(input.sourceChatId, input.toolCallId);
	if (!chart) {
		throw new StoryBlockEditError(CHART_NOT_IN_CHAT_MESSAGE);
	}
	if (story.format !== 'custom' && displayChart.isChartInput(chart) && !isBuiltinChartType(chart.chart_type)) {
		throw new StoryBlockEditError(CUSTOM_CHART_IN_CLASSIC_STORY_MESSAGE);
	}
	if (story.chatId !== input.sourceChatId) {
		await assertChartQueryCanBeCopied(input.sourceChatId, chart.query_id);
	}
	return chart;
}

/**
 * A story reads the queries of its own chat, so a chart added from another chat brings its query along, saved with
 * the new version: the story never shows the chart without its data.
 */
export async function appendChatChart(input: StoryChartAppendInput): Promise<{ version: number; tabIndex?: number }> {
	const latest = await storyQueries.getLatestVersionByChatAndSlug(input.chatId, input.storySlug);
	if (!latest) {
		throw new CustomStoryNotFoundError();
	}
	const chart = await findChartThatCanJoinStory(latest, input);
	const queryCopy =
		input.sourceChatId === input.chatId
			? null
			: await buildStoryChatQueryCopy(
					{ chatId: input.sourceChatId, queryResults: new Map() },
					input.chatId,
					new Set([chart.query_id]),
				);
	return latest.format === 'custom'
		? appendBlock({ ...input, versionNumber: latest.version, block: toKitBlock(chart) }, { queryCopy })
		: appendClassicBlock(input, toClassicBlock(chart), { queryCopy });
}

export async function saveCustomStoryFiles(input: StoryFilesSaveInput): Promise<StoryFilesSaveResult> {
	const prepared = await prepareEditedCustomStoryFiles(input);
	if (!prepared.ok) {
		return { success: false, buildErrors: prepared.buildErrors };
	}

	const version = await publishFileEdits(
		prepared.storyId,
		input,
		prepared.draft,
		prepared.changedFiles,
		prepared.app,
	);
	return { success: true, version: version.version };
}

/** Builds the unsaved files as they would publish, without writing the draft or cutting a version. */
export async function previewCustomStoryFiles(input: StoryFilesSaveInput): Promise<StoryFilesPreviewResult> {
	const prepared = await prepareEditedCustomStoryFiles(input);
	if (!prepared.ok) {
		return { success: false, buildErrors: prepared.buildErrors };
	}

	return {
		success: true,
		app: prepared.app,
		styles: prepared.files
			.filter((file) => file.path.toLowerCase().endsWith('.css'))
			.map((file) => ({ path: file.path, content: file.content })),
		usesState: storyUsesState(prepared.files),
		hasLocalState: storyHasLocalState(prepared.files),
	};
}

async function prepareEditedCustomStoryFiles(input: StoryFilesSaveInput) {
	const story = await getEditableCustomStory(input);
	const draft = await loadDraftMatchingLatestVersion(story.id, input.versionNumber);
	const edits = await normalizeFileEdits(draft, input.files);
	if (edits.size === 0) {
		throw new StoryBlockEditError('Nothing changed.');
	}
	const files = draft.map((file) => ({ path: file.path, content: edits.get(file.path) ?? file.content }));
	await assertWriterAddsNoChatQueries(story, input.authorId, files);
	await assertStoryImagesAllowed(story.id, files);

	const build = await buildStoryApp(files);
	if (!build.ok) {
		return { ok: false as const, buildErrors: build.errors };
	}

	return {
		ok: true as const,
		storyId: story.id,
		draft,
		files,
		changedFiles: [...edits].map(([path, content]) => ({ path, content })),
		app: build.app,
	};
}

/** Restoring re-publishes an older version's files and bundle as the new latest version. */
export async function restoreCustomStoryVersion(input: StoryVersionRestoreInput): Promise<{ version: number }> {
	const story = await getEditableCustomStory(input);
	const draft = await loadDraftMatchingLatestVersion(story.id, input.versionNumber);
	const restored = await storyQueries.getVersionByNumber(input.chatId, input.storySlug, input.restoreVersionNumber);
	if (!restored) {
		throw new CustomStoryNotFoundError();
	}
	const [files, bundle] = await Promise.all([
		storyFileQueries.listVersionFiles(restored.id),
		storyFileQueries.getVersionBundle(restored.id),
	]);
	const restoredApp = storyFileQueries.storyAppOfBundle(bundle);
	if (!restoredApp) {
		throw new StoryBlockEditError('This version did not build, so it cannot be restored.');
	}

	const version = await commitEdit(story.id, function* () {
		if (!storyFileQueries.hasSameFiles(yield* storyFileQueries.listDraftFilesSteps(story.id), draft)) {
			throw new StoryBlockEditError(AGENT_CHANGES_MESSAGE);
		}
		yield* storyFileQueries.replaceDraftFilesSteps(
			story.id,
			files.map((file) => ({ path: file.path, content: file.content })),
		);
		const cut = yield* storyFileQueries.cutVersionFromDraftSteps({
			storyId: story.id,
			action: 'update',
			source: 'user',
			origin: 'editor',
			authorId: input.authorId,
			sourceChatId: null,
			versionNumber: input.versionNumber + 1,
		});
		yield* storyFileQueries.setVersionBundleSteps(cut.version.id, restoredApp);
		return cut.version;
	});
	return { version: version.version };
}

async function appendBlock(
	input: Omit<StoryBlockAppendInput, 'block'> & { block: StoryKitAppendedBlock },
	additions: StoryVersionAdditions = {},
): Promise<{ version: number }> {
	const story = await getEditableCustomStory(input);
	const draft = await loadDraftMatchingLatestVersion(story.id, input.versionNumber);
	const layout = findLayoutFile(draft, findEntryFile(draft));
	const content = await formatStoryFile(layout.path, appendKitBlock(layout.path, layout.content, input.block));
	const files = draft.map((file) => (file.path === layout.path ? { path: file.path, content } : file));
	await assertWriterAddsNoChatQueries(story, input.authorId, files);

	const build = await buildStoryApp(files);
	if (!build.ok) {
		throw new StoryBlockEditError(`Adding this block would break the story: ${build.errors[0]}`);
	}

	const edit = { path: layout.path, content };
	const version = await publishFileEdits(story.id, input, draft, [edit], build.app, additions);
	return { version: version.version };
}

/** A block lands in the tab the editor is looking at, or else at the end of the story, in its last tab when it has tabs. */
async function appendClassicBlock(
	input: ClassicBlockAppendInput,
	block: string,
	additions: StoryVersionAdditions = {},
): Promise<{ version: number; tabIndex: number }> {
	const latest = await storyQueries.getLatestVersionByChatAndSlug(input.chatId, input.storySlug);
	if (!latest || latest.format === 'custom') {
		throw new CustomStoryNotFoundError();
	}
	if (latest.archivedAt) {
		throw new StoryBlockEditError(ARCHIVED_MESSAGE);
	}
	const { code, tabIndex } = appendBlockToStoryCode(latest.code, block, {
		usingVisibleStory: input.tabIndex !== undefined,
		activeTabIndex: input.tabIndex ?? 0,
	});
	await assertWriterAddsNoMarkdownChatQueries(input.chatId, input.storySlug, input.authorId, code);
	try {
		const version = await runStepsInTransaction(function* () {
			const saved = yield* storyQueries.createStoryVersionSteps({
				chatId: input.chatId,
				slug: input.storySlug,
				title: latest.title,
				code,
				action: 'update',
				source: 'user',
				basedOnVersion: latest.version,
				origin: 'editor',
				authorId: input.authorId,
				sourceChatId: null,
			});
			yield* saveVersionAdditionsSteps(saved.storyId, additions);
			return saved;
		});
		return { version: version.version, tabIndex };
	} catch (error) {
		if (error instanceof storyQueries.StoryVersionConflictError) {
			throw new StoryBlockEditError(NEWER_VERSION_MESSAGE);
		}
		throw error;
	}
}

function toClassicBlock(chart: displayChart.Input): string {
	return displayChart.isTableInput(chart) ? buildStoryTableBlock(chart) : buildStoryChartBlock(chart);
}

function toKitBlock(chart: displayChart.Input): StoryKitBlockRef {
	if (displayChart.isTableInput(chart)) {
		return {
			component: 'DataTable',
			props: {
				queryId: chart.query_id,
				title: chart.title || undefined,
				conditionalFormats: sanitizeConditionalFormats(chart.conditional_formats),
			},
		};
	}
	const { component, props } = kitBlockFromConfig(chart);
	return { component, props: { queryId: chart.query_id, ...props } };
}

/** Queries of admin messages never leave their chat, so a chart reading one would show no data in another chat's story. */
async function assertChartQueryCanBeCopied(sourceChatId: string, queryId: string): Promise<void> {
	const query = await executeSqlQueries.getExecuteSqlPartByQueryIdInChat(sourceChatId, queryId);
	if (!query || query.adminMode) {
		throw new StoryBlockEditError(CHART_QUERY_NOT_COPYABLE_MESSAGE);
	}
}

/** Only an image of the chat it is added from can join the story, so nobody shows an image from a conversation they cannot read. */
async function findSourceChatImage({
	sourceChatId,
	imageId,
}: Pick<StoryImageAppendInput, 'sourceChatId' | 'imageId'>): Promise<string> {
	const [chatImageId] = await imageQueries.listChatImageIds(sourceChatId, [imageId]);
	if (!chatImageId) {
		throw new StoryBlockEditError(IMAGE_NOT_IN_CHAT_MESSAGE);
	}
	return chatImageId;
}

async function getEditableCustomStory(locator: CustomStoryLocator) {
	const story =
		'storyId' in locator
			? await storyQueries.getStoryById(locator.storyId)
			: await storyQueries.getStoryByChatAndSlug(locator.chatId, locator.storySlug);
	if (!story || story.format !== 'custom') {
		throw new CustomStoryNotFoundError();
	}
	if (story.archivedAt) {
		throw new StoryBlockEditError(ARCHIVED_MESSAGE);
	}
	return story;
}

/** Writes the edited files into the draft, unless the agent changed it meanwhile, and publishes it with its build. */
function publishFileEdits(
	storyId: string,
	editor: EditorInput,
	draft: StoryFileInput[],
	changedFiles: StoryFileInput[],
	app: StoryApp,
	additions: StoryVersionAdditions = {},
): Promise<DBStoryVersion> {
	return commitEdit(storyId, function* () {
		if (!storyFileQueries.hasSameFiles(yield* storyFileQueries.listDraftFilesSteps(storyId), draft)) {
			throw new StoryBlockEditError(AGENT_CHANGES_MESSAGE);
		}
		for (const file of changedFiles) {
			yield* storyFileQueries.writeDraftFileSteps(storyId, file);
		}
		yield* saveVersionAdditionsSteps(storyId, additions);
		const cut = yield* storyFileQueries.cutVersionFromDraftSteps({
			storyId,
			action: 'update',
			source: 'user',
			origin: 'editor',
			authorId: editor.authorId,
			sourceChatId: null,
			versionNumber: editor.versionNumber + 1,
		});
		yield* storyFileQueries.setVersionBundleSteps(cut.version.id, app);
		return cut.version;
	});
}

function* saveVersionAdditionsSteps(storyId: string, { imageIds = [], queryCopy }: StoryVersionAdditions): Steps<void> {
	yield* storyImageQueries.linkStoryImagesSteps(storyId, imageIds);
	if (queryCopy) {
		yield* chatQueries.upsertMessageSteps(queryCopy);
	}
}

/** Each edit creates the version right after the one it started from, so a concurrent edit loses on the unique constraint. */
async function commitEdit(storyId: string, run: () => Steps<DBStoryVersion>): Promise<DBStoryVersion> {
	try {
		const version = await runStepsInTransaction(run);
		queueCustomStoryThumbnail(storyId, version.id);
		return version;
	} catch (error) {
		if (storyQueries.isStoryVersionUniqueViolation(error)) {
			throw new StoryBlockEditError(NEWER_VERSION_MESSAGE);
		}
		throw error;
	}
}

async function assertStoryImagesAllowed(storyId: string, files: StoryFileInput[]): Promise<void> {
	const projectId = await storyQueries.getStoryProjectId(storyId);
	if (!projectId) {
		throw new CustomStoryNotFoundError();
	}
	const queryData = await getStoredCustomStoryQueryDataByStoryId(storyId, [...extractCustomStoryQueryIds(files)]);
	const blockedImages = await findBlockedStoryImageSources(
		projectId,
		files.map((file) => file.content),
		queryData,
	);
	if (blockedImages.length > 0) {
		throw new StoryBlockEditError(describeBlockedStoryImagesToEditor(blockedImages));
	}
	const attachments = await findStoryAttachmentsToLink(
		storyId,
		null,
		files.map((file) => file.content),
	);
	if (attachments.unknownSources.length > 0) {
		throw new StoryBlockEditError(describeUnknownStoryAttachmentsToEditor(attachments.unknownSources));
	}
}

async function loadDraftMatchingLatestVersion(storyId: string, versionNumber: number): Promise<StoryFileInput[]> {
	const latest = await storyQueries.getLatestVersionByStoryId(storyId);
	if (!latest || latest.version !== versionNumber) {
		throw new StoryBlockEditError(NEWER_VERSION_MESSAGE);
	}
	const [draft, published] = await Promise.all([
		storyFileQueries.listDraftFiles(storyId),
		storyFileQueries.listVersionFiles(latest.id),
	]);
	if (!storyFileQueries.hasSameFiles(draft, published)) {
		throw new StoryBlockEditError(AGENT_CHANGES_MESSAGE);
	}
	return draft.map((file) => ({ path: file.path, content: file.content }));
}

function findEntryFile(files: StoryFileInput[]): StoryFileInput {
	const entry = resolveStoryEntry(Object.fromEntries(files.map((file) => [file.path, file.content])));
	if (!entry.ok) {
		throw new StoryBlockEditError(entry.errors[0]);
	}
	if (isHtmlStoryEntry(entry.path)) {
		throw new StoryBlockEditError('Blocks cannot be added to an HTML story. Ask the agent to add it.');
	}
	return files.find((file) => file.path === entry.path)!;
}

function locateBlock(files: StoryFileInput[], block: StoryKitBlockRef) {
	const matches = files
		.filter((file) => SCRIPT_FILE.test(file.path))
		.flatMap((file) => {
			const kitSource = parseKitSource(file.path, file.content);
			if (!kitSource) {
				return [];
			}
			return kitSource.elements
				.filter((element) => matchesKitBlock(element, block))
				.map((element) => ({ file, kitSource, element }));
		});
	if (matches.length === 0) {
		throw new StoryBlockEditError('Could not locate the item in the current story version.');
	}
	if (matches.length > 1) {
		throw new StoryBlockEditError(
			'Could not uniquely identify the item because the same block appears more than once. Give it a distinct title first.',
		);
	}
	return matches[0];
}

async function normalizeFileEdits(draft: StoryFileInput[], files: StoryFileInput[]): Promise<Map<string, string>> {
	const current = new Map(draft.map((file) => [file.path, file.content]));
	const edits = new Map<string, string>();
	for (const file of files) {
		const path = normalizeStoryFilePath(file.path);
		if (!current.has(path) || !isViewableStoryFile(path)) {
			throw new StoryBlockEditError(`${path} is not a file of this story that can be edited.`);
		}
		if (Buffer.byteLength(file.content, 'utf8') > storyFileQueries.MAX_STORY_FILE_BYTES) {
			throw new StoryBlockEditError(
				`${path} is larger than the ${storyFileQueries.MAX_STORY_FILE_BYTES / 1024} KB limit.`,
			);
		}
		const content = await formatStoryFile(path, file.content);
		if (current.get(path) !== content) {
			edits.set(path, content);
		}
	}
	return edits;
}
