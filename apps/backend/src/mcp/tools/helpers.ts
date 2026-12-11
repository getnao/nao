import { randomUUID } from 'node:crypto';

import { buildStoryChartBlock, buildStoryMapBlock, type CustomBoundarySet } from '@nao/shared';
import type { displayChart, displayMap } from '@nao/shared/tools';

import * as chatQueries from '../../queries/chat.queries';
import { insertMcpChartEmbed, insertMcpMapEmbed } from '../../queries/mcp-embed.queries';
import { getMcpQueryData, upsertMcpQueryData } from '../../queries/mcp-query-data.queries';
import type { UserStoryRow } from '../../queries/story.queries';
import * as storyQueries from '../../queries/story.queries';
import { findReadableSharedStory } from '../../services/shared-story.service';
import { validateMapConfig } from '../../utils/display-map-validate';
import { logger } from '../../utils/logger';
import type { ChartToolPayload, MapToolPayload } from '../embed/embed-tool-result';
import type { McpContext } from '../logging';
import { chartEmbedUrl, mapEmbedUrl } from '../urls';

export async function resolveChartChatId(chatId: string | undefined, ctx: McpContext): Promise<string | undefined> {
	if (!chatId) {
		return undefined;
	}
	const ownerId = await chatQueries.getChatOwnerId(chatId);
	if (ownerId !== ctx.userId) {
		logger.warn(`MCP: chat_id ${chatId} does not belong to user ${ctx.userId}, ignoring`, { source: 'tool' });
		return undefined;
	}
	const chatProjectId = await chatQueries.getChatProjectId(chatId);
	if (chatProjectId !== ctx.projectId) {
		logger.warn(`MCP: chat_id ${chatId} is outside project ${ctx.projectId}, ignoring`, { source: 'tool' });
		return undefined;
	}
	return chatId;
}

export async function resolveStory(
	storyId: string,
	ctx: Pick<McpContext, 'projectId' | 'userId'>,
): Promise<UserStoryRow> {
	const story = await storyQueries.getStoryByIdForUser(storyId, ctx.userId);
	if (!story) {
		throw new Error(`Story not found: ${storyId}`);
	}
	const storyProjectId = await storyQueries.getStoryProjectId(storyId);
	if (storyProjectId !== ctx.projectId) {
		throw new Error(`Story not found: ${storyId}`);
	}
	return story;
}

/** Resolves a story the user owns or that is shared with them; `storyId` may also be its legacy share id. */
export async function resolveReadableStory(
	storyId: string,
	ctx: Pick<McpContext, 'projectId' | 'userId'>,
): Promise<UserStoryRow> {
	const ownStory = await storyQueries.getStoryByIdForUser(storyId, ctx.userId);
	if (ownStory?.projectId === ctx.projectId) {
		return ownStory;
	}
	const share = await findReadableSharedStory(storyId, ctx.projectId, ctx.userId);
	const sharedStory = share ? await storyQueries.getStoryWithLatestVersion(share.storyId) : null;
	if (!sharedStory) {
		throw new Error(`Story not found: ${storyId}`);
	}
	return sharedStory;
}

export async function fetchLatestStoryVersion(story: Pick<UserStoryRow, 'chatId' | 'id' | 'slug'>) {
	return story.chatId
		? storyQueries.getLatestVersionByChatAndSlug(story.chatId, story.slug)
		: storyQueries.getLatestVersionByStoryId(story.id);
}

type ChartQueryData = { columns: string[]; data: Record<string, unknown>[]; sourceChatId: string | null };

type ChartKeyError = { invalidKeys: string[]; availableColumns: string[] };

export async function resolveChartQueryData(args: {
	queryId: string;
	ctx: McpContext;
	callLogId: string;
	validatedChatId: string | null;
}): Promise<ChartQueryData | null> {
	const { queryId, ctx, callLogId, validatedChatId } = args;

	const cached = await getMcpQueryData(queryId, ctx.projectId, { userId: ctx.userId });
	if (cached) {
		return cached;
	}

	const fromChat = await findQueryResultAcrossChats({ queryId, ctx, preferredChatId: validatedChatId });
	if (!fromChat) {
		return null;
	}

	await upsertMcpQueryData(queryId, callLogId, ctx.projectId, fromChat.columns, fromChat.data, {
		sourceChatId: fromChat.chatId,
	});
	return { columns: fromChat.columns, data: fromChat.data, sourceChatId: fromChat.chatId };
}

async function findQueryResultAcrossChats(args: {
	queryId: string;
	ctx: McpContext;
	preferredChatId: string | null;
}): Promise<{ columns: string[]; data: Record<string, unknown>[]; chatId: string } | null> {
	const { queryId, ctx, preferredChatId } = args;

	if (preferredChatId) {
		const direct = await chatQueries.getQueryResultByQueryId(preferredChatId, queryId);
		if (direct) {
			return { ...direct, chatId: preferredChatId };
		}
	}

	return chatQueries.getQueryResultByQueryIdInProject(ctx.projectId, ctx.userId, queryId);
}

export async function buildChartEmbedFromArtifact(
	artifact: displayChart.ChartInput,
	ctx: McpContext,
	opts: { chatId: string | null; callLogId: string },
): Promise<{ payload: ChartToolPayload; queryData: ChartQueryData } | { keyError: ChartKeyError } | null> {
	const {
		query_id,
		chart_type,
		x_axis_key,
		x_axis_type,
		x_axis_label,
		series,
		y_axis_min,
		y_axis_max,
		y_axis_label,
		y_axis_right_min,
		y_axis_right_max,
		y_axis_right_label,
		title,
		show_legend,
		breakdown_key,
		breakdown_limit,
		height,
	} = artifact;
	const block = buildStoryChartBlock({
		query_id,
		chart_type,
		x_axis_key,
		x_axis_type,
		x_axis_label,
		series,
		y_axis_min,
		y_axis_max,
		y_axis_label,
		y_axis_right_min,
		y_axis_right_max,
		y_axis_right_label,
		title,
		show_legend,
		breakdown_key,
		breakdown_limit,
		height,
	});

	const queryData = await resolveChartQueryData({
		queryId: query_id,
		ctx,
		callLogId: opts.callLogId,
		validatedChatId: opts.chatId,
	});

	if (!queryData) {
		return null;
	}

	const expectedKeys = [x_axis_key, breakdown_key, ...series.map((s) => s.data_key)].filter((key): key is string =>
		Boolean(key),
	);
	const missingKeys = expectedKeys.filter((k) => !queryData.columns.includes(k));
	if (missingKeys.length > 0) {
		return { keyError: { invalidKeys: missingKeys, availableColumns: queryData.columns } };
	}

	const effectiveChatId = opts.chatId ?? queryData.sourceChatId ?? null;

	let chartEmbedId: string | null = null;
	let embedUrl: string | null = null;
	try {
		const id = randomUUID();
		const inserted = await insertMcpChartEmbed({
			chartEmbedId: id,
			queryId: query_id,
			projectId: ctx.projectId,
			chartConfig: {
				chartType: chart_type,
				xAxisKey: x_axis_key,
				xAxisType: x_axis_type,
				xAxisLabel: x_axis_label,
				series,
				yAxisMin: y_axis_min,
				yAxisMax: y_axis_max,
				yAxisLabel: y_axis_label,
				yAxisRightMin: y_axis_right_min,
				yAxisRightMax: y_axis_right_max,
				yAxisRightLabel: y_axis_right_label,
				title,
				showLegend: show_legend,
				breakdownKey: breakdown_key,
				breakdownLimit: breakdown_limit,
				height,
			},
			sourceChatId: effectiveChatId,
		});
		if (inserted) {
			chartEmbedId = id;
			embedUrl = chartEmbedUrl(id, ctx.projectId);
		}
	} catch (dbErr) {
		logger.warn(`MCP chart embed persistence failed: ${String(dbErr)}`, { source: 'tool' });
	}

	const payload: ChartToolPayload = {
		embedUrl,
		chartEmbedId,
		block,
		queryId: query_id,
		title,
		chatId: effectiveChatId,
	};
	return { payload, queryData };
}

type MapKeyError = { invalidKeys: string[]; availableColumns: string[] };

export async function buildMapEmbedFromArtifact(
	input: displayMap.Input,
	ctx: McpContext,
	opts: { chatId: string | null; callLogId: string; customBoundaries?: CustomBoundarySet[] },
): Promise<{ payload: MapToolPayload } | { keyError: MapKeyError } | { validationError: string } | null> {
	const { query_id } = input;
	const block = buildStoryMapBlock(input);

	const queryData = await resolveChartQueryData({
		queryId: query_id,
		ctx,
		callLogId: opts.callLogId,
		validatedChatId: opts.chatId,
	});

	if (!queryData) {
		return null;
	}

	const validation = await validateMapConfig(input, queryData);
	if (!validation.success) {
		const error = validation.error ?? 'Map config is invalid.';
		const isKeyError = error.startsWith('Column "') || error.startsWith('Column(s) ');
		if (isKeyError) {
			return { keyError: { invalidKeys: [], availableColumns: queryData.columns } };
		}
		return { validationError: error };
	}

	const effectiveChatId = opts.chatId ?? queryData.sourceChatId ?? null;

	let mapEmbedId: string | null = null;
	let embedUrl: string | null = null;
	try {
		const id = randomUUID();
		const inserted = await insertMcpMapEmbed({
			mapEmbedId: id,
			queryId: query_id,
			projectId: ctx.projectId,
			mapConfig: input,
			sourceChatId: effectiveChatId,
		});
		if (inserted) {
			mapEmbedId = id;
			embedUrl = mapEmbedUrl(id, ctx.projectId);
		}
	} catch (dbErr) {
		logger.warn(`MCP map embed persistence failed: ${String(dbErr)}`, { source: 'tool' });
	}

	const payload: MapToolPayload = {
		embedUrl,
		mapEmbedId,
		block,
		queryId: query_id,
		title: input.title,
		chatId: effectiveChatId,
	};
	return { payload };
}
