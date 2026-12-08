import { STORY_APP_MANIFEST_PATH } from '@nao/shared/story-app';
import { z } from 'zod';

import { renderStoryKitGuide } from '../../components/ai/story-kit-guide';
import type { DBStory, DBStoryDataCache } from '../../db/abstractSchema';
import * as storyQueries from '../../queries/story.queries';
import type { StoryFileInput } from '../../queries/story-file.queries';
import * as storyFileQueries from '../../queries/story-file.queries';
import { getStoredCustomStoryQueryDataByStoryId } from '../../services/custom-story';
import {
	applyCustomStoryDraftChanges,
	createCustomStoryDraft,
	mergeCustomStoryDraftFiles,
	publishCustomStoryDraft,
} from '../../services/custom-story-authoring';
import {
	assertWriterAddsNoChatQueries,
	CustomStoryQueryNotAllowedError,
} from '../../services/custom-story-query-access';
import { buildStoryApp } from '../../services/story-app-build';
import {
	acquireStoryEditLock,
	assertStoryEditable,
	getStoryEditLockState,
	newMcpStoryEditHolder,
	releaseStoryEditLock,
	StoryEditLockedError,
} from '../../services/story-edit-lock.service';
import { fileNewStoryInFolder } from '../../services/story-folder-move.service';
import { describeBlockedStoryImages, findBlockedStoryImageSources } from '../../services/story-image';
import { scaffoldCustomStoryFiles } from '../../services/story-scaffold';
import { copyMcpQueriesToStory } from '../../services/story-sql-queries';
import type { StoryQuerySources } from '../../types/story-cache';
import { formatStoryFiles } from '../../utils/story-file-format';
import { visualQueryIdWarnings } from '../../utils/story-kit-query-id';
import { generateStorySlug, isValidStorySlug, STORY_SLUG_RULE } from '../../utils/story-mount';
import {
	backfillMissingQueryDataByIds,
	extractCustomStoryQueryIds,
	type StoryQueryDataMap,
} from '../../utils/story-query-data';
import { buildCustomStoryToolResult } from '../embed/embed-tool-result';
import type { McpContext, ToolResult } from '../logging';
import { storyChatUrl, storyUrl } from '../urls';
import { fetchLatestStoryVersion, resolveChartChatId } from './helpers';
import { toFolderContext, withFolderChoice } from './story-folders';
import { saveMcpLiveSettings, type StoryLiveInput, toStoryLiveOutput } from './story-live-settings';

const CUSTOM_STORY_DATA_RULES =
	'Its blocks read rows by `queryId`. Attached to a chat (`chat_id` from `ask_nao`), it resolves the queries ' +
	'run in that chat: use the ids from its `queries`. Without `chat_id` it is a standalone story that reads the ' +
	'rows saved with it: use `query_id`s from `execute_sql`, or pass the rows of other queries in `query_data`.';

const CUSTOM_STORY_BLOCK_RULES =
	'By default wrap every chart, table and KPI in a kit block or ' +
	'`<Block kind="chart|table|kpi" queryId={…} title description>` with one query per visual ' +
	'(the source queryId when the view is computed in the browser), so users get View SQL, Edit and Ask. ' +
	'The result includes `queryIdWarnings` when a visual has none. ' +
	'Pass `dry_run: true` to build the files and get `buildErrors` without saving or publishing.';

export const CREATE_CUSTOM_STORY_DESCRIPTION =
	'\n\nCUSTOM STORIES: pass `format: "custom"` to create an interactive React app built with @nao/story-kit ' +
	'instead (slides, simulator, what-if sliders, drill-downs, bespoke layouts). It only renders in nao, so the ' +
	`result is the link to share, never an embed. ${CUSTOM_STORY_BLOCK_RULES} ${CUSTOM_STORY_DATA_RULES} ` +
	`Pass the whole app in \`files\` — \`${STORY_APP_MANIFEST_PATH}\` (\`{ "entry": "app.jsx" }\`), the entry and its ` +
	'imports — instead of `content`: it is built then published. On `buildErrors` nothing is published; fix the ' +
	'files with `update_story`. Omit `files` to get the story-kit starter app back in `sourceFiles` as an ' +
	`unpublished draft.\n\nHOW TO WRITE A CUSTOM STORY:\n${renderStoryKitGuide()}`;

export const UPDATE_CUSTOM_STORY_DESCRIPTION =
	'\n\nCUSTOM STORIES: send `files` (whole files to add or overwrite) and `delete_paths` instead of `content`; ' +
	'files you leave out are kept. Read the current ones from `get_story` (`sourceFiles`) first. The app is ' +
	'built then published as a new version; on `buildErrors` nothing is published, so fix the files and call ' +
	`\`update_story\` again. ${CUSTOM_STORY_BLOCK_RULES} ${CUSTOM_STORY_DATA_RULES}`;

const CHAT_QUERY_DATA_REFUSAL =
	'`query_data` only applies to a standalone custom story: one attached to a chat reads the queries run in it.';

const CONCURRENT_MCP_WRITE_REFUSAL =
	'Another `update_story` call is still writing this story. Wait for it to finish, then call `update_story` again.';

const STORY_FILES_INPUT = z
	.array(
		z.object({
			path: z.string().describe('Path relative to the story root, e.g. "app.jsx" or "components/kpi.jsx".'),
			content: z.string().describe('Full file content.'),
		}),
	)
	.optional();

const DRY_RUN_INPUT = z
	.boolean()
	.optional()
	.describe(
		'Custom stories only: build the files and return `buildErrors` without saving or publishing. Defaults to false.',
	);

export const CREATE_CUSTOM_STORY_INPUT = {
	format: z
		.enum(['classic', 'custom'])
		.optional()
		.describe('"classic" (default) is a markdown story; "custom" is an interactive app.'),
	files: STORY_FILES_INPUT.describe('Custom stories only: the app source files. Omit for the starter app.'),
	dry_run: DRY_RUN_INPUT,
};

export const UPDATE_CUSTOM_STORY_INPUT = {
	files: STORY_FILES_INPUT.describe('Custom stories only: files to add or overwrite.'),
	delete_paths: z.array(z.string()).optional().describe('Custom stories only: paths of files to remove.'),
	dry_run: DRY_RUN_INPUT,
};

export async function createCustomStoryForMcp(
	input: {
		chatId: string | undefined;
		title: string;
		files: StoryFileInput[] | undefined;
		queryData: StoryQueryDataMap | undefined;
		folderId?: string | null;
		live: StoryLiveInput | undefined;
		dryRun?: boolean;
	},
	ctx: McpContext,
): Promise<ToolResult> {
	if (input.dryRun) {
		return dryRunCreateResult(input.title, input.files ?? []);
	}
	const chatId = input.chatId ? await resolveChartChatId(input.chatId, ctx) : undefined;
	if (input.chatId && !chatId) {
		return errorResult(`Chat not found: ${input.chatId}`);
	}
	if (chatId && input.queryData) {
		return errorResult(CHAT_QUERY_DATA_REFUSAL);
	}
	const slug = generateStorySlug(input.title);
	if (!isValidStorySlug(slug)) {
		return errorResult(`"${input.title}" does not make a valid story id: ${STORY_SLUG_RULE}. Pick another title.`);
	}
	const existing = chatId
		? await storyQueries.getStoryByChatAndSlug(chatId, slug)
		: await storyQueries.getStandaloneStoryByUserAndSlug(ctx.userId, ctx.projectId, slug);
	if (existing) {
		return errorResult(
			`A story titled "${input.title}" already exists${chatId ? ' in this chat' : ''}. Pick another title.`,
		);
	}

	const ownership = chatId ? { chatId } : { projectId: ctx.projectId, userId: ctx.userId };
	const { story } = await createCustomStoryDraft({
		...ownership,
		slug,
		title: input.title,
		files: input.files ?? [],
	});
	const keptPrivate =
		input.folderId !== undefined && !(await fileNewStoryInFolder(story.id, input.folderId, toFolderContext(ctx)));
	if (!story.chatId) {
		await saveStandaloneQueryData(story, input.queryData, ctx);
	}
	const result = input.files?.length
		? await publishResult(story, ctx, input.live)
		: await draftResult(story, input.live);
	return keptPrivate ? withFolderChoice(result, ctx) : result;
}

export async function updateCustomStoryForMcp(
	story: DBStory,
	input: {
		title: string | undefined;
		files: StoryFileInput[];
		deletePaths: string[];
		queryData: StoryQueryDataMap | undefined;
		live: StoryLiveInput | undefined;
		dryRun?: boolean;
	},
	ctx: McpContext,
): Promise<ToolResult> {
	if (story.chatId && input.queryData) {
		return errorResult(CHAT_QUERY_DATA_REFUSAL);
	}
	if (input.dryRun) {
		return dryRunUpdateResult(story, input, ctx.userId);
	}
	return withMcpStoryEditLock(story.id, ctx.userId, async () => {
		const queryRefusal = await chatQueryRefusal(story, ctx.userId, input.files);
		if (queryRefusal) {
			return errorResult(queryRefusal);
		}
		await applyCustomStoryDraftChanges(story.id, { files: input.files, deletePaths: input.deletePaths });
		if (input.title !== undefined && input.title !== story.title) {
			await storyQueries.renameStory(story.id, input.title);
		}
		if (!story.chatId) {
			await saveStandaloneQueryData(story, input.queryData, ctx);
		}
		return publishResult({ ...story, title: input.title ?? story.title }, ctx, input.live);
	});
}

/** Holds the story for the whole MCP write, so no one else can start editing it halfway through. */
export async function withMcpStoryEditLock(
	storyId: string,
	userId: string,
	write: () => Promise<ToolResult>,
): Promise<ToolResult> {
	const lockError = await storyEditLockRefusal(storyId, userId);
	if (lockError) {
		return errorResult(lockError);
	}
	const lock = await getStoryEditLockState(storyId, { userId, chatId: null });
	if (lock?.byMcp) {
		return errorResult(CONCURRENT_MCP_WRITE_REFUSAL);
	}
	if (lock?.isYou) {
		return write();
	}
	const holder = newMcpStoryEditHolder(userId);
	try {
		await acquireStoryEditLock(storyId, holder);
	} catch (error) {
		if (error instanceof StoryEditLockedError) {
			return errorResult(error.message);
		}
		throw error;
	}
	try {
		return await write();
	} finally {
		await releaseStoryEditLock(storyId, holder);
	}
}

async function chatQueryRefusal(story: DBStory, userId: string, files: StoryFileInput[]): Promise<string | null> {
	try {
		await assertWriterAddsNoChatQueries(story, userId, files);
		return null;
	} catch (error) {
		if (error instanceof CustomStoryQueryNotAllowedError) {
			return error.message;
		}
		throw error;
	}
}

/** The reason an MCP client may not edit the story right now, or null when it may. */
export async function storyEditLockRefusal(storyId: string, userId: string): Promise<string | null> {
	try {
		await assertStoryEditable(storyId, { userId, chatId: null });
		return null;
	} catch (error) {
		if (error instanceof StoryEditLockedError) {
			return error.message;
		}
		throw error;
	}
}

export async function getCustomStoryForMcp(storyId: string, ctx: McpContext): Promise<ToolResult | null> {
	const story = await resolveCustomStory(storyId, ctx);
	if (!story) {
		return null;
	}
	const [draft, latest] = await Promise.all([
		storyFileQueries.listDraftFiles(story.id),
		fetchLatestStoryVersion(story),
	]);
	return buildCustomStoryToolResult({
		...storyLinks(story),
		version: latest?.version ?? 0,
		sourceFiles: draft.map((file) => ({ path: file.path, content: file.content })),
		live: toStoryLiveOutput(story),
	});
}

/** A viewer of a shared custom story gets its link only: the draft files are its editors' unpublished work. */
export function getSharedCustomStoryForMcp(story: storyQueries.UserStoryRow): ToolResult {
	return buildCustomStoryToolResult({ ...storyLinks(story), version: story.version, live: toStoryLiveOutput(story) });
}

export async function resolveCustomStory(storyId: string, ctx: McpContext): Promise<DBStory | null> {
	const story = await storyQueries.getStoryById(storyId);
	if (!story || story.format !== 'custom') {
		return null;
	}
	if (story.chatId) {
		return (await resolveChartChatId(story.chatId, ctx)) ? story : null;
	}
	const storyProjectId = await storyQueries.getStoryProjectId(storyId);
	return storyProjectId === ctx.projectId && story.userId === ctx.userId ? story : null;
}

async function publishResult(
	story: DBStory,
	ctx: McpContext,
	liveInput: StoryLiveInput | undefined,
): Promise<ToolResult> {
	const draft = await storyFileQueries.listDraftFiles(story.id);
	const queryData = await getStoredCustomStoryQueryDataByStoryId(story.id, [...extractCustomStoryQueryIds(draft)]);
	const blockedImages = await findBlockedStoryImageSources(
		ctx.projectId,
		draft.map((file) => file.content),
		queryData,
	);
	if (blockedImages.length > 0) {
		return errorResult(`"${story.title}" was not published. ${describeBlockedStoryImages(blockedImages)}`);
	}
	const result = await publishCustomStoryDraft(story, ctx, {
		source: 'user',
		origin: 'mcp',
		authorId: ctx.userId,
		sourceChatId: null,
	});
	const live = await saveMcpLiveSettings(story, liveInput);
	if ('error' in live) {
		return errorResult(live.error);
	}
	if (result.ok) {
		return buildCustomStoryToolResult({
			...storyLinks(story),
			version: result.version,
			...live,
			...queryIdWarningFields(draft),
		});
	}
	const latest = await storyQueries.getLatestVersionByStoryId(story.id);
	return buildCustomStoryToolResult({
		...storyLinks(story),
		version: latest?.version ?? 0,
		buildErrors: result.buildErrors,
		...live,
		...queryIdWarningFields(draft),
	});
}

async function draftResult(story: DBStory, liveInput: StoryLiveInput | undefined): Promise<ToolResult> {
	const live = await saveMcpLiveSettings(story, liveInput);
	if ('error' in live) {
		return errorResult(live.error);
	}
	const draft = await storyFileQueries.listDraftFiles(story.id);
	return buildCustomStoryToolResult({
		...storyLinks(story),
		version: 0,
		sourceFiles: draft.map((file) => ({ path: file.path, content: file.content })),
		...live,
		...queryIdWarningFields(draft),
	});
}

async function dryRunCreateResult(title: string, files: StoryFileInput[]): Promise<ToolResult> {
	const draft = scaffoldCustomStoryFiles(title, await formatStoryFiles(files));
	const checked = await validateCustomStoryFiles(draft);
	if ('error' in checked) {
		return errorResult(checked.error);
	}
	return buildCustomStoryToolResult({ title, dryRun: true, ...checked });
}

async function dryRunUpdateResult(
	story: DBStory,
	input: { files: StoryFileInput[]; deletePaths: string[] },
	userId: string,
): Promise<ToolResult> {
	const queryRefusal = await chatQueryRefusal(story, userId, input.files);
	if (queryRefusal) {
		return errorResult(queryRefusal);
	}
	const draft = await storyFileQueries.listDraftFiles(story.id);
	let merged: StoryFileInput[];
	try {
		merged = mergeCustomStoryDraftFiles(draft, {
			files: await formatStoryFiles(input.files),
			deletePaths: input.deletePaths,
		});
	} catch (error) {
		return errorResult(error instanceof Error ? error.message : String(error));
	}
	const checked = await validateCustomStoryFiles(merged);
	if ('error' in checked) {
		return errorResult(checked.error);
	}
	return buildCustomStoryToolResult({ ...storyLinks(story), dryRun: true, ...checked });
}

async function validateCustomStoryFiles(
	files: StoryFileInput[],
): Promise<{ buildErrors?: string[]; queryIdWarnings?: string[] } | { error: string }> {
	try {
		const build = await buildStoryApp(files);
		return {
			...(build.ok ? {} : { buildErrors: build.errors }),
			...queryIdWarningFields(files),
		};
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

function queryIdWarningFields(files: { path: string; content: string }[]): { queryIdWarnings?: string[] } {
	const queryIdWarnings = visualQueryIdWarnings(files);
	return queryIdWarnings.length > 0 ? { queryIdWarnings } : {};
}

/**
 * A standalone story has no chat to run its queries in, so the rows and SQL its draft references are saved with it at
 * once: like any story data, they are shared by its draft and its published versions.
 */
async function saveStandaloneQueryData(
	story: Pick<DBStory, 'id' | 'isLive'>,
	queryData: StoryQueryDataMap | undefined,
	ctx: McpContext,
): Promise<void> {
	const storyId = story.id;
	const [draft, cache] = await Promise.all([
		storyFileQueries.listDraftFiles(storyId),
		storyQueries.getStoryDataCacheByStoryId(storyId),
	]);
	const queryIds = extractCustomStoryQueryIds(draft);
	const seeded = { ...((cache?.queryData as StoryQueryDataMap | undefined) ?? {}), ...(queryData ?? {}) };
	const resolved = await backfillMissingQueryDataByIds(queryIds, Object.keys(seeded).length > 0 ? seeded : null, {
		projectId: ctx.projectId,
		userId: ctx.userId,
	});
	if (resolved) {
		await storyQueries.upsertStoryDataCacheByStoryId(storyId, resolved, undefined, keptQuerySources(story, cache));
	}
	await copyMcpQueriesToStory(storyId, queryIds, ctx);
}

/** A live story keeps the sources of its last refresh, so its generated narratives are never taken for frozen ones. */
function keptQuerySources(story: Pick<DBStory, 'isLive'>, cache: DBStoryDataCache | null): StoryQuerySources | null {
	return story.isLive ? (cache?.querySources ?? null) : null;
}

function storyLinks(story: Pick<DBStory, 'id' | 'title' | 'chatId'>) {
	return { id: story.id, title: story.title, url: storyUrl(story.id), chatUrl: storyChatUrl(story) };
}

function errorResult(message: string): ToolResult {
	return { content: [{ type: 'text' as const, text: `Error: ${message}` }], isError: true };
}
