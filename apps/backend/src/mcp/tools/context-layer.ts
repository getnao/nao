import type { McpServer } from '@modelcontextprotocol/server';
import { redactSecrets } from '@nao/shared/secret-redaction';
import { extractQueryIds } from '@nao/shared/story-segments';
import { executeSemanticQuery, executeSql, grep, list, LOCAL_DATABASE_ID, readFile } from '@nao/shared/tools';
import type { SemanticLayerMode } from '@nao/shared/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import zodV3 from 'zod/v3';

import executeSemanticQueryTool from '../../agents/tools/execute-semantic-query';
import executeSqlTool, { localOnlyExecuteSql } from '../../agents/tools/execute-sql';
import grepTool from '../../agents/tools/grep';
import listTool from '../../agents/tools/list';
import readTool from '../../agents/tools/read';
import type { DBStory } from '../../db/abstractSchema';
import * as chatQueries from '../../queries/chat.queries';
import { upsertMcpQueryData } from '../../queries/mcp-query-data.queries';
import { getQueryDataFromCode } from '../../queries/shared-story.queries';
import * as storyQueries from '../../queries/story.queries';
import * as storyFolderQueries from '../../queries/story-folder.queries';
import {
	assertWriterAddsNoMarkdownChatQueries,
	CustomStoryQueryNotAllowedError,
} from '../../services/custom-story-query-access';
import {
	isSemanticQueryToolEnabled,
	isWarehouseSqlEnabled,
	SemanticQueryCompileError,
} from '../../services/semantic-layer.service';
import { checkClassicStoryData } from '../../services/story-errors';
import { assertCanFileStoryIn, fileNewStoryInFolder } from '../../services/story-folder-move.service';
import { copyMcpQueriesToStory } from '../../services/story-sql-queries';
import { getSavedStoryTemplateWarnings } from '../../services/story-template-validation';
import { pinQueryDataToChat, pinStoryMessageToChat } from '../../utils/chat-message-story';
import { describeError } from '../../utils/logger';
import type { ConfiguredDatabase } from '../../utils/nao-config';
import { generateStorySlug } from '../../utils/story-mount';
import { backfillMissingQueryData, type StoryQueryDataMap } from '../../utils/story-query-data';
import { buildStoryToolResult, STORY_OUTPUT_SCHEMA, type StoryMcpToolPayload } from '../embed/embed-tool-result';
import { STORY_APP_URI, uiToolMeta } from '../embed/ui-resources';
import type { McpContext, ToolResult } from '../logging';
import { storyChatUrl, storyEmbedUrl, storyUrl } from '../urls';
import {
	CREATE_CUSTOM_STORY_DESCRIPTION,
	CREATE_CUSTOM_STORY_INPUT,
	createCustomStoryForMcp,
	registerValidateStoryTool,
	resolveCustomStory,
	STORY_QUERY_DATA_INPUT,
	storyEditLockRefusal,
	UPDATE_CUSTOM_STORY_DESCRIPTION,
	UPDATE_CUSTOM_STORY_INPUT,
	updateCustomStoryForMcp,
} from './custom-story-mcp';
import { fetchLatestStoryVersion, resolveChartChatId, resolveStory } from './helpers';
import {
	jsonToolResult,
	READ_ONLY_CLOSED_WORLD_TOOL,
	registerAgentToolAsMcp,
	registerMcpTool,
} from './register-mcp-tool';
import { toFolderContext, withFolderChoice } from './story-folders';
import { NOT_LIVE_SETTINGS, saveMcpLiveSettings, STORY_LIVE_INPUT, type StoryLiveInput } from './story-live-settings';

const EXECUTE_SQL_BASE_DESCRIPTION =
	'Run a single SQL query against the connected warehouse. Read-only unless the workspace admin ' +
	'has enabled write permissions.\n\n' +
	'USE WHEN: you already know the SQL (or have a precise question that maps to one query).\n' +
	"SKIP WHEN: you'd need to discover available tables/metrics first → call `ls_nao_context` + " +
	'`read_nao_context` on RULES.md, or delegate the whole task to `ask_nao`.\n\n' +
	'BEFORE RUNNING: if you have not yet read RULES.md in this session, call ' +
	'`read_nao_context` on `RULES.md` (or `grep_nao_context`) first to learn the schema, ' +
	'naming conventions, and business rules. Skip this step only if `ask_nao` already ran the query.';

const EXECUTE_SEMANTIC_QUERY_DESCRIPTION =
	'Query the governed metrics of the semantic layer. nao compiles the metrics, dimensions and filters ' +
	'to SQL with the official definitions and runs it on the database the layer is configured for.\n\n' +
	'USE WHEN: the question maps to metrics in the semantic layer. Prefer it over `execute_sql` for any ' +
	'number that has to match a governed metric.\n' +
	'BEFORE RUNNING: find metric names with `ls_nao_context` on `semantics/metrics` and dimension names ' +
	'in `semantics/dimensions.md`.\n\n' +
	'The result works like an `execute_sql` result: pass its `query_id` to `display_chart` or embed it in a story.';

const GREP_DESCRIPTION =
	'Search a regex across the nao project context files.\n\n' +
	'USE WHEN: you need to discover available metrics, tables, or business rules before writing SQL ' +
	'("find anything about churn", "locate the orders table definition").\n' +
	'SKIP WHEN: you want to browse a folder rather than match text → use `ls`.';

const LS_DESCRIPTION =
	'List files and folders in the nao project context at a given path.\n\n' +
	'Best practice: start with `ls .` and `read` RULES.md before any `execute_sql` — it documents ' +
	'the data model, naming conventions, and business definitions.';

const READ_DESCRIPTION =
	'Read the full contents of a file in the nao project context.\n\n' +
	'USE WHEN: you have a specific path (typically located via `ls` or `grep`) and need the whole ' +
	'file — e.g. read RULES.md before writing SQL, or columns.md to confirm column names and types.\n' +
	'SKIP WHEN: matching lines are enough → use `grep`. You want to browse a folder → use `ls`.';

const CREATE_STORY_DESCRIPTION =
	'Create a new analytics story — a markdown document with embedded `<chart>` / `<table>` / `<grid>` / `<tab>` ' +
	'blocks rendered by nao (think dashboard or report).\n\n' +
	'Default to a single flowing story. Use consecutive `<tab title="...">...</tab>` blocks only when requested or when clearly distinct sections are better separated than stacked; avoid tabs for short or single-topic stories. A tabbed story must contain only `<tab>` blocks, with no content outside a tab.\n\n' +
	'Typical flow: `execute_sql` → `display_chart` → paste the returned `<chart>` block into `content`. ' +
	'Pass `chat_id` to attach the story to a chat (e.g. from `ask_nao`); omit it for a standalone ' +
	'project-level story. The chat must belong to the calling user.\n\n' +
	'FOLDER: when the user said where to save the story, pass that folder from `list_story_folders` as ' +
	'`folder_id`. Otherwise omit it: the story is saved in their private folder and the result lists the folders ' +
	'to offer them. Home, `project` and `team` folders share the story with their audience: tell the user who can ' +
	'see it.\n\n' +
	'STORY FILTERS: Hardcode `<filter options=\'["a","b"]\' />` only for universal constants that do not come from database rows. ' +
	'Use `table` plus `column` for direct database-column values. For computed labels or other database-derived values, ' +
	"run a separate `execute_sql` query that returns exactly one column named `value`, then set the filter's " +
	'`options_query_id` to that query ID.\n\n' +
	'LIVE STORIES: pass `live` when the user wants the story to stay up to date, e.g. "refresh it every Monday at 9am".\n\n' +
	'IMPORTANT: once `create_story` returns, present its output directly to the user. Do NOT call ' +
	'`display_chart` again for charts already embedded in the story content — the story embed renders ' +
	'them automatically and re-calling `display_chart` would duplicate the output.';

const UPDATE_STORY_DESCRIPTION =
	"Update a story's title and/or full content. Creates a new version; omit a field to keep its " +
	'current value.\n\n' +
	'Preserve existing `<tab>` blocks unless the requested change makes tabs relevant or unnecessary; when using tabs, keep all content inside `<tab title="...">...</tab>` blocks.\n\n' +
	'When swapping charts, regenerate the `<chart>` block via `display_chart` first so the embed ' +
	'stays valid.\n\n' +
	'LIVE STORIES: pass `live` to turn live on or off or change its schedule. Pass only `story_id` and `live` to ' +
	'change the live settings without creating a new version.';

type ExecuteSqlMcpInput = executeSql.Input & { chat_id?: string };
type ExecuteSemanticQueryMcpInput = executeSemanticQuery.Input & { chat_id?: string };

const CHAT_ID_INPUT_SCHEMA = zodV3
	.string()
	.optional()
	.describe(
		'Chat UUID to associate this query with (e.g. `chatId` from `ask_nao`). ' +
			"Sets the 'Open in nao' button on any chart later rendered from this `query_id`.",
	);

const QUERY_ID_OUTPUT_SCHEMA = zodV3
	.string()
	.describe('Reusable query ID — pass to `display_chart` as `query_id`, or embed as `<table query_id="..." />`.');

const EXECUTE_SQL_BASE_INPUT_SCHEMA = executeSql.InputSchema.extend({ chat_id: CHAT_ID_INPUT_SCHEMA });

const LOCAL_ONLY_EXECUTE_SQL_INPUT_SCHEMA = EXECUTE_SQL_BASE_INPUT_SCHEMA.extend({
	database_id: zodV3
		.literal(LOCAL_DATABASE_ID)
		.describe(
			`Must be "${LOCAL_DATABASE_ID}": raw SQL on the warehouse is disabled in this project, so query metrics with \`execute_semantic_query\`.`,
		),
});

export function registerContextLayerTools(
	server: McpServer,
	ctx: McpContext,
	configuredDatabases: ConfiguredDatabase[],
	semanticLayerMode: SemanticLayerMode | null = null,
): void {
	registerFileTools(server, ctx);
	registerExecuteSql(server, ctx, configuredDatabases, isWarehouseSqlEnabled(semanticLayerMode));
	if (isSemanticQueryToolEnabled(semanticLayerMode)) {
		registerExecuteSemanticQuery(server, ctx);
	}
	registerContextStoryTools(server, ctx);
}

function registerFileTools(server: McpServer, ctx: McpContext): void {
	registerAgentToolAsMcp(server, ctx, {
		name: 'ls_nao_context',
		annotations: READ_ONLY_CLOSED_WORLD_TOOL,
		agentTool: listTool,
		title: 'List Files',
		description: LS_DESCRIPTION,
		inputSchema: list.InputSchema,
		outputSchema: list.OutputSchema.shape,
	});

	registerAgentToolAsMcp(server, ctx, {
		name: 'grep_nao_context',
		annotations: READ_ONLY_CLOSED_WORLD_TOOL,
		agentTool: grepTool,
		title: 'Search Files',
		description: GREP_DESCRIPTION,
		inputSchema: grep.InputSchema,
		outputSchema: grep.OutputSchema.shape,
	});

	registerAgentToolAsMcp(server, ctx, {
		name: 'read_nao_context',
		annotations: READ_ONLY_CLOSED_WORLD_TOOL,
		agentTool: readTool,
		title: 'Read File',
		description: READ_DESCRIPTION,
		inputSchema: readFile.InputSchema,
		outputSchema: readFile.OutputSchema.shape,
	});
}

function registerExecuteSql(
	server: McpServer,
	ctx: McpContext,
	configuredDatabases: ConfiguredDatabase[],
	warehouseSqlEnabled: boolean,
): void {
	const warehouseDatabaseIds = getWarehouseDatabaseIds(configuredDatabases);
	registerAgentToolAsMcp<executeSql.Input, executeSql.Output, ExecuteSqlMcpInput>(server, ctx, {
		name: 'execute_sql',
		agentTool: warehouseSqlEnabled ? executeSqlTool : localOnlyExecuteSql,
		title: 'Execute SQL',
		annotations: {
			readOnlyHint: false,
			destructiveHint: true,
			idempotentHint: false,
			openWorldHint: warehouseSqlEnabled,
		},
		description: warehouseSqlEnabled
			? buildExecuteSqlDescription(warehouseDatabaseIds)
			: localOnlyExecuteSql.description,
		inputSchema: warehouseSqlEnabled
			? buildExecuteSqlInputSchema(warehouseDatabaseIds)
			: LOCAL_ONLY_EXECUTE_SQL_INPUT_SCHEMA,
		outputSchema: executeSql.OutputSchema.extend({ query_id: QUERY_ID_OUTPUT_SCHEMA }).shape,
		mapInput: ({ chat_id: _chatId, ...input }) => input,
		resolveChatId: (input) => input.chat_id ?? null,
		formatResult: (result) => formatQueryResult(ctx, result),
		errorMessage: (error) => {
			return error instanceof Error ? error.message : 'execute_sql failed. Please try again.';
		},
	});
}

function registerExecuteSemanticQuery(server: McpServer, ctx: McpContext): void {
	registerAgentToolAsMcp<executeSemanticQuery.Input, executeSemanticQuery.Output, ExecuteSemanticQueryMcpInput>(
		server,
		ctx,
		{
			name: 'execute_semantic_query',
			agentTool: executeSemanticQueryTool,
			title: 'Execute Semantic Query',
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
			description: EXECUTE_SEMANTIC_QUERY_DESCRIPTION,
			inputSchema: executeSemanticQuery.InputSchema.extend({ chat_id: CHAT_ID_INPUT_SCHEMA }),
			outputSchema: executeSemanticQuery.OutputSchema.omit({ compiled_sql: true }).extend({
				query_id: QUERY_ID_OUTPUT_SCHEMA,
			}).shape,
			mapInput: ({ chat_id: _chatId, ...input }) => input,
			resolveChatId: (input) => input.chat_id ?? null,
			formatResult: ({ output: { compiled_sql: _compiledSql, ...output }, ...result }) =>
				formatQueryResult(ctx, { ...result, output }),
			errorMessage: semanticQueryErrorMessage,
		},
	);
}

function semanticQueryErrorMessage(error: unknown): string {
	return error instanceof SemanticQueryCompileError
		? error.message
		: 'execute_semantic_query failed. Please try again.';
}

async function formatQueryResult<TOutput extends executeSql.Output>(
	ctx: McpContext,
	{ input, output, callLogId }: { input: { chat_id?: string }; output: TOutput; callLogId: string },
): Promise<ToolResult> {
	const queryId = output.id;
	const validatedSourceChat = await resolveChartChatId(input.chat_id, ctx);

	await upsertMcpQueryData(queryId, callLogId, ctx.projectId, output.columns, output.data, {
		sourceChatId: validatedSourceChat ?? null,
	});

	const mcpOutput = { ...output, query_id: queryId };
	return {
		content: [{ type: 'text' as const, text: JSON.stringify(mcpOutput) }],
		structuredContent: mcpOutput,
	};
}

function getWarehouseDatabaseIds(configuredDatabases: ConfiguredDatabase[]): string[] {
	return [
		...new Set(
			configuredDatabases.map((database) => database.id).filter((databaseId) => databaseId !== LOCAL_DATABASE_ID),
		),
	];
}

function buildExecuteSqlDescription(warehouseDatabaseIds: string[]): string {
	if (warehouseDatabaseIds.length < 2) {
		return EXECUTE_SQL_BASE_DESCRIPTION;
	}

	const validDatabaseIds = [...warehouseDatabaseIds, LOCAL_DATABASE_ID];
	return `${EXECUTE_SQL_BASE_DESCRIPTION}\n\nDatabase selection: \`database_id\` is required because multiple warehouse databases are configured. Valid database IDs: ${formatDatabaseIds(validDatabaseIds)}.`;
}

function buildExecuteSqlInputSchema(warehouseDatabaseIds: string[]) {
	if (warehouseDatabaseIds.length < 2) {
		const validDatabaseIds = new Set([...warehouseDatabaseIds, LOCAL_DATABASE_ID]);
		const databaseIdSchema = EXECUTE_SQL_BASE_INPUT_SCHEMA.shape.database_id.refine(
			(databaseId) => databaseId === undefined || validDatabaseIds.has(databaseId),
			{ message: 'Unknown database_id.' },
		);

		return EXECUTE_SQL_BASE_INPUT_SCHEMA.extend({
			database_id: databaseIdSchema,
		});
	}

	const validDatabaseIds = [...warehouseDatabaseIds, LOCAL_DATABASE_ID];
	const missingDatabaseIdMessage = `database_id is required when multiple warehouse databases are configured. Valid database IDs: ${formatDatabaseIds(validDatabaseIds)}.`;
	const unknownDatabaseIdMessage = `Unknown database_id. Valid database IDs: ${formatDatabaseIds(validDatabaseIds)}.`;
	const description = `Required because multiple warehouse databases are configured. Valid database IDs: ${formatDatabaseIds(validDatabaseIds)}.`;
	const databaseIdSchema = zodV3
		.enum(validDatabaseIds as [string, ...string[]], {
			errorMap: (issue) => ({
				message:
					issue.code === 'invalid_type' && issue.received === 'undefined'
						? missingDatabaseIdMessage
						: unknownDatabaseIdMessage,
			}),
		})
		.describe(description);

	return EXECUTE_SQL_BASE_INPUT_SCHEMA.extend({
		database_id: databaseIdSchema,
	});
}

function formatDatabaseIds(databaseIds: string[]): string {
	return databaseIds.map((databaseId) => `"${databaseId}"`).join(', ');
}

function registerContextStoryTools(server: McpServer, ctx: McpContext): void {
	if (ctx.storyCreationEnabled) {
		registerMcpTool(server, ctx, {
			name: 'create_story',
			title: 'Create Story',
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: true,
			},
			description:
				CREATE_STORY_DESCRIPTION + (ctx.customStoryCreationEnabled ? CREATE_CUSTOM_STORY_DESCRIPTION : ''),
			inputSchema: {
				title: z.string().describe('Story title.'),
				content: z
					.string()
					.optional()
					.describe(
						'Full nao story markdown (with `<chart>`, `<table>`, `<grid>`, `<tab>` blocks). Omit to start from a title-only stub.',
					),
				query_data: STORY_QUERY_DATA_INPUT.optional().describe(
					"Pre-fetched rows keyed by `query_id`, used to seed the story's embedded `<chart>` / `<table>` blocks. " +
						'Provide entries for `query_id`s coming from `ask_nao`; `query_id`s from MCP `execute_sql` are already cached.',
				),
				chat_id: z
					.string()
					.optional()
					.describe(
						'Attach the story to a chat (e.g. `chatId` from `ask_nao`). Omit for a standalone story. The chat must belong to the calling user.',
					),
				folder_id: z
					.string()
					.nullable()
					.optional()
					.describe(
						"Folder UUID from `list_story_folders`, or null for Home. Omit to save the story in the user's private folder.",
					),
				live: STORY_LIVE_INPUT,
				...(ctx.customStoryCreationEnabled ? CREATE_CUSTOM_STORY_INPUT : {}),
			},
			outputSchema: STORY_OUTPUT_SCHEMA,
			_meta: uiToolMeta(STORY_APP_URI),
			errorMessage: (error) =>
				error instanceof TRPCError ? error.message : 'create_story failed. Please try again.',
			handler: async ({ title, content, query_data, chat_id, folder_id, live, format, files }) => {
				if (folder_id !== undefined) {
					await assertCanFileStoryIn(folder_id, toFolderContext(ctx));
				}
				if (format === 'custom') {
					if (content !== undefined) {
						return errorResult('A custom story takes `files`, not `content`.');
					}
					const result = await createCustomStoryForMcp(
						{ chatId: chat_id, title, files, queryData: query_data, folderId: folder_id, live },
						ctx,
					);
					return folder_id === undefined ? withFolderChoice(result, ctx) : result;
				}
				if (files !== undefined) {
					return errorResult('`files` only applies to `format: "custom"`.');
				}
				const slug = generateStorySlug(title);
				const code = content ?? `# ${title}\n`;
				const story = chat_id
					? await createChatLinkedStory({ chatId: chat_id, slug, title, code, ctx })
					: await createStandaloneStory({ slug, title, code, ctx });

				if ('error' in story) {
					return errorResult(story.error);
				}
				const offerFolders =
					folder_id === undefined || !(await fileNewStoryInFolder(story.id, folder_id, toFolderContext(ctx)));

				await cacheStoryQueryData({ id: story.id, isLive: false }, code, query_data, chat_id, ctx);
				await saveStandaloneStoryQuerySql(story, code, ctx);
				const savedLive = await saveMcpLiveSettings({ ...story, ...NOT_LIVE_SETTINGS }, live);
				if ('error' in savedLive) {
					return errorResult(savedLive.error);
				}

				const embedUrl = storyEmbedUrl(story.id, ctx.projectId, ctx.userId);
				const output: StoryMcpToolPayload = {
					embedUrl,
					id: story.id,
					title: story.title,
					createdAt: story.createdAt,
					url: storyUrl(story.id),
					chatUrl: storyChatUrl(story),
					chatId: story.chatId,
					...savedLive,
					...(await savedStoryChecks(story.id, code)),
				};
				const result = await buildStoryToolResult(output);
				return offerFolders ? withFolderChoice(result, ctx) : result;
			},
		});
	}

	registerMcpTool(server, ctx, {
		name: 'update_story',
		title: 'Update Story',
		annotations: {
			readOnlyHint: false,
			destructiveHint: true,
			idempotentHint: false,
			openWorldHint: true,
		},
		description: ctx.customStoryCreationEnabled
			? UPDATE_STORY_DESCRIPTION + UPDATE_CUSTOM_STORY_DESCRIPTION
			: UPDATE_STORY_DESCRIPTION,
		inputSchema: {
			story_id: z
				.string()
				.describe(
					'Story UUID (from `list_stories.id`, `ask_nao.stories[].id`, or a prior `create_story`). Not the slug.',
				),
			title: z.string().trim().min(1).max(255).optional().describe('New title. Omit to keep current.'),
			content: z
				.string()
				.optional()
				.describe(
					'Full markdown replacement (with `<chart>`, `<table>`, `<grid>`, `<tab>` blocks). ' +
						'Omit to keep the current content — partial diffs are not supported.',
				),
			query_data: STORY_QUERY_DATA_INPUT.optional().describe(
				'Pre-fetched rows keyed by `query_id`, used to seed any new `<chart>` / `<table>` blocks introduced by this revision. ' +
					'Provide entries for `query_id`s coming from `ask_nao`; `query_id`s from MCP `execute_sql` are already cached.',
			),
			chat_id: z
				.string()
				.optional()
				.describe(
					'Chat UUID to associate this revision with (e.g. `chatId` from `ask_nao`). ' +
						"Sets the 'Open in nao' button on the story's embedded charts.",
				),
			live: STORY_LIVE_INPUT,
			...(ctx.customStoryCreationEnabled ? UPDATE_CUSTOM_STORY_INPUT : {}),
		},
		outputSchema: STORY_OUTPUT_SCHEMA,
		_meta: uiToolMeta(STORY_APP_URI),
		handler: async (input) => {
			const { story_id, title, content, query_data, chat_id, live, files, delete_paths } = input;
			if (live && isLiveOnlyUpdate(input)) {
				return updateLiveSettingsOnly(story_id, live, ctx);
			}
			const customStory = ctx.customStoryCreationEnabled ? await resolveCustomStory(story_id, ctx) : null;
			if (customStory) {
				if (content !== undefined) {
					return errorResult('A custom story is edited with `files` and `delete_paths`, not `content`.');
				}
				return updateCustomStoryForMcp(
					customStory,
					{
						title,
						files: files ?? [],
						deletePaths: delete_paths ?? [],
						queryData: query_data,
						chatId: chat_id,
						live,
					},
					ctx,
				);
			}
			const story = await resolveStory(story_id, ctx);
			if (story.format === 'custom') {
				return customStoryUpdateRefusal(story);
			}
			if (files !== undefined || delete_paths !== undefined) {
				return errorResult('`files` and `delete_paths` only apply to custom stories.');
			}
			const lockRefusal = await storyEditLockRefusal(story.id, ctx.userId);
			if (lockRefusal) {
				return errorResult(lockRefusal);
			}
			const latestVersion = await fetchLatestStoryVersion(story);
			const newTitle = title ?? story.title;
			const newCode = content ?? latestVersion?.code ?? `# ${newTitle}\n`;
			const queryRefusal = await markdownChatQueryRefusal(story, ctx.userId, newCode);
			if (queryRefusal) {
				return errorResult(queryRefusal);
			}
			const updated = await saveNewVersion(story, ctx, {
				title: newTitle,
				code: newCode,
				basedOnVersion: latestVersion?.version,
			}).catch(rethrowUnlessVersionConflict);
			if (!updated) {
				return errorResult(new storyQueries.StoryVersionConflictError().message);
			}
			if (title !== undefined && title !== story.title) {
				await storyQueries.renameStory(story.id, title);
			}
			const embedUrl = storyEmbedUrl(story.id, ctx.projectId, ctx.userId);
			const validatedChatId = await resolveChartChatId(chat_id, ctx);
			const effectiveChatId = validatedChatId ?? story.chatId ?? undefined;
			await cacheStoryQueryData(story, newCode, query_data, effectiveChatId, ctx);
			await saveStandaloneStoryQuerySql(story, newCode, ctx);
			const savedLive = await saveMcpLiveSettings({ ...story, title: newTitle }, live);
			if ('error' in savedLive) {
				return errorResult(savedLive.error);
			}
			const output: StoryMcpToolPayload = {
				embedUrl,
				...updated,
				url: storyUrl(story.id),
				chatUrl: storyChatUrl(story),
				chatId: effectiveChatId ?? null,
				...savedLive,
				...(await savedStoryChecks(story.id, newCode)),
			};
			return buildStoryToolResult(output);
		},
	});

	if (ctx.customStoryCreationEnabled) {
		registerValidateStoryTool(server, ctx);
	}
}

/** Read back after the live settings are saved, so the check reads the rows the story's readers get. */
async function savedStoryChecks(
	storyId: string,
	code: string,
): Promise<{ renderErrors?: string[]; templateWarnings?: string[] }> {
	const story = await storyQueries.getStoryById(storyId);
	if (!story) {
		return {};
	}
	const renderErrors = await checkClassicStoryData(story, code);
	const templateWarnings = await savedStoryTemplateWarnings(story, code);
	return {
		...(renderErrors.length > 0 && { renderErrors }),
		...(templateWarnings.length > 0 && { templateWarnings }),
	};
}

async function savedStoryTemplateWarnings(story: DBStory, code: string): Promise<string[]> {
	try {
		const warnings = await getSavedStoryTemplateWarnings(story, code);
		return warnings.map(redactSecrets);
	} catch (error) {
		return [`Story template check failed: ${describeError(error)}`];
	}
}

function isLiveOnlyUpdate(input: Record<string, unknown>): boolean {
	return Object.entries(input).every(([key, value]) => key === 'story_id' || key === 'live' || value === undefined);
}

/** Live settings belong to the story, not to a version, so changing only them leaves its history untouched. */
async function updateLiveSettingsOnly(storyId: string, live: StoryLiveInput, ctx: McpContext): Promise<ToolResult> {
	const story = (await resolveCustomStory(storyId, ctx)) ?? (await resolveStory(storyId, ctx));
	const savedLive = await saveMcpLiveSettings(story, live);
	if ('error' in savedLive) {
		return errorResult(savedLive.error);
	}
	return jsonToolResult({
		id: story.id,
		title: story.title,
		url: storyUrl(story.id),
		chatUrl: storyChatUrl(story),
		...savedLive,
	});
}

function customStoryUpdateRefusal(story: storyQueries.UserStoryRow): ToolResult {
	const chatHint = story.chatId
		? ` Call \`ask_nao\` with \`chatId\` "${story.chatId}" and describe the change instead.`
		: '';
	return errorResult(
		`"${story.title}" is a custom story (an interactive app), which you cannot edit here.${chatHint}`,
	);
}

function errorResult(message: string): ToolResult {
	return { content: [{ type: 'text' as const, text: `Error: ${message}` }], isError: true };
}

async function cacheStoryQueryData(
	story: { id: string; isLive: boolean },
	code: string,
	queryData: StoryQueryDataMap | undefined,
	chatId: string | null | undefined,
	ctx: McpContext,
): Promise<void> {
	const storyId = story.id;
	const existingCache = await storyQueries.getStoryDataCacheByStoryId(storyId);
	const fromChat = chatId ? ((await getQueryDataFromCode(chatId, code)) ?? {}) : {};
	const seededQueryData: StoryQueryDataMap = {
		...((existingCache?.queryData as StoryQueryDataMap | null) ?? {}),
		...fromChat,
		...(queryData ?? {}),
	};
	const resolvedQueryData = await backfillMissingQueryData(
		code,
		Object.keys(seededQueryData).length > 0 ? seededQueryData : null,
		{ projectId: ctx.projectId, userId: ctx.userId },
	);
	if (!resolvedQueryData) {
		return;
	}
	const keptQuerySources = story.isLive ? (existingCache?.querySources ?? null) : null;
	await storyQueries.upsertStoryDataCacheByStoryId(storyId, resolvedQueryData, undefined, keptQuerySources);
	if (chatId) {
		await pinQueryDataToChat(chatId, resolvedQueryData);
	}
}

/** A standalone story keeps the SQL of its MCP queries, so it can go live without a chat to read it from. */
async function saveStandaloneStoryQuerySql(
	story: { id: string; chatId: string | null },
	code: string,
	ctx: McpContext,
): Promise<void> {
	if (!story.chatId) {
		await copyMcpQueriesToStory(story.id, extractQueryIds(code), ctx);
	}
}

type CreatedStory = { id: string; title: string; slug: string; chatId: string | null; createdAt: Date };
type CreateStoryResult = CreatedStory | { error: string };

async function createStandaloneStory(args: {
	slug: string;
	title: string;
	code: string;
	ctx: McpContext;
}): Promise<CreateStoryResult> {
	const story = await storyQueries.createStandaloneStory({
		userId: args.ctx.userId,
		projectId: args.ctx.projectId,
		slug: args.slug,
		title: args.title,
		code: args.code,
		source: 'user',
		origin: 'mcp',
	});

	if (!story) {
		return {
			error: `A story with title "${args.title}" already exists. Pick a different title or use update_story.`,
		};
	}

	await storyFolderQueries.saveStoryInPrivateRoot(args.ctx.userId, args.ctx.projectId, story.id);
	return { ...story, chatId: null };
}

async function createChatLinkedStory(args: {
	chatId: string;
	slug: string;
	title: string;
	code: string;
	ctx: McpContext;
}): Promise<CreateStoryResult> {
	const ownerId = await chatQueries.getChatOwnerId(args.chatId);
	if (ownerId !== args.ctx.userId) {
		return { error: `Chat not found: ${args.chatId}` };
	}
	const chatProjectId = await chatQueries.getChatProjectId(args.chatId);
	if (chatProjectId !== args.ctx.projectId) {
		return { error: `Chat not found: ${args.chatId}` };
	}

	const existing = await storyQueries.getStoryByChatAndSlug(args.chatId, args.slug);
	if (existing) {
		return {
			error: `A story with title "${args.title}" already exists in this chat. Pick a different title or use update_story.`,
		};
	}

	const version = await storyQueries.createStoryVersion({
		chatId: args.chatId,
		slug: args.slug,
		title: args.title,
		code: args.code,
		action: 'create',
		source: 'assistant',
		...mcpProvenance(args.ctx),
	});
	const created = await storyQueries.getStoryByChatAndSlug(args.chatId, args.slug);
	if (!created) {
		throw new Error(`Failed to retrieve created story: ${args.chatId}/${args.slug}`);
	}

	await storyFolderQueries.saveStoryInPrivateRoot(args.ctx.userId, args.ctx.projectId, created.id);

	await pinStoryMessageToChat({
		chatId: args.chatId,
		storyId: created.id,
		slug: args.slug,
		title: args.title,
		code: args.code,
		version: version.version,
	});

	return {
		id: created.id,
		title: created.title,
		slug: created.slug,
		chatId: created.chatId,
		createdAt: created.createdAt,
	};
}

async function saveNewVersion(
	story: { id: string; slug: string; chatId: string | null },
	ctx: McpContext,
	{ title, code, basedOnVersion }: { title: string; code: string; basedOnVersion: number | undefined },
): Promise<{ id: string; title: string; updatedAt: Date }> {
	if (story.chatId) {
		await storyQueries.createStoryVersion({
			chatId: story.chatId,
			slug: story.slug,
			title,
			code,
			basedOnVersion,
			action: 'update',
			source: 'user',
			...mcpProvenance(ctx),
		});
		const updated = await storyQueries.getStoryByChatAndSlug(story.chatId, story.slug);
		if (!updated) {
			throw new Error(`Failed to retrieve updated story: ${story.chatId}/${story.slug}`);
		}
		return { id: updated.id, title: updated.title, updatedAt: updated.updatedAt };
	}

	await storyQueries.createStandaloneVersion({
		userId: ctx.userId,
		projectId: ctx.projectId,
		slug: story.slug,
		title,
		code,
		action: 'update',
		source: 'user',
		origin: 'mcp',
		basedOnVersion,
	});
	const updated = await storyQueries.getStandaloneStoryByUserAndSlug(ctx.userId, ctx.projectId, story.slug);
	if (!updated) {
		throw new Error(`Failed to retrieve updated story: ${ctx.userId}/${story.slug}`);
	}
	return { id: updated.id, title: updated.title, updatedAt: updated.updatedAt };
}

async function markdownChatQueryRefusal(
	story: { slug: string; chatId: string | null },
	userId: string,
	code: string,
): Promise<string | null> {
	if (!story.chatId) {
		return null;
	}
	try {
		await assertWriterAddsNoMarkdownChatQueries(story.chatId, story.slug, userId, code);
		return null;
	} catch (error) {
		if (error instanceof CustomStoryQueryNotAllowedError) {
			return error.message;
		}
		throw error;
	}
}

function rethrowUnlessVersionConflict(error: unknown): null {
	if (error instanceof storyQueries.StoryVersionConflictError) {
		return null;
	}
	throw error;
}

function mcpProvenance(ctx: McpContext): storyQueries.VersionProvenance {
	return { origin: 'mcp', authorId: ctx.userId, sourceChatId: null };
}
