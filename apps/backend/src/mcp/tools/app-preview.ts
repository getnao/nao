import type { McpServer } from '@modelcontextprotocol/server';
import {
	buildStoryChartBlock,
	buildStoryMapBlock,
	type CustomBoundarySet,
	type McpChartEmbedStoredConfig,
} from '@nao/shared';
import { MCP_EMBED_KINDS, type McpEmbedKind } from '@nao/shared/types';
import { z } from 'zod';

import { getMcpChartEmbedById, getMcpMapEmbedById } from '../../queries/mcp-embed.queries';
import { getMcpQueryData } from '../../queries/mcp-query-data.queries';
import {
	getLatestCustomStoryVersionByStoryId,
	getStoredCustomStoryQueryDataByStoryId,
} from '../../services/custom-story';
import { buildCustomStoryDocumentByStoryId } from '../../services/custom-story-export';
import { getCustomStoryStateByStoryId } from '../../services/custom-story-state';
import {
	buildChartSandboxHtml,
	buildMapSandboxHtml,
	buildStorySandboxHtml,
	withMcpPreviewHeightReporting,
} from '../embed/sandbox-html';
import { APP_PREVIEW_TOOL_NAME } from '../embed/ui-resources';
import type { McpContext, ToolResult } from '../logging';
import { chatUrl, storyUrl } from '../urls';
import { fetchLatestStoryVersion, resolveChartChatId, resolveReadableStory } from './helpers';
import { READ_ONLY_CLOSED_WORLD_TOOL, registerMcpTool } from './register-mcp-tool';

/** Past this, the preview is too heavy to pass through the host to the app view; nao shows it instead. */
const MAX_APP_PREVIEW_BYTES = 5 * 1024 * 1024;

/**
 * Lets the nao app view fetch the self-contained HTML of a story, chart or map when the client will not frame
 * the nao page and the preview was too large to ride in the tool result. Only the view should call it.
 */
export function registerAppPreviewTool(server: McpServer, ctx: McpContext, customBoundaries: CustomBoundarySet[]) {
	registerMcpTool(server, ctx, {
		name: APP_PREVIEW_TOOL_NAME,
		annotations: READ_ONLY_CLOSED_WORLD_TOOL,
		title: 'Get App Preview',
		description:
			'Internal to the nao app view, which calls it to render a story, chart or map. Never call it yourself.',
		inputSchema: {
			kind: z.enum(MCP_EMBED_KINDS).describe('What the app shows.'),
			id: z.string().describe('The story id, `chartEmbedId` or `mapEmbedId`.'),
			chatId: z.string().optional().describe('Chat whose query rows to use when the story is standalone.'),
		},
		outputSchema: { html: z.string().describe('Self-contained HTML of the preview.') },
		_meta: { ui: { visibility: ['app'] } },
		errorMessage: (error) => (error instanceof Error ? error.message : 'The preview could not be built.'),
		handler: async ({
			kind,
			id,
			chatId,
		}: {
			kind: McpEmbedKind;
			id: string;
			chatId?: string;
		}): Promise<ToolResult> => {
			const html = await buildPreviewHtml(kind, id, ctx, customBoundaries, chatId);
			if (Buffer.byteLength(html, 'utf8') > MAX_APP_PREVIEW_BYTES) {
				throw new Error('This preview is too large to show here. Open it in nao.');
			}
			return {
				content: [{ type: 'text', text: 'The preview HTML is in structuredContent.html.' }],
				structuredContent: { html },
			};
		},
	});
}

function buildPreviewHtml(
	kind: McpEmbedKind,
	id: string,
	ctx: McpContext,
	customBoundaries: CustomBoundarySet[],
	chatId?: string,
): Promise<string> {
	if (kind === 'story') {
		return buildStoryPreviewHtml(id, ctx, chatId);
	}
	if (kind === 'chart') {
		return buildChartPreviewHtml(id, ctx);
	}
	return buildMapPreviewHtml(id, ctx, customBoundaries);
}

async function buildStoryPreviewHtml(storyId: string, ctx: McpContext, chatId?: string): Promise<string> {
	const story = await resolveReadableStory(storyId, ctx);
	if (story.format === 'custom') {
		return buildCustomStoryPreviewHtml(story.id, ctx.userId);
	}
	const version = await fetchLatestStoryVersion(story);
	if (!version?.code?.trim()) {
		throw new Error(`Story ${storyId} has no preview.`);
	}
	return buildStorySandboxHtml({
		title: story.title,
		code: version.code,
		storyId: story.id,
		projectId: ctx.projectId,
		openInNaoUrl: storyUrl(story.id),
		chatId: (await resolveChartChatId(chatId, ctx)) ?? story.chatId,
		userId: ctx.userId,
	});
}

/** `resolveReadableStory` only returns stories the user reads as their owner, so the stored rows are theirs to see. */
async function buildCustomStoryPreviewHtml(storyId: string, userId: string): Promise<string> {
	const version = await getLatestCustomStoryVersionByStoryId(storyId);
	const [queryData, state] = await Promise.all([
		getStoredCustomStoryQueryDataByStoryId(storyId, version.queryIds),
		getCustomStoryStateByStoryId(storyId, userId),
	]);
	return withMcpPreviewHeightReporting(
		await buildCustomStoryDocumentByStoryId(storyId, version, queryData, 'light', { state }),
	);
}

async function buildChartPreviewHtml(chartEmbedId: string, ctx: McpContext): Promise<string> {
	const embed = await getMcpChartEmbedById(chartEmbedId);
	const queryData = embed?.projectId === ctx.projectId ? await getOwnQueryData(embed.queryId, ctx) : null;
	if (!embed || !queryData) {
		throw new Error(`Chart not found: ${chartEmbedId}`);
	}
	return buildChartSandboxHtml({
		title: embed.chartConfig.title,
		chartBlock: chartBlockFromEmbed(embed.queryId, embed.chartConfig),
		queryId: embed.queryId,
		columns: queryData.columns,
		data: queryData.data,
		naoChatUrl: sourceChatUrl(queryData.sourceChatId ?? embed.sourceChatId),
	});
}

async function buildMapPreviewHtml(
	mapEmbedId: string,
	ctx: McpContext,
	customBoundaries: CustomBoundarySet[],
): Promise<string> {
	const embed = await getMcpMapEmbedById(mapEmbedId);
	const queryData = embed?.projectId === ctx.projectId ? await getOwnQueryData(embed.queryId, ctx) : null;
	if (!embed || !queryData) {
		throw new Error(`Map not found: ${mapEmbedId}`);
	}
	return buildMapSandboxHtml({
		title: embed.mapConfig.title,
		mapBlock: buildStoryMapBlock(embed.mapConfig),
		queryId: embed.queryId,
		columns: queryData.columns,
		data: queryData.data,
		naoChatUrl: sourceChatUrl(queryData.sourceChatId ?? embed.sourceChatId),
		customBoundaries,
	});
}

/** Only rows the user's own MCP calls stored, so an embed id never exposes another member's query results. */
function getOwnQueryData(queryId: string, ctx: McpContext) {
	return getMcpQueryData(queryId, ctx.projectId, { userId: ctx.userId, includeExpired: true });
}

function chartBlockFromEmbed(queryId: string, config: McpChartEmbedStoredConfig): string {
	return buildStoryChartBlock({
		query_id: queryId,
		chart_type: config.chartType,
		x_axis_key: config.xAxisKey,
		x_axis_type: config.xAxisType,
		x_axis_label: config.xAxisLabel,
		series: config.series,
		y_axis_min: config.yAxisMin,
		y_axis_max: config.yAxisMax,
		y_axis_label: config.yAxisLabel,
		y_axis_right_min: config.yAxisRightMin,
		y_axis_right_max: config.yAxisRightMax,
		y_axis_right_label: config.yAxisRightLabel,
		title: config.title,
		show_legend: config.showLegend,
		breakdown_key: config.breakdownKey,
		breakdown_limit: config.breakdownLimit,
	});
}

function sourceChatUrl(chatId: string | null): string | null {
	return chatId ? chatUrl(chatId) : null;
}
