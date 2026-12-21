import type { McpServer } from '@modelcontextprotocol/server';
import { STORY_APP_MANIFEST_PATH } from '@nao/shared/story-app';
import { z } from 'zod';

import { renderStoryKitGuide } from '../../components/ai/story-kit-guide';
import type { DBStory, DBStoryDataCache } from '../../db/abstractSchema';
import { getLatestSqlQueriesByIds, getLatestSqlQueryDataByIds } from '../../queries/execute-sql.queries';
import * as storyQueries from '../../queries/story.queries';
import { type StoryFileInput, StoryFileLimitError } from '../../queries/story-file.queries';
import * as storyFileQueries from '../../queries/story-file.queries';
import { getStoredCustomStoryQueryDataByStoryId } from '../../services/custom-story';
import {
	applyCustomStoryDraftChanges,
	createCustomStoryDraft,
	CustomStoryDraftChangeError,
	previewCustomStoryFiles,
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
import { checkCustomStoryRender } from '../../services/story-errors';
import { fileNewStoryInFolder } from '../../services/story-folder-move.service';
import {
	describeBlockedStoryImages,
	describeUnknownStoryAttachmentsToEditor,
	findBlockedStoryImageSources,
	findStoryAttachmentsToLink,
} from '../../services/story-image';
import { copyQueriesToStoryChat } from '../../services/story-question';
import { copyChatQueriesToStory, copyMcpQueriesToStory, withoutAdminQueries } from '../../services/story-sql-queries';
import type { StoryQuerySources } from '../../types/story-cache';
import { InvalidStoryFilePathError } from '../../utils/story-file-path';
import { findVisualsWithoutQuery } from '../../utils/story-kit-query-warnings';
import { generateStorySlug, isValidStorySlug, STORY_SLUG_RULE } from '../../utils/story-mount';
import {
	backfillMissingQueryDataByIds,
	extractCustomStoryQueryIds,
	pickQueryData,
	type StoryQueryDataMap,
} from '../../utils/story-query-data';
import { buildCustomStoryToolResult } from '../embed/embed-tool-result';
import type { McpContext, ToolResult } from '../logging';
import { storyChatUrl, storyUrl } from '../urls';
import { fetchLatestStoryVersion, resolveChartChatId } from './helpers';
import { jsonToolResult, mcpErrorMessage, NAO_DATA_READ_ONLY_TOOL, registerMcpTool } from './register-mcp-tool';
import { toFolderContext, withFolderChoice } from './story-folders';
import { saveMcpLiveSettings, type StoryLiveInput, toStoryLiveOutput } from './story-live-settings';

const CUSTOM_STORY_DATA_RULES =
	'Its blocks read rows by `queryId`. Attached to a chat (`chat_id` from `ask_nao`), it resolves the queries ' +
	'run in that chat: use the ids from its `queries`. Without `chat_id` it is a standalone story that reads the ' +
	'rows saved with it: use `query_id`s from `execute_sql`, or pass the rows of other queries in `query_data`.';

const CUSTOM_STORY_QUERY_RULES =
	'Give every chart, table and KPI a query of its own and pass its `queryId` to a kit block, or wrap your own ' +
	'markup in `<Block kind="chart|table|kpi" queryId="..." title="..." description="...">`: that is what lets ' +
	'users view its SQL, edit it and ask about it. The result lists `queryIdWarnings` for visuals left without ' +
	'one. Call `validate_story` first to catch build errors without saving anything.';

const VALIDATE_STORY_DESCRIPTION =
	'Build a custom story (`format: "custom"`) without saving or publishing anything, to catch its build errors ' +
	'before `create_story` or `update_story`. Pass the whole app in `files` with the `chat_id` or `query_data` you ' +
	'would send to `create_story` for a new story, or `story_id` with the `files`, `delete_paths`, `query_data` and ' +
	'`chat_id` you would send to `update_story`. Returns `buildErrors` (empty when publishing ' +
	'would succeed) and `queryIdWarnings` for charts, tables and KPIs whose SQL users could not view.';

export const CREATE_CUSTOM_STORY_DESCRIPTION =
	'\n\nCUSTOM STORIES: pass `format: "custom"` to create an interactive React app built with @nao/story-kit ' +
	'instead (slides, simulator, what-if sliders, drill-downs, bespoke layouts). Once published it renders in the ' +
	`result like any story; a draft or a failed build only returns its link in nao. ${CUSTOM_STORY_QUERY_RULES} ${CUSTOM_STORY_DATA_RULES} ` +
	`Pass the whole app in \`files\` — \`${STORY_APP_MANIFEST_PATH}\` (\`{ "entry": "app.jsx" }\`), the entry and its ` +
	'imports — instead of `content`: it is built then published. On `buildErrors` nothing is published, and ' +
	'`update_story` accepts corrected files. Omit `files` to get the story-kit starter app back in `sourceFiles` as an ' +
	`unpublished draft.\n\nHOW TO WRITE A CUSTOM STORY:\n${renderStoryKitGuide()}`;

export const UPDATE_CUSTOM_STORY_DESCRIPTION =
	'\n\nCUSTOM STORIES: send `files` (whole files to add or overwrite) and `delete_paths` instead of `content`; ' +
	'files you leave out are kept. `get_story` returns the current files in `sourceFiles`. The app is ' +
	'built then published as a new version; on `buildErrors` nothing is published and corrected files are accepted ' +
	`by another update. ${CUSTOM_STORY_QUERY_RULES} ${CUSTOM_STORY_DATA_RULES} Passing the \`chat_id\` of an \`ask_nao\` chat ` +
	'saves its queries with the story, which keeps its link. Removing a `queryId` from the files removes its query.';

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

export const STORY_QUERY_DATA_INPUT = z.record(
	z.string(),
	z.object({ columns: z.array(z.string()), data: z.array(z.record(z.string(), z.unknown())) }),
);

export const CREATE_CUSTOM_STORY_INPUT = {
	format: z
		.enum(['classic', 'custom'])
		.optional()
		.describe('"classic" (default) is a markdown story; "custom" is an interactive app.'),
	files: STORY_FILES_INPUT.describe('Custom stories only: the app source files. Omit for the starter app.'),
};

export const UPDATE_CUSTOM_STORY_INPUT = {
	files: STORY_FILES_INPUT.describe('Custom stories only: files to add or overwrite.'),
	delete_paths: z.array(z.string()).optional().describe('Custom stories only: paths of files to remove.'),
};

export function registerValidateStoryTool(server: McpServer, ctx: McpContext): void {
	registerMcpTool(server, ctx, {
		name: 'validate_story',
		annotations: NAO_DATA_READ_ONLY_TOOL,
		title: 'Validate Story',
		description: VALIDATE_STORY_DESCRIPTION,
		inputSchema: {
			story_id: z
				.string()
				.optional()
				.describe('Custom story UUID whose draft the files change. Omit to check a new story.'),
			chat_id: z
				.string()
				.optional()
				.describe(
					'Without `story_id`: the chat the new story would be attached to. With it: the `ask_nao` chat whose ' +
						'queries `update_story` would add.',
				),
			files: STORY_FILES_INPUT.describe(
				'The whole app for a new story, or the files to add or overwrite in the draft.',
			),
			delete_paths: z.array(z.string()).optional().describe('With `story_id`: paths of files to remove.'),
			query_data: STORY_QUERY_DATA_INPUT.optional().describe(
				'Standalone stories only: the rows keyed by `query_id` you would pass to save the story.',
			),
		},
		outputSchema: {
			buildErrors: z.array(z.string()).describe('Why publishing would fail. Empty when the app builds.'),
			queryIdWarnings: z
				.array(z.string())
				.describe('Charts, tables and KPIs no query is tied to, so users could not view their SQL.'),
		},
		errorMessage: validationErrorMessage,
		handler: async ({ story_id, chat_id, files, delete_paths, query_data }) => {
			const story = story_id ? await resolveCustomStory(story_id, ctx) : null;
			if (story_id && !story) {
				return errorResult('validate_story', `Custom story not found: ${story_id}`);
			}
			if (!story && delete_paths?.length) {
				return errorResult(
					'validate_story',
					'`delete_paths` needs the `story_id` of the draft to remove them from.',
				);
			}
			const requestedChatId = await resolveChartChatId(chat_id, ctx);
			if (chat_id && !requestedChatId) {
				return errorResult('validate_story', `Chat not found: ${chat_id}`);
			}
			const chatId = story ? (story.chatId ?? undefined) : requestedChatId;
			const sourceChatId = story && requestedChatId !== story.chatId ? requestedChatId : undefined;
			if (chatId && query_data) {
				return errorResult('validate_story', CHAT_QUERY_DATA_REFUSAL);
			}
			const preview = await previewCustomStoryFiles(story?.id ?? null, {
				files: files ?? [],
				deletePaths: delete_paths ?? [],
			});
			const queryData = await previewQueryData(
				{ story, chatId, sourceChatId, files: preview, queryData: query_data },
				ctx,
			);
			const [build, blockedImages] = await Promise.all([
				buildStoryApp(preview),
				findBlockedStoryImageSources(
					ctx.projectId,
					preview.map((file) => file.content),
					queryData,
				),
			]);
			return jsonToolResult({
				buildErrors: [
					...(build.ok ? [] : build.errors),
					...(blockedImages.length > 0 ? [describeBlockedStoryImages(blockedImages)] : []),
				],
				queryIdWarnings: findVisualsWithoutQuery(preview),
			});
		},
	});
}

export async function createCustomStoryForMcp(
	input: {
		chatId: string | undefined;
		title: string;
		files: StoryFileInput[] | undefined;
		queryData: StoryQueryDataMap | undefined;
		folderId?: string | null;
		live: StoryLiveInput | undefined;
	},
	ctx: McpContext,
): Promise<ToolResult> {
	const chatId = input.chatId ? await resolveChartChatId(input.chatId, ctx) : undefined;
	if (input.chatId && !chatId) {
		return errorResult('create_story', `Chat not found: ${input.chatId}`);
	}
	if (chatId && input.queryData) {
		return errorResult('create_story', CHAT_QUERY_DATA_REFUSAL);
	}
	const slug = generateStorySlug(input.title);
	if (!isValidStorySlug(slug)) {
		return errorResult(
			'create_story',
			`"${input.title}" does not make a valid story id: ${STORY_SLUG_RULE}. Pick another title.`,
		);
	}
	const existing = chatId
		? await storyQueries.getStoryByChatAndSlug(chatId, slug)
		: await storyQueries.getStandaloneStoryByUserAndSlug(ctx.userId, ctx.projectId, slug);
	if (existing) {
		return errorResult(
			'create_story',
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
		? await publishResult(story, ctx, input.live, 'create_story')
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
		chatId: string | undefined;
		live: StoryLiveInput | undefined;
	},
	ctx: McpContext,
): Promise<ToolResult> {
	if (story.chatId && input.queryData) {
		return errorResult('update_story', CHAT_QUERY_DATA_REFUSAL);
	}
	const sourceChatId = input.chatId ? await resolveChartChatId(input.chatId, ctx) : undefined;
	if (input.chatId && !sourceChatId) {
		return errorResult('update_story', `Chat not found: ${input.chatId}`);
	}
	return withMcpStoryEditLock(story.id, ctx.userId, async () => {
		const queryRefusal = await chatQueryRefusal(story, ctx.userId, input.files);
		if (queryRefusal) {
			return errorResult('update_story', queryRefusal);
		}
		await applyCustomStoryDraftChanges(story.id, { files: input.files, deletePaths: input.deletePaths });
		if (input.title !== undefined && input.title !== story.title) {
			await storyQueries.renameStory(story.id, input.title);
		}
		if (story.chatId) {
			await saveChatStoryQueries({ id: story.id, chatId: story.chatId }, sourceChatId, ctx);
		} else {
			await saveStandaloneQueryData(story, input.queryData, ctx, sourceChatId);
		}
		return publishResult({ ...story, title: input.title ?? story.title }, ctx, input.live, 'update_story');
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
		return errorResult('update_story', lockError);
	}
	const lock = await getStoryEditLockState(storyId, { userId, chatId: null });
	if (lock?.byMcp) {
		return errorResult('update_story', CONCURRENT_MCP_WRITE_REFUSAL);
	}
	if (lock?.isYou) {
		return write();
	}
	const holder = newMcpStoryEditHolder(userId);
	try {
		await acquireStoryEditLock(storyId, holder);
	} catch (error) {
		if (error instanceof StoryEditLockedError) {
			return errorResult('update_story', error.message);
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
	toolName: 'create_story' | 'update_story',
): Promise<ToolResult> {
	const draft = await storyFileQueries.listDraftFiles(story.id);
	const queryData = await getStoredCustomStoryQueryDataByStoryId(story.id, [...extractCustomStoryQueryIds(draft)]);
	const blockedImages = await findBlockedStoryImageSources(
		ctx.projectId,
		draft.map((file) => file.content),
		queryData,
	);
	if (blockedImages.length > 0) {
		return errorResult(
			toolName,
			`"${story.title}" was not published. ${describeBlockedStoryImages(blockedImages)}`,
		);
	}
	const attachments = await findStoryAttachmentsToLink(
		story.id,
		null,
		draft.map((file) => file.content),
	);
	if (attachments.unknownSources.length > 0) {
		return errorResult(
			toolName,
			`"${story.title}" was not published. ${describeUnknownStoryAttachmentsToEditor(attachments.unknownSources)}`,
		);
	}
	const result = await publishCustomStoryDraft(story, ctx, {
		source: 'user',
		origin: 'mcp',
		authorId: ctx.userId,
		sourceChatId: null,
	});
	const live = await saveMcpLiveSettings(story, liveInput);
	if ('error' in live) {
		return errorResult(toolName, live.error);
	}
	const queryIdWarnings = findVisualsWithoutQuery(draft);
	const warnings = queryIdWarnings.length > 0 ? { queryIdWarnings } : {};
	if (result.ok) {
		const renderErrors = await checkCustomStoryRender(story.id, queryData);
		return buildCustomStoryToolResult({
			...storyLinks(story),
			version: result.version,
			...(renderErrors.length > 0 && { renderErrors }),
			...warnings,
			...live,
		});
	}
	const latest = await storyQueries.getLatestVersionByStoryId(story.id);
	return buildCustomStoryToolResult({
		...storyLinks(story),
		version: latest?.version ?? 0,
		buildErrors: result.buildErrors,
		...warnings,
		...live,
	});
}

/** The rows publishing these files would read, found without saving anything. */
async function previewQueryData(
	input: {
		story: DBStory | null;
		chatId: string | undefined;
		sourceChatId: string | undefined;
		files: { content: string }[];
		queryData: StoryQueryDataMap | undefined;
	},
	ctx: McpContext,
): Promise<StoryQueryDataMap> {
	const queryIds = extractCustomStoryQueryIds(input.files);
	const fromSourceChat = input.sourceChatId ? await getSourceChatQueryData(input.sourceChatId, queryIds) : {};
	if (input.story?.chatId) {
		return { ...(await getStoredCustomStoryQueryDataByStoryId(input.story.id, [...queryIds])), ...fromSourceChat };
	}
	if (input.chatId) {
		return getLatestSqlQueryDataByIds(input.chatId, queryIds);
	}
	const cache = input.story ? await storyQueries.getStoryDataCacheByStoryId(input.story.id) : null;
	const seeded = { ...fromSourceChat, ...(input.queryData ?? {}) };
	return pickQueryData((await resolveStandaloneQueryData(queryIds, cache, seeded, ctx)) ?? {}, queryIds);
}

/** The rows `update_story` would bring from `chat_id`: never those of a query run in admin mode. */
async function getSourceChatQueryData(sourceChatId: string, queryIds: Set<string>): Promise<StoryQueryDataMap> {
	const queries = withoutAdminQueries(await getLatestSqlQueriesByIds(sourceChatId, queryIds));
	return getLatestSqlQueryDataByIds(sourceChatId, new Set(Object.keys(queries)));
}

function validationErrorMessage(error: unknown): string {
	const isWrittenForTheAgent =
		error instanceof StoryFileLimitError ||
		error instanceof InvalidStoryFilePathError ||
		error instanceof CustomStoryDraftChangeError;
	return isWrittenForTheAgent ? error.message : 'validate_story failed. Please try again.';
}

async function draftResult(story: DBStory, liveInput: StoryLiveInput | undefined): Promise<ToolResult> {
	const live = await saveMcpLiveSettings(story, liveInput);
	if ('error' in live) {
		return errorResult('create_story', live.error);
	}
	const draft = await storyFileQueries.listDraftFiles(story.id);
	return buildCustomStoryToolResult({
		...storyLinks(story),
		version: 0,
		sourceFiles: draft.map((file) => ({ path: file.path, content: file.content })),
		...live,
	});
}

/**
 * A standalone story has no chat to run its queries in, so the rows and SQL its draft references are saved with it at
 * once, from `chat_id` or the MCP queries: like any story data, they are shared by its draft and its published versions.
 */
async function saveStandaloneQueryData(
	story: Pick<DBStory, 'id' | 'isLive'>,
	queryData: StoryQueryDataMap | undefined,
	ctx: McpContext,
	sourceChatId?: string,
): Promise<void> {
	const storyId = story.id;
	const [draft, cache] = await Promise.all([
		storyFileQueries.listDraftFiles(storyId),
		storyQueries.getStoryDataCacheByStoryId(storyId),
	]);
	const queryIds = extractCustomStoryQueryIds(draft);
	const fromChat = sourceChatId ? await copySourceChatQueries(storyId, sourceChatId, queryIds) : {};
	const resolved = await resolveStandaloneQueryData(queryIds, cache, { ...fromChat, ...(queryData ?? {}) }, ctx);
	if (resolved) {
		await storyQueries.upsertStoryDataCacheByStoryId(storyId, resolved, undefined, keptQuerySources(story, cache));
	}
	await copyMcpQueriesToStory(storyId, queryIds, ctx);
}

/** `query_data` wins over the rows saved with the story, and the user's MCP queries fill in the rest. */
function resolveStandaloneQueryData(
	queryIds: Set<string>,
	cache: DBStoryDataCache | null,
	queryData: StoryQueryDataMap | undefined,
	ctx: McpContext,
): Promise<StoryQueryDataMap | null> {
	const seeded = { ...((cache?.queryData as StoryQueryDataMap | undefined) ?? {}), ...(queryData ?? {}) };
	return backfillMissingQueryDataByIds(queryIds, Object.keys(seeded).length > 0 ? seeded : null, {
		projectId: ctx.projectId,
		userId: ctx.userId,
	});
}

async function copySourceChatQueries(
	storyId: string,
	sourceChatId: string,
	queryIds: Set<string>,
): Promise<StoryQueryDataMap> {
	const copiedIds = await copyChatQueriesToStory(storyId, sourceChatId, queryIds);
	return getLatestSqlQueryDataByIds(sourceChatId, copiedIds);
}

/**
 * MCP queries are never written to a chat, so a story with a chat, such as a standalone story that got one, keeps
 * the SQL of the ones its draft reads; its chat's queries still win. Those of `chat_id` join its chat, like the
 * queries of a chat the nao agent edits it from.
 */
async function saveChatStoryQueries(
	story: { id: string; chatId: string },
	sourceChatId: string | undefined,
	ctx: McpContext,
): Promise<void> {
	const queryIds = extractCustomStoryQueryIds(await storyFileQueries.listDraftFiles(story.id));
	await copyMcpQueriesToStory(story.id, queryIds, ctx);
	if (sourceChatId && sourceChatId !== story.chatId) {
		await copyQueriesToStoryChat({ chatId: sourceChatId, queryResults: new Map() }, story.chatId, queryIds);
	}
}

/** A live story keeps the sources of its last refresh, so its generated narratives are never taken for frozen ones. */
function keptQuerySources(story: Pick<DBStory, 'isLive'>, cache: DBStoryDataCache | null): StoryQuerySources | null {
	return story.isLive ? (cache?.querySources ?? null) : null;
}

function storyLinks(story: Pick<DBStory, 'id' | 'title' | 'chatId'>) {
	return { id: story.id, title: story.title, url: storyUrl(story.id), chatUrl: storyChatUrl(story) };
}

function errorResult(toolName: 'create_story' | 'update_story' | 'validate_story', message: string): ToolResult {
	const text = mcpErrorMessage(
		toolName,
		message,
		'Correct the story inputs or resolve the reported conflict, then try again.',
	);
	return { content: [{ type: 'text' as const, text }], isError: true };
}
