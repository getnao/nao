import type { McpServer } from '@modelcontextprotocol/server';
import type { CustomBoundarySet } from '@nao/shared';
import { displayChart, displayMap } from '@nao/shared/tools';
import { z } from 'zod';
import zodV3 from 'zod/v3';

import displayChartTool from '../../agents/tools/display-chart';
import * as storyQueries from '../../queries/story.queries';
import { listStoryIdsSharedWithUser } from '../../services/shared-story.service';
import { restoreArchivedStory } from '../../services/story-monitoring.service';
import { unscheduleStoryRefreshJob } from '../../services/story-refresh.service';
import {
	buildAgentRenderedChartText,
	CHART_DATA_MODE_DISPLAY_CHART_ADDENDUM,
	CHART_DATA_MODE_FALLBACK_NOTE,
} from '../chart-data-mode';
import {
	buildChartToolResult,
	buildMapToolResult,
	buildStoryToolResult,
	STORY_OUTPUT_SCHEMA,
	type StoryMcpToolPayload,
} from '../embed/embed-tool-result';
import { CHART_APP_URI, MAP_APP_URI, STORY_APP_URI, uiToolMeta } from '../embed/ui-resources';
import type { McpContext, ToolResult } from '../logging';
import { storyChatUrl, storyEmbedUrl, storyUrl } from '../urls';
import { registerAppPreviewTool } from './app-preview';
import { getCustomStoryForMcp, getSharedCustomStoryForMcp } from './custom-story-mcp';
import {
	buildChartEmbedFromArtifact,
	buildMapEmbedFromArtifact,
	fetchLatestStoryVersion,
	resolveChartChatId,
	resolveReadableStory,
	resolveStory,
} from './helpers';
import { registerOpenNaoAppTool } from './open-nao-app';
import { mcpErrorMessage, NAO_DATA_READ_ONLY_TOOL, registerAgentToolAsMcp, registerMcpTool } from './register-mcp-tool';
import { registerStoryFolderTools } from './story-folders';
import { STORY_LIST_ITEM_SCHEMA, type StoryAccess, type StoryListItem, toStoryListItem } from './story-list-item';
import { toStoryLiveOutput } from './story-live-settings';

const DISPLAY_CHART_DESCRIPTION =
	'Render an interactive chart embed from a previously executed query.\n\n' +
	'USE WHEN: you have a `query_id` from a query result available to the current user in this project, including ' +
	'results from `execute_sql`, `execute_semantic_query`, or `ask_nao`, and want a shareable embed URL or a ' +
	'`<chart>` block to drop into a story. Story embeds already render their ' +
	'`<chart>` blocks, so separately rendering the same chart produces duplicate output.';

const DISPLAY_CHART_DATA_MODE_DESCRIPTION = DISPLAY_CHART_DESCRIPTION + CHART_DATA_MODE_DISPLAY_CHART_ADDENDUM;

const LIST_STORIES_DESCRIPTION =
	'List nao stories: your own (`access: "own"`) and the ones shared with you (`access: "shared"`), newest first.';

const GET_STORY_DESCRIPTION =
	'Fetch a single story with its latest content (`code`), version metadata, live settings (`live`), `url`, `chatUrl`, ' +
	'and a rendered HTML embed.\n\n' +
	"Useful when you need the actual markdown of a story to get it's latest content and metadata. Works on your " +
	'own stories and on the ones shared with you, which are read-only.\n\n' +
	'A custom story (`format: "custom"`) is an interactive app that only renders in nao: it returns its `url` ' +
	'(share that link with the user, there is no embed) and its source files in `sourceFiles`.\n\n' +
	'`story_id` must be the UUID (returned by `list_stories.id` or `ask_nao.stories[].id`, or the last part of a ' +
	'`/stories/<id>` or `/stories/shared/<id>` URL), not the kebab-case slug.';

const ARCHIVE_STORY_DESCRIPTION =
	'Archive (soft-delete) a story: it stops appearing in `list_stories` and `ask_nao` results, but ' +
	'the data and version history are preserved and it can be restored with `unarchive_story` or from the nao UI.\n\n' +
	'USE WHEN: the user wants to remove a story but keep recovery possible.\n' +
	'Permanent, irreversible deletion is a separate `delete_story` operation.\n\n' +
	'`story_id` must be the UUID (from `list_stories` or `ask_nao.stories[].id`), not the slug.';

const UNARCHIVE_STORY_DESCRIPTION =
	'Restore one of your archived stories: it goes back to your stories and, if it is live, to its refresh schedule.\n\n' +
	'USE WHEN: the user wants an archived story back (find it with `list_stories` and `archived: true`).\n\n' +
	'`story_id` must be the UUID (from `list_stories` or `ask_nao.stories[].id`), not the slug.';

const DELETE_STORY_DESCRIPTION =
	'Permanently delete a story and all its versions. Cannot be undone.\n\n' +
	'USE WHEN: the user has explicitly confirmed a permanent hard delete, such as for compliance, a mistaken ' +
	'story, or sensitive data. Archiving is the recoverable alternative.\n';

const STORY_ID_INPUT = z
	.string()
	.describe('Story UUID (from `list_stories.id` or `ask_nao.stories[].id`). Not the slug.');

type DisplayChartMcpInput = displayChart.ChartInput & { chat_id?: string };

const DISPLAY_MAP_DESCRIPTION =
	'Render an interactive map embed from a previously executed query.\n\n' +
	'USE WHEN: you have a `query_id` from a geographic query result available to the current user in this project, ' +
	'including results from `execute_sql`, `execute_semantic_query`, or `ask_nao`, and want a shareable map embed ' +
	'URL or a `<map>` block to drop into a story. Supports point maps, scatter/bubble maps, choropleth maps, and lines maps.\n' +
	'Story embeds already render their `<map>` blocks, so separately rendering the same map produces duplicate output.';

export function registerAssetTools(server: McpServer, ctx: McpContext, customBoundaries?: CustomBoundarySet[]): void {
	registerDisplayChart(server, ctx);
	registerDisplayMap(server, ctx, customBoundaries ?? []);
	registerStoryManagementTools(server, ctx);
	registerStoryFolderTools(server, ctx);
	registerAppPreviewTool(server, ctx, customBoundaries ?? []);
	registerOpenNaoAppTool(server, ctx);
}

function registerDisplayChart(server: McpServer, ctx: McpContext): void {
	registerAgentToolAsMcp<displayChart.Input, displayChart.Output, DisplayChartMcpInput>(server, ctx, {
		name: 'display_chart',
		agentTool: displayChartTool,
		title: 'Display Chart',
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: false,
			openWorldHint: false,
		},
		description: ctx.chartDataMode ? DISPLAY_CHART_DATA_MODE_DESCRIPTION : DISPLAY_CHART_DESCRIPTION,
		inputSchema: displayChart.ChartInputObjectSchema.extend({
			chat_id: zodV3
				.string()
				.optional()
				.describe(
					'Optional chat UUID (e.g. `chatId` from `ask_nao`) to anchor the embed to a chat. ' +
						"Used for the embed's `Open in nao` link and to track the source chat; " +
						'nao resolves the rows automatically across the project even without it.',
				),
		}),
		outputSchema: {
			queryId: z
				.string()
				.describe('`query_id` the chart was built from. Reuse for further `display_chart` calls.'),
			title: z.string().describe('Chart title.'),
			block: z
				.string()
				.describe('`<chart query_id="..." />` markdown block — drop into a story `content` for embedding.'),
			embedUrl: z
				.url()
				.nullable()
				.describe('Sandboxed embed URL for the chart, or null if the chart could not be persisted.'),
			chartEmbedId: z
				.string()
				.nullable()
				.describe('UUID of the persisted chart embed (null if persistence failed).'),
			chatId: z.string().nullable().describe('Source chat UUID this chart is anchored to, if any.'),
		},
		_meta: uiToolMeta(CHART_APP_URI),
		mapInput: ({ chat_id: _chatId, ...input }) => input,
		resolveChatId: (input) => input.chat_id ?? null,
		formatResult: async ({ input, output, callLogId }) => {
			const { chat_id, ...artifact } = input;
			if (!output.success) {
				return {
					content: [
						{
							type: 'text' as const,
							text: mcpErrorMessage(
								'display_chart',
								output.error ?? 'The chart configuration is invalid.',
								'Correct the chart configuration and column keys, then try again.',
							),
						},
					],
					isError: true,
				};
			}

			const validatedChatId = await resolveChartChatId(chat_id, ctx);
			const result = await buildChartEmbedFromArtifact(artifact, ctx, {
				chatId: validatedChatId ?? null,
				callLogId,
			});

			if (!result) {
				return buildMissingQueryDataResult({
					toolName: 'display_chart',
					queryId: artifact.query_id,
					chatIdInput: chat_id,
					validatedChatId,
				});
			}

			if ('keyError' in result) {
				return buildInvalidKeysResult(result.keyError);
			}

			const toolResult = buildChartToolResult(result.payload);

			if (ctx.chartDataMode) {
				const chartText = buildAgentRenderedChartText({
					config: artifact,
					columns: result.queryData.columns,
					rows: result.queryData.data,
				});
				toolResult.content.unshift({ type: 'text', text: chartText ?? CHART_DATA_MODE_FALLBACK_NOTE });
			}

			return toolResult;
		},
	});
}

function buildMissingQueryDataResult(args: {
	toolName: 'display_chart' | 'display_map';
	queryId: string;
	chatIdInput: string | undefined;
	validatedChatId: string | undefined;
}): ToolResult {
	const { toolName, queryId, chatIdInput, validatedChatId } = args;
	const inaccessibleChat = chatIdInput !== undefined && validatedChatId === undefined;
	const reason =
		`query_id "${queryId}" has no matching query result available to you in this project.` +
		(inaccessibleChat
			? ` \`chat_id\` "${chatIdInput}" is not accessible to you (not found, wrong project, or owned by another user).`
			: '');
	const action = inaccessibleChat
		? 'Use an accessible chat ID or omit it, then try again.'
		: 'Run `execute_sql`, `execute_semantic_query`, or `ask_nao` again to produce a fresh `query_id`, then retry.';
	return {
		content: [{ type: 'text' as const, text: mcpErrorMessage(toolName, reason, action) }],
		isError: true,
	};
}

function buildInvalidKeysResult(error: { invalidKeys: string[]; availableColumns: string[] }): ToolResult {
	const invalid = error.invalidKeys.map((k) => `\`${k}\``).join(', ');
	const available = error.availableColumns.map((k) => `\`${k}\``).join(', ');
	const text = `display_chart rejected: key(s) ${invalid} not found in query result. Available columns: ${available}. Retry with one of those.`;
	return {
		content: [{ type: 'text' as const, text }],
		isError: true,
	};
}

function registerDisplayMap(server: McpServer, ctx: McpContext, customBoundaries: CustomBoundarySet[]): void {
	registerMcpTool(server, ctx, {
		name: 'display_map',
		title: 'Display Map',
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: false,
			openWorldHint: false,
		},
		description: DISPLAY_MAP_DESCRIPTION,
		inputSchema: displayMap.buildInputObjectSchema(customBoundaries).extend({
			chat_id: zodV3
				.string()
				.optional()
				.describe(
					'Optional chat UUID (e.g. `chatId` from `ask_nao`) to anchor the embed to a chat. ' +
						"Used for the embed's `Open in nao` link and to track the source chat; " +
						'nao resolves the rows automatically across the project even without it.',
				),
		}),
		outputSchema: {
			queryId: z.string().describe('`query_id` the map was built from. Reuse for further `display_map` calls.'),
			title: z.string().describe('Map title.'),
			block: z
				.string()
				.describe('`<map query_id="..." />` markdown block — drop into a story `content` for embedding.'),
			embedUrl: z
				.url()
				.nullable()
				.describe('Sandboxed embed URL for the map, or null if the map could not be persisted.'),
			mapEmbedId: z.string().nullable().describe('UUID of the persisted map embed (null if persistence failed).'),
			chatId: z.string().nullable().describe('Source chat UUID this map is anchored to, if any.'),
		},
		_meta: uiToolMeta(MAP_APP_URI),
		handler: async (rawInput, _extra, callLogId) => {
			const { chat_id, ...mapInput } = rawInput as displayMap.Input & { chat_id?: string };
			const validatedChatId = await resolveChartChatId(chat_id, ctx);

			const result = await buildMapEmbedFromArtifact(mapInput as displayMap.Input, ctx, {
				chatId: validatedChatId ?? null,
				callLogId,
				customBoundaries,
			});

			if (!result) {
				return buildMissingQueryDataResult({
					toolName: 'display_map',
					queryId: (rawInput as { query_id: string }).query_id,
					chatIdInput: chat_id,
					validatedChatId,
				});
			}

			if ('keyError' in result) {
				return buildMapInvalidKeysResult(result.keyError);
			}

			if ('validationError' in result) {
				return {
					content: [
						{
							type: 'text' as const,
							text: mcpErrorMessage(
								'display_map',
								result.validationError,
								'Correct the map configuration and geographic column keys, then try again.',
							),
						},
					],
					isError: true,
				};
			}

			return buildMapToolResult(result.payload);
		},
	});
}

function buildMapInvalidKeysResult(error: { invalidKeys: string[]; availableColumns: string[] }): ToolResult {
	const available = error.availableColumns.map((k) => `\`${k}\``).join(', ');
	const text =
		error.invalidKeys.length > 0
			? `display_map rejected: key(s) ${error.invalidKeys.map((k) => `\`${k}\``).join(', ')} not found in query result. Available columns: ${available}. Retry with one of those.`
			: `display_map rejected: column not found in query result. Available columns: ${available}. Retry with one of those.`;
	return {
		content: [{ type: 'text' as const, text }],
		isError: true,
	};
}

function registerStoryManagementTools(server: McpServer, ctx: McpContext): void {
	registerMcpTool(server, ctx, {
		name: 'list_stories',
		annotations: NAO_DATA_READ_ONLY_TOOL,
		title: 'List Stories',
		description: LIST_STORIES_DESCRIPTION,
		inputSchema: {
			limit: z
				.number()
				.int()
				.positive()
				.max(100)
				.optional()
				.default(20)
				.describe('Max stories to return (default 20, max 100).'),
			archived: z.boolean().optional().default(false).describe('Set to true to include archived stories.'),
		},
		outputSchema: {
			stories: z
				.array(STORY_LIST_ITEM_SCHEMA)
				.describe('Stories visible to the current user in this project, newest first.'),
		},
		handler: async ({ limit, archived }) => {
			const output = { stories: await listReadableStories(ctx, { archived, limit }) };
			return {
				content: [{ type: 'text' as const, text: JSON.stringify(output) }],
				structuredContent: output,
			};
		},
	});

	registerMcpTool(server, ctx, {
		name: 'get_story',
		annotations: NAO_DATA_READ_ONLY_TOOL,
		title: 'Get Story',
		description: GET_STORY_DESCRIPTION,
		inputSchema: { story_id: STORY_ID_INPUT },
		outputSchema: STORY_OUTPUT_SCHEMA,
		_meta: uiToolMeta(STORY_APP_URI),
		errorMessage: (error) =>
			mcpErrorMessage(
				'get_story',
				error instanceof Error ? error.message : undefined,
				'Check the story ID and your access to the story, then try again.',
			),
		handler: async ({ story_id }) => {
			const customStoryResult = await getCustomStoryForMcp(story_id, ctx);
			if (customStoryResult) {
				return customStoryResult;
			}
			const story = await resolveReadableStory(story_id, ctx);
			if (story.format === 'custom') {
				return getSharedCustomStoryForMcp(story);
			}
			const version = await fetchLatestStoryVersion(story);

			const embedUrl = storyEmbedUrl(story.id, ctx.projectId, ctx.userId);
			const output: StoryMcpToolPayload = {
				embedUrl,
				id: story.id,
				title: story.title,
				slug: story.slug,
				chatId: story.chatId,
				projectId: story.projectId,
				code: version?.code ?? null,
				version: version?.version ?? null,
				live: toStoryLiveOutput(story),
				archived: story.archivedAt !== null,
				createdAt: story.createdAt,
				updatedAt: story.updatedAt,
				url: storyUrl(story.id),
				chatUrl: storyChatUrl(story),
			};
			const result = buildStoryToolResult(output);
			return {
				...result,
				structuredContent: { ...result.structuredContent, code: output.code, version: output.version },
			};
		},
	});

	registerMcpTool(server, ctx, {
		name: 'archive_story',
		title: 'Archive Story',
		annotations: {
			readOnlyHint: false,
			destructiveHint: true,
			idempotentHint: false,
			openWorldHint: false,
		},
		description: ARCHIVE_STORY_DESCRIPTION,
		inputSchema: { story_id: STORY_ID_INPUT },
		outputSchema: {
			id: z.string().describe('Story UUID that was archived.'),
			archived: z.literal(true).describe('Always `true` on success — the story is now archived.'),
		},
		handler: async ({ story_id }) => {
			const story = await resolveStory(story_id, ctx);
			await storyQueries.archiveByStoryId(story.id);
			await unscheduleStoryRefreshJob(story.id);
			const output = { id: story.id, archived: true as const };
			return {
				content: [{ type: 'text' as const, text: JSON.stringify(output) }],
				structuredContent: output,
			};
		},
	});

	registerMcpTool(server, ctx, {
		name: 'unarchive_story',
		title: 'Unarchive Story',
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		},
		description: UNARCHIVE_STORY_DESCRIPTION,
		inputSchema: { story_id: STORY_ID_INPUT },
		outputSchema: {
			id: z.string().describe('Story UUID that was restored.'),
			archived: z.literal(false).describe('Always `false` on success — the story is back with your stories.'),
		},
		handler: async ({ story_id }) => {
			const story = await resolveStory(story_id, ctx);
			await restoreArchivedStory(ctx.projectId, {
				id: story.id,
				ownerId: ctx.userId,
				archivedAt: story.archivedAt,
			});
			const output = { id: story.id, archived: false as const };
			return {
				content: [{ type: 'text' as const, text: JSON.stringify(output) }],
				structuredContent: output,
			};
		},
	});

	registerMcpTool(server, ctx, {
		name: 'delete_story',
		title: 'Delete Story',
		annotations: {
			readOnlyHint: false,
			destructiveHint: true,
			idempotentHint: true,
			openWorldHint: false,
		},
		description: DELETE_STORY_DESCRIPTION,
		inputSchema: { story_id: STORY_ID_INPUT },
		outputSchema: {
			id: z.string().describe('Story UUID that was permanently deleted.'),
			deleted: z.literal(true).describe('Always `true` on success — the story and all versions are gone.'),
		},
		handler: async ({ story_id }) => {
			const story = await resolveStory(story_id, ctx);
			await unscheduleStoryRefreshJob(story.id);
			await storyQueries.deleteStory(story.id);
			const output = { id: story.id, deleted: true as const };
			return {
				content: [{ type: 'text' as const, text: JSON.stringify(output) }],
				structuredContent: output,
			};
		},
	});
}

/** The user's own stories and the ones shared with them, newest first, as one list capped at `limit`. */
async function listReadableStories(
	ctx: McpContext,
	options: { archived: boolean; limit: number },
): Promise<StoryListItem[]> {
	const [ownStories, sharedStoryIds] = await Promise.all([
		storyQueries.listAllUserStoriesInProject(ctx.userId, ctx.projectId, options),
		listStoryIdsSharedWithUser(ctx.projectId, ctx.userId, { archived: options.archived }),
	]);
	const sharedStories = await storyQueries.listStoriesWithLatestVersion(sharedStoryIds, options);
	const items = [
		...ownStories.map((story) => toMcpStoryListItem(story, 'own')),
		...sharedStories.map((story) => toMcpStoryListItem(story, 'shared')),
	];
	return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, options.limit);
}

function toMcpStoryListItem(story: storyQueries.UserStoryRow, access: StoryAccess): StoryListItem {
	return toStoryListItem(story, { url: storyUrl(story.id), chatUrl: storyChatUrl(story), access });
}
