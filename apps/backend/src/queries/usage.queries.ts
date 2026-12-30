import { isLlmProvider, type LlmProvider } from '@nao/shared/types';
import {
	and,
	type Column,
	countDistinct,
	desc,
	eq,
	exists,
	gte,
	inArray,
	isNotNull,
	lte,
	notInArray,
	or,
	SQL,
	sql,
	SQLWrapper,
	sum,
} from 'drizzle-orm';
import type { SQLiteSelect } from 'drizzle-orm/sqlite-core';

import { DECISION_PROVIDER_META } from '../agents/decision.providers';
import { type PricedProvider, resolveModelPrices } from '../agents/model-prices';
import { PROVIDER_META } from '../agents/provider-meta';
import s from '../db/abstractSchema';
import { db } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';
import { ACTIVITY_MESSAGE_SOURCES } from '../types/chat';
import type { ModelCosts } from '../types/llm';
import {
	type Granularity,
	resolveUsageChartGranularity,
	type TotalUsageRecord,
	type UsageByUserRecord,
	type UsageFilter,
	type UsagePeriodRange,
	type UsageRecord,
	type UsageSource,
	type UserUsageBreakdown,
} from '../types/usage';
import { fillMissingDates, generateDateSeries, getLookbackTimestamp } from '../utils/date';
import { getProjectAvailableModels, getProjectDeclaredModels } from '../utils/llm';
import { getAllProjectLlmConfigs } from './project-llm-config.queries';

const COST_COLS = [
	'provider',
	'model_id',
	'llm_config_id',
	'input_no_cache',
	'input_cache_read',
	'input_cache_write',
	'output',
] as const;

type UsageByUserRow = UserUsageBreakdown & { date: string };

type ChatCostRow = { totalCost: number; unpricedCount: number };

const EMPTY_CHAT_COST: ChatCostRow = { totalCost: 0, unpricedCount: 0 };

type ProjectModel = { provider: PricedProvider; modelId: string; llmConfigId?: string };

const USED_MODELS_CACHE_TTL_MS = 5 * 60 * 1000;

const usedModelsCache = new Map<string, { expiresAt: number; since: Date; models: Promise<ProjectModel[]> }>();

export type CostLookupTuple = readonly [
	provider: string,
	modelId: string,
	llmConfigId: string,
	inputNoCache: number,
	inputCacheRead: number,
	inputCacheWrite: number,
	output: number,
];

const sqliteFormats = {
	hour: '%Y-%m-%d %H:00',
	day: '%Y-%m-%d',
	month: '%Y-%m',
};

const pgFormats = {
	hour: 'YYYY-MM-DD HH24:00',
	day: 'YYYY-MM-DD',
	month: 'YYYY-MM',
};

const COST_EXPR = {
	inputNoCache: sql<number>`coalesce(${s.chatMessage.inputNoCacheTokens}, 0) * coalesce(cost_lookup.input_no_cache, 0) / 1000000.0`,
	inputCacheRead: sql<number>`coalesce(${s.chatMessage.inputCacheReadTokens}, 0) * coalesce(cost_lookup.input_cache_read, 0) / 1000000.0`,
	inputCacheWrite: sql<number>`coalesce(${s.chatMessage.inputCacheWriteTokens}, 0) * coalesce(cost_lookup.input_cache_write, 0) / 1000000.0`,
	output: sql<number>`coalesce(${s.chatMessage.outputTotalTokens}, 0) * coalesce(cost_lookup.output, 0) / 1000000.0`,
};

const INFERENCE_COST_EXPR = {
	inputNoCache: sql<number>`coalesce(${s.llmInference.inputNoCacheTokens}, 0) * coalesce(cost_lookup.input_no_cache, 0) / 1000000.0`,
	inputCacheRead: sql<number>`coalesce(${s.llmInference.inputCacheReadTokens}, 0) * coalesce(cost_lookup.input_cache_read, 0) / 1000000.0`,
	inputCacheWrite: sql<number>`coalesce(${s.llmInference.inputCacheWriteTokens}, 0) * coalesce(cost_lookup.input_cache_write, 0) / 1000000.0`,
	output: sql<number>`coalesce(${s.llmInference.outputTotalTokens}, 0) * coalesce(cost_lookup.output, 0) / 1000000.0`,
};

const HIDDEN_BY_DEFAULT_USAGE_SOURCES: UsageSource[] = ['test'];
const RECENT_ORG_MESSAGE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export const TOTAL_COST_EXPR = sql<number>`${COST_EXPR.inputNoCache} + ${COST_EXPR.inputCacheRead} + ${COST_EXPR.inputCacheWrite} + ${COST_EXPR.output}`;

const INFERENCE_TOTAL_COST_EXPR = sql<number>`${INFERENCE_COST_EXPR.inputNoCache} + ${INFERENCE_COST_EXPR.inputCacheRead} + ${INFERENCE_COST_EXPR.inputCacheWrite} + ${INFERENCE_COST_EXPR.output}`;

export const MESSAGE_SENDER_EXPR = sql<string>`coalesce(${s.chatMessage.senderUserId}, ${s.chat.userId})`;

export async function createCostLookup(projectId: string) {
	return messageCostLookup(await buildCostValuesTable(projectId));
}

/** Prices each `llm_inference` row with the project's model costs; `totalCost` reads the joined `cost_lookup`. */
export async function createInferenceCostLookup(projectId: string) {
	return inferenceCostLookup(await buildCostValuesTable(projectId));
}

function messageCostLookup(table: SQL) {
	const joinCondition = costLookupJoin(
		s.chatMessage.llmProvider,
		s.chatMessage.llmModelId,
		s.chatMessage.llmConfigId,
	);
	return { table, joinCondition };
}

function inferenceCostLookup(table: SQL) {
	const joinCondition = costLookupJoin(
		s.llmInference.llmProvider,
		s.llmInference.llmModelId,
		s.llmInference.llmConfigId,
	);
	return { table, joinCondition, totalCost: INFERENCE_TOTAL_COST_EXPR };
}

const MESSAGE_USAGE_PROVIDER_EXPR = replyValueForUserMessage<LlmProvider | null>(s.chatMessage.llmProvider);

const MESSAGE_USAGE_LLM_CONFIG_EXPR = replyValueForUserMessage<string | null>(s.chatMessage.llmConfigId);

const MESSAGE_USAGE_SOURCE_EXPR = sql<UsageSource | null>`case
	when ${s.chatMessage.role} = 'assistant' then (
		select source_message.source
		from chat_message as source_message
		where source_message.chat_id = ${s.chatMessage.chatId}
			and source_message.role = 'user'
			and source_message.created_at <= ${s.chatMessage.createdAt}
		order by source_message.created_at desc
		limit 1
	)
	else ${s.chatMessage.source}
end`;

const INFERENCE_USAGE_SOURCE_EXPR = sql<UsageSource | null>`(
	select source_message.source
	from chat_message as source_message
	where source_message.chat_id = ${s.llmInference.chatId}
		and source_message.role = 'user'
		and source_message.created_at <= ${s.llmInference.createdAt}
	order by source_message.created_at desc
	limit 1
)`;

export const getMessagesUsage = async (
	projectId: string,
	filter: UsageFilter,
	userId?: string,
): Promise<UsageRecord[]> => {
	const { period } = filter;
	const granularity = filter.granularity ?? resolveUsageChartGranularity(period);
	const messageDateExpr = getDateExpr(s.chatMessage.createdAt, granularity);
	const inferenceDateExpr = getDateExpr(s.llmInference.createdAt, granularity);
	const { messageWhereConditions, inferenceWhereConditions } = buildUsageWhereConditions(projectId, filter, userId);

	const costLookup = await createCostLookup(projectId);
	const messageUsage = db.$with('message_usage').as(
		db
			.select({
				date: messageDateExpr.as('date'),
				messageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' then ${s.chatMessage.id} end)`.as(
						'message_count',
					),
				webMessageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' and ${s.chatMessage.source} = 'web' then ${s.chatMessage.id} end)`.as(
						'web_message_count',
					),
				automationEditorMessageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' and ${s.chatMessage.source} = 'automationEditor' then ${s.chatMessage.id} end)`.as(
						'automation_editor_message_count',
					),
				contextEditorMessageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' and ${s.chatMessage.source} = 'contextEditor' then ${s.chatMessage.id} end)`.as(
						'context_editor_message_count',
					),
				automationMessageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' and ${s.chatMessage.source} = 'automation' then ${s.chatMessage.id} end)`.as(
						'automation_message_count',
					),
				slackMessageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' and ${s.chatMessage.source} = 'slack' then ${s.chatMessage.id} end)`.as(
						'slack_message_count',
					),
				teamsMessageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' and ${s.chatMessage.source} = 'teams' then ${s.chatMessage.id} end)`.as(
						'teams_message_count',
					),
				telegramMessageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' and ${s.chatMessage.source} = 'telegram' then ${s.chatMessage.id} end)`.as(
						'telegram_message_count',
					),
				mattermostMessageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' and ${s.chatMessage.source} = 'mattermost' then ${s.chatMessage.id} end)`.as(
						'mattermost_message_count',
					),
				discordMessageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' and ${s.chatMessage.source} = 'discord' then ${s.chatMessage.id} end)`.as(
						'discord_message_count',
					),
				whatsappMessageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' and ${s.chatMessage.source} = 'whatsapp' then ${s.chatMessage.id} end)`.as(
						'whatsapp_message_count',
					),
				adminMessageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' and ${s.chatMessage.source} = 'admin' then ${s.chatMessage.id} end)`.as(
						'admin_message_count',
					),
				mcpMessageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' and ${s.chatMessage.source} = 'mcp' then ${s.chatMessage.id} end)`.as(
						'mcp_message_count',
					),
				contextRecommendationsMessageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' and ${s.chatMessage.source} = 'contextRecommendations' then ${s.chatMessage.id} end)`.as(
						'context_recommendations_message_count',
					),
				testMessageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' and ${s.chatMessage.source} = 'test' then ${s.chatMessage.id} end)`.as(
						'test_message_count',
					),
				inputNoCacheTokens: sum(s.chatMessage.inputNoCacheTokens).as('input_no_cache_tokens'),
				inputCacheReadTokens: sum(s.chatMessage.inputCacheReadTokens).as('input_cache_read_tokens'),
				inputCacheWriteTokens: sum(s.chatMessage.inputCacheWriteTokens).as('input_cache_write_tokens'),
				outputTotalTokens: sum(s.chatMessage.outputTotalTokens).as('output_total_tokens'),
				totalTokens: sum(s.chatMessage.totalTokens).as('total_tokens'),
				inputNoCacheCost: sql<number>`sum(${COST_EXPR.inputNoCache})`.as('input_no_cache_cost'),
				inputCacheReadCost: sql<number>`sum(${COST_EXPR.inputCacheRead})`.as('input_cache_read_cost'),
				inputCacheWriteCost: sql<number>`sum(${COST_EXPR.inputCacheWrite})`.as('input_cache_write_cost'),
				outputCost: sql<number>`sum(${COST_EXPR.output})`.as('output_cost'),
			})
			.from(s.chatMessage)
			.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
			.innerJoin(s.user, eq(MESSAGE_SENDER_EXPR, s.user.id))
			.leftJoin(costLookup.table, costLookup.joinCondition)
			.where(and(...messageWhereConditions))
			.groupBy(messageDateExpr),
	);
	const inferenceUsage = db.$with('inference_usage').as(
		db
			.select({
				date: inferenceDateExpr.as('date'),
				messageCount: sql<number>`0`.as('message_count'),
				webMessageCount: sql<number>`0`.as('web_message_count'),
				automationEditorMessageCount: sql<number>`0`.as('automation_editor_message_count'),
				contextEditorMessageCount: sql<number>`0`.as('context_editor_message_count'),
				automationMessageCount: sql<number>`0`.as('automation_message_count'),
				slackMessageCount: sql<number>`0`.as('slack_message_count'),
				teamsMessageCount: sql<number>`0`.as('teams_message_count'),
				telegramMessageCount: sql<number>`0`.as('telegram_message_count'),
				mattermostMessageCount: sql<number>`0`.as('mattermost_message_count'),
				discordMessageCount: sql<number>`0`.as('discord_message_count'),
				whatsappMessageCount: sql<number>`0`.as('whatsapp_message_count'),
				adminMessageCount: sql<number>`0`.as('admin_message_count'),
				mcpMessageCount: sql<number>`0`.as('mcp_message_count'),
				contextRecommendationsMessageCount: sql<number>`0`.as('context_recommendations_message_count'),
				testMessageCount: sql<number>`0`.as('test_message_count'),
				inputNoCacheTokens: sum(s.llmInference.inputNoCacheTokens).as('input_no_cache_tokens'),
				inputCacheReadTokens: sum(s.llmInference.inputCacheReadTokens).as('input_cache_read_tokens'),
				inputCacheWriteTokens: sum(s.llmInference.inputCacheWriteTokens).as('input_cache_write_tokens'),
				outputTotalTokens: sum(s.llmInference.outputTotalTokens).as('output_total_tokens'),
				totalTokens: sum(s.llmInference.totalTokens).as('total_tokens'),
				inputNoCacheCost: sql<number>`sum(${INFERENCE_COST_EXPR.inputNoCache})`.as('input_no_cache_cost'),
				inputCacheReadCost: sql<number>`sum(${INFERENCE_COST_EXPR.inputCacheRead})`.as('input_cache_read_cost'),
				inputCacheWriteCost: sql<number>`sum(${INFERENCE_COST_EXPR.inputCacheWrite})`.as(
					'input_cache_write_cost',
				),
				outputCost: sql<number>`sum(${INFERENCE_COST_EXPR.output})`.as('output_cost'),
			})
			.from(s.llmInference)
			.innerJoin(s.user, eq(s.llmInference.userId, s.user.id))
			.leftJoin(
				costLookup.table,
				costLookupJoin(s.llmInference.llmProvider, s.llmInference.llmModelId, s.llmInference.llmConfigId),
			)
			.where(and(...inferenceWhereConditions))
			.groupBy(inferenceDateExpr),
	);
	const combinedUsage = db
		.$with('combined_usage')
		.as(db.select().from(messageUsage).unionAll(db.select().from(inferenceUsage)));
	const rows = await db
		.with(messageUsage, inferenceUsage, combinedUsage)
		.select({
			date: combinedUsage.date,
			messageCount: sum(combinedUsage.messageCount),
			webMessageCount: sum(combinedUsage.webMessageCount),
			automationEditorMessageCount: sum(combinedUsage.automationEditorMessageCount),
			contextEditorMessageCount: sum(combinedUsage.contextEditorMessageCount),
			automationMessageCount: sum(combinedUsage.automationMessageCount),
			slackMessageCount: sum(combinedUsage.slackMessageCount),
			teamsMessageCount: sum(combinedUsage.teamsMessageCount),
			telegramMessageCount: sum(combinedUsage.telegramMessageCount),
			mattermostMessageCount: sum(combinedUsage.mattermostMessageCount),
			discordMessageCount: sum(combinedUsage.discordMessageCount),
			whatsappMessageCount: sum(combinedUsage.whatsappMessageCount),
			adminMessageCount: sum(combinedUsage.adminMessageCount),
			mcpMessageCount: sum(combinedUsage.mcpMessageCount),
			contextRecommendationsMessageCount: sum(combinedUsage.contextRecommendationsMessageCount),
			testMessageCount: sum(combinedUsage.testMessageCount),
			inputNoCacheTokens: sum(combinedUsage.inputNoCacheTokens),
			inputCacheReadTokens: sum(combinedUsage.inputCacheReadTokens),
			inputCacheWriteTokens: sum(combinedUsage.inputCacheWriteTokens),
			outputTotalTokens: sum(combinedUsage.outputTotalTokens),
			totalTokens: sum(combinedUsage.totalTokens),
			inputNoCacheCost: sum(combinedUsage.inputNoCacheCost),
			inputCacheReadCost: sum(combinedUsage.inputCacheReadCost),
			inputCacheWriteCost: sum(combinedUsage.inputCacheWriteCost),
			outputCost: sum(combinedUsage.outputCost),
		})
		.from(combinedUsage)
		.groupBy(({ date }) => date);

	return fillMissingDates(rows.map(normalizeMessageUsageRow), period, granularity);
};

export const getMessagesUsageByUser = async (
	projectId: string,
	filter: UsageFilter,
	userId?: string,
): Promise<UsageByUserRecord[]> => {
	const { period } = filter;
	const granularity = filter.granularity ?? resolveUsageChartGranularity(period);
	const messageDateExpr = getDateExpr(s.chatMessage.createdAt, granularity);
	const inferenceDateExpr = getDateExpr(s.llmInference.createdAt, granularity);
	const { messageWhereConditions, inferenceWhereConditions } = buildUsageWhereConditions(projectId, filter, userId);

	const costLookup = await createCostLookup(projectId);
	const messageUsage = db.$with('message_usage_by_user').as(
		db
			.select({
				date: messageDateExpr.as('date'),
				userName: sql<string>`${s.user.name}`.as('user_name'),
				messageCount:
					sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' then ${s.chatMessage.id} end)`.as(
						'message_count',
					),
				totalTokens: sum(s.chatMessage.totalTokens).as('total_tokens'),
				totalCost: sql<number>`sum(${TOTAL_COST_EXPR})`.as('total_cost'),
			})
			.from(s.chatMessage)
			.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
			.innerJoin(s.user, eq(MESSAGE_SENDER_EXPR, s.user.id))
			.leftJoin(costLookup.table, costLookup.joinCondition)
			.where(and(...messageWhereConditions))
			.groupBy(messageDateExpr, s.user.name),
	);
	const inferenceUsage = db.$with('inference_usage_by_user').as(
		db
			.select({
				date: inferenceDateExpr.as('date'),
				userName: sql<string>`${s.user.name}`.as('user_name'),
				messageCount: sql<number>`0`.as('message_count'),
				totalTokens: sum(s.llmInference.totalTokens).as('total_tokens'),
				totalCost: sql<number>`sum(${INFERENCE_TOTAL_COST_EXPR})`.as('total_cost'),
			})
			.from(s.llmInference)
			.innerJoin(s.user, eq(s.llmInference.userId, s.user.id))
			.leftJoin(
				costLookup.table,
				costLookupJoin(s.llmInference.llmProvider, s.llmInference.llmModelId, s.llmInference.llmConfigId),
			)
			.where(and(...inferenceWhereConditions))
			.groupBy(inferenceDateExpr, s.user.name),
	);
	const combinedUsage = db
		.$with('combined_usage_by_user')
		.as(db.select().from(messageUsage).unionAll(db.select().from(inferenceUsage)));
	const rows = await db
		.with(messageUsage, inferenceUsage, combinedUsage)
		.select({
			date: combinedUsage.date,
			userName: combinedUsage.userName,
			messageCount: sum(combinedUsage.messageCount),
			totalTokens: sum(combinedUsage.totalTokens),
			totalCost: sum(combinedUsage.totalCost),
		})
		.from(combinedUsage)
		.groupBy(({ date, userName }) => [date, userName]);

	return groupUsageByDate(rows.map(normalizeUserUsageRow), period, granularity);
};

export const getTotalUsage = async (
	projectId: string,
	filter: UsageFilter,
	userId?: string,
): Promise<TotalUsageRecord> => {
	const { period, provider } = filter;
	const lookbackTs = getLookbackTimestamp(period);
	const lookbackFilter =
		dbConfig.dialect === Dialect.Postgres
			? sql`${s.chatMessage.createdAt} >= ${new Date(lookbackTs).toISOString()}`
			: sql`${s.chatMessage.createdAt} >= ${lookbackTs}`;

	const whereConditions = [eq(s.chat.projectId, projectId), lookbackFilter];
	if (provider) {
		whereConditions.push(sql`${MESSAGE_USAGE_PROVIDER_EXPR} = ${provider}`);
	}
	if (filter.llmConfigIds?.length) {
		whereConditions.push(inArray(MESSAGE_USAGE_LLM_CONFIG_EXPR, filter.llmConfigIds));
	}
	if (userId) {
		whereConditions.push(eq(MESSAGE_SENDER_EXPR, userId));
	} else {
		addUserNameFilter(whereConditions, filter.userNames);
	}
	addSourceFilter(whereConditions, filter.sources);

	const rows = await db
		.select({
			totalMessages: sql<number>`count(distinct case when ${s.chatMessage.role} = 'user' then ${s.chatMessage.id} end)`,
			uniqueUsers: sql<number>`count(distinct ${MESSAGE_SENDER_EXPR})`,
		})
		.from(s.chatMessage)
		.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
		.innerJoin(s.user, eq(MESSAGE_SENDER_EXPR, s.user.id))
		.where(and(...whereConditions));

	return {
		totalMessages: Number(rows[0]?.totalMessages ?? 0),
		uniqueUsers: Number(rows[0]?.uniqueUsers ?? 0),
	};
};

/**
 * Distinct people who sent a message anywhere in the organization. Counted in a single
 * pass across projects so somebody active in several of them is still one active user.
 */
export const getOrgActiveUserCount = async (orgId: string, period: UsagePeriodRange): Promise<number> => {
	const messages = selectOrgUserMessages(
		db
			.select({ senderId: MESSAGE_SENDER_EXPR.as('sender_id') })
			.from(s.chatMessage)
			.$dynamic(),
		orgId,
		new Date(getLookbackTimestamp(period)),
	).as('org_messages');
	const [row] = await db.select({ activeUsers: countDistinct(messages.senderId) }).from(messages);
	return row?.activeUsers ?? 0;
};

export async function hasRecentOrgMessages(orgId: string, now = new Date()): Promise<boolean> {
	const [message] = await selectOrgActivityMessages(orgId, orgMessageWindowStart(now), now).limit(1);
	return message !== undefined;
}

export function orgMessageWindowStart(now: Date): Date {
	return new Date(now.getTime() - RECENT_ORG_MESSAGE_WINDOW_MS);
}

export function orgHasMessagesSince(orgId: Column, since: Date, until?: Date): SQL {
	return exists(selectOrgActivityMessages(orgId, since, until));
}

export function selectLatestOrgActivityMessage(orgId: string | Column, since: Date, until?: Date) {
	return selectOrgActivityMessages(orgId, since, until).orderBy(desc(s.chatMessage.createdAt)).limit(1);
}

function selectOrgActivityMessages(orgId: string | Column, since: Date, until?: Date) {
	return selectOrgUserMessages(
		db.select({ createdAt: s.chatMessage.createdAt }).from(s.chatMessage).$dynamic(),
		orgId,
		since,
		and(inArray(s.chatMessage.source, ACTIVITY_MESSAGE_SOURCES), until && lte(s.chatMessage.createdAt, until)),
	);
}

function selectOrgUserMessages<T extends SQLiteSelect>(query: T, orgId: string | Column, since: Date, filter?: SQL) {
	return query
		.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
		.innerJoin(s.project, eq(s.chat.projectId, s.project.id))
		.where(
			and(
				eq(s.project.orgId, orgId),
				eq(s.chatMessage.role, 'user'),
				gte(s.chatMessage.createdAt, since),
				filter,
			),
		);
}

/** The providers usage can be filtered by: a decision-only vendor shows in the totals but is not one of them. */
export const getUsedProviders = async (projectId: string, userId?: string): Promise<LlmProvider[]> => {
	const [messageRows, inferenceRows] = await Promise.all([
		db
			.selectDistinct({ provider: s.chatMessage.llmProvider })
			.from(s.chatMessage)
			.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
			.where(
				and(
					eq(s.chat.projectId, projectId),
					isNotNull(s.chatMessage.llmProvider),
					userId ? eq(MESSAGE_SENDER_EXPR, userId) : undefined,
				),
			)
			.execute(),
		db
			.selectDistinct({ provider: s.llmInference.llmProvider })
			.from(s.llmInference)
			.where(and(eq(s.llmInference.projectId, projectId), userId ? eq(s.llmInference.userId, userId) : undefined))
			.execute(),
	]);

	return [
		...new Set(
			[...messageRows, ...inferenceRows]
				.map((row) => row.provider)
				.filter((provider): provider is LlmProvider => !!provider && isLlmProvider(provider)),
		),
	];
};

/**
 * What a chat has cost so far: its messages and the inferences run for it (subagents, compaction, titles...).
 * Null when one of them ran on a model with no price, since a partial total would understate it.
 */
export const getChatCost = async (projectId: string, chatId: string): Promise<number | null> => {
	const costTable = await buildCostValuesTable(projectId);
	const [messageCost, inferenceCost] = await Promise.all([
		sumChatMessageCost(chatId, costTable),
		sumChatInferenceCost(chatId, costTable),
	]);
	if (Number(messageCost.unpricedCount) + Number(inferenceCost.unpricedCount) > 0) {
		return null;
	}
	return Number(messageCost.totalCost) + Number(inferenceCost.totalCost);
};

async function sumChatMessageCost(chatId: string, costTable: SQL): Promise<ChatCostRow> {
	const costLookup = messageCostLookup(costTable);
	const [row] = await db
		.select({
			totalCost: sql<number>`coalesce(sum(${TOTAL_COST_EXPR}), 0)`,
			unpricedCount: countUnpricedRows(s.chatMessage.totalTokens),
		})
		.from(s.chatMessage)
		.leftJoin(costLookup.table, costLookup.joinCondition)
		.where(eq(s.chatMessage.chatId, chatId))
		.execute();
	return row ?? EMPTY_CHAT_COST;
}

async function sumChatInferenceCost(chatId: string, costTable: SQL): Promise<ChatCostRow> {
	const costLookup = inferenceCostLookup(costTable);
	const [row] = await db
		.select({
			totalCost: sql<number>`coalesce(sum(${costLookup.totalCost}), 0)`,
			unpricedCount: countUnpricedRows(s.llmInference.totalTokens),
		})
		.from(s.llmInference)
		.leftJoin(costLookup.table, costLookup.joinCondition)
		.where(eq(s.llmInference.chatId, chatId))
		.execute();
	return row ?? EMPTY_CHAT_COST;
}

function countUnpricedRows(totalTokens: Column): SQL<number> {
	return sql<number>`coalesce(sum(case when coalesce(${totalTokens}, 0) > 0 and cost_lookup.provider is null then 1 else 0 end), 0)`;
}

function normalizeMessageUsageRow(row: {
	date: string;
	messageCount: unknown;
	webMessageCount: unknown;
	automationEditorMessageCount: unknown;
	contextEditorMessageCount: unknown;
	automationMessageCount: unknown;
	slackMessageCount: unknown;
	teamsMessageCount: unknown;
	telegramMessageCount: unknown;
	mattermostMessageCount: unknown;
	discordMessageCount: unknown;
	whatsappMessageCount: unknown;
	adminMessageCount: unknown;
	mcpMessageCount: unknown;
	contextRecommendationsMessageCount: unknown;
	testMessageCount: unknown;
	inputNoCacheTokens: unknown;
	inputCacheReadTokens: unknown;
	inputCacheWriteTokens: unknown;
	outputTotalTokens: unknown;
	totalTokens: unknown;
	inputNoCacheCost: unknown;
	inputCacheReadCost: unknown;
	inputCacheWriteCost: unknown;
	outputCost: unknown;
}): UsageRecord {
	const inputNoCacheCost = Number(row.inputNoCacheCost ?? 0);
	const inputCacheReadCost = Number(row.inputCacheReadCost ?? 0);
	const inputCacheWriteCost = Number(row.inputCacheWriteCost ?? 0);
	const outputCost = Number(row.outputCost ?? 0);

	return {
		date: row.date,
		messageCount: Number(row.messageCount ?? 0),
		webMessageCount: Number(row.webMessageCount ?? 0),
		automationEditorMessageCount: Number(row.automationEditorMessageCount ?? 0),
		contextEditorMessageCount: Number(row.contextEditorMessageCount ?? 0),
		automationMessageCount: Number(row.automationMessageCount ?? 0),
		slackMessageCount: Number(row.slackMessageCount ?? 0),
		teamsMessageCount: Number(row.teamsMessageCount ?? 0),
		telegramMessageCount: Number(row.telegramMessageCount ?? 0),
		mattermostMessageCount: Number(row.mattermostMessageCount ?? 0),
		discordMessageCount: Number(row.discordMessageCount ?? 0),
		whatsappMessageCount: Number(row.whatsappMessageCount ?? 0),
		adminMessageCount: Number(row.adminMessageCount ?? 0),
		mcpMessageCount: Number(row.mcpMessageCount ?? 0),
		contextRecommendationsMessageCount: Number(row.contextRecommendationsMessageCount ?? 0),
		testMessageCount: Number(row.testMessageCount ?? 0),
		inputNoCacheTokens: Number(row.inputNoCacheTokens ?? 0),
		inputCacheReadTokens: Number(row.inputCacheReadTokens ?? 0),
		inputCacheWriteTokens: Number(row.inputCacheWriteTokens ?? 0),
		outputTotalTokens: Number(row.outputTotalTokens ?? 0),
		totalTokens: Number(row.totalTokens ?? 0),
		inputNoCacheCost,
		inputCacheReadCost,
		inputCacheWriteCost,
		outputCost,
		totalCost: inputNoCacheCost + inputCacheReadCost + inputCacheWriteCost + outputCost,
	};
}

function normalizeUserUsageRow(row: {
	date: string;
	userName: string;
	messageCount: unknown;
	totalTokens: unknown;
	totalCost: unknown;
}): UsageByUserRow {
	return {
		date: row.date,
		userName: row.userName,
		messageCount: Number(row.messageCount ?? 0),
		totalTokens: Number(row.totalTokens ?? 0),
		totalCost: Number(row.totalCost ?? 0),
	};
}

function groupUsageByDate(
	rows: UsageByUserRow[],
	period: UsagePeriodRange,
	granularity: Granularity,
): UsageByUserRecord[] {
	const usersByDate = new Map<string, UserUsageBreakdown[]>();
	for (const { date, ...user } of rows) {
		const users = usersByDate.get(date) ?? [];
		users.push(user);
		usersByDate.set(date, users);
	}

	return generateDateSeries(period, granularity).map((date) => ({ date, users: usersByDate.get(date) ?? [] }));
}

function buildUsageWhereConditions(projectId: string, filter: UsageFilter, userId?: string) {
	const { period, provider } = filter;
	const lookbackTs = getLookbackTimestamp(period);
	const messageLookbackFilter =
		dbConfig.dialect === Dialect.Postgres
			? sql`${s.chatMessage.createdAt} >= ${new Date(lookbackTs).toISOString()}`
			: sql`${s.chatMessage.createdAt} >= ${lookbackTs}`;
	const inferenceLookbackFilter =
		dbConfig.dialect === Dialect.Postgres
			? sql`${s.llmInference.createdAt} >= ${new Date(lookbackTs).toISOString()}`
			: sql`${s.llmInference.createdAt} >= ${lookbackTs}`;

	const messageWhereConditions = [eq(s.chat.projectId, projectId), messageLookbackFilter];
	const inferenceWhereConditions = [eq(s.llmInference.projectId, projectId), inferenceLookbackFilter];
	if (provider) {
		messageWhereConditions.push(sql`${MESSAGE_USAGE_PROVIDER_EXPR} = ${provider}`);
		inferenceWhereConditions.push(eq(s.llmInference.llmProvider, provider));
	}
	if (filter.llmConfigIds?.length) {
		messageWhereConditions.push(inArray(MESSAGE_USAGE_LLM_CONFIG_EXPR, filter.llmConfigIds));
		inferenceWhereConditions.push(inArray(s.llmInference.llmConfigId, filter.llmConfigIds));
	}
	if (userId) {
		messageWhereConditions.push(eq(MESSAGE_SENDER_EXPR, userId));
		inferenceWhereConditions.push(eq(s.llmInference.userId, userId));
	} else {
		addUserNameFilter(messageWhereConditions, filter.userNames);
		addUserNameFilter(inferenceWhereConditions, filter.userNames);
	}
	addSourceFilter(messageWhereConditions, filter.sources);
	addInferenceSourceFilter(inferenceWhereConditions, filter.sources);

	return { messageWhereConditions, inferenceWhereConditions };
}

function addUserNameFilter(whereConditions: SQL<unknown>[], userNames: string[] | undefined) {
	const names = userNames?.filter(Boolean) ?? [];
	if (names.length === 0) {
		return;
	}

	const expr = or(...names.map((name) => eq(s.user.name, name)));
	if (expr) {
		whereConditions.push(expr);
	}
}

function addSourceFilter(whereConditions: SQL<unknown>[], sources: UsageSource[] | undefined) {
	addSourceCondition(whereConditions, MESSAGE_USAGE_SOURCE_EXPR, sources);
}

function addInferenceSourceFilter(whereConditions: SQL<unknown>[], sources: UsageSource[] | undefined) {
	addSourceCondition(whereConditions, INFERENCE_USAGE_SOURCE_EXPR, sources);
}

/** Without an explicit source selection, sources such as test runs are left out so they don't inflate real usage. */
function addSourceCondition(
	whereConditions: SQL<unknown>[],
	sourceExpr: SQL<UsageSource | null>,
	sources: UsageSource[] | undefined,
) {
	const expr = sources?.length
		? or(...sources.map((source) => eq(sourceExpr, source)))
		: notInArray(sql`coalesce(${sourceExpr}, '')`, HIDDEN_BY_DEFAULT_USAGE_SOURCES);
	if (expr) {
		whereConditions.push(expr);
	}
}

/** A user message has no model of its own, so it takes the value of the assistant reply that answered it. */
function replyValueForUserMessage<T>(column: Column): SQL<T> {
	const replyColumn = sql`next_message.${sql.identifier(column.name)}`;
	return sql<T>`case
	when ${s.chatMessage.role} = 'user' then (
		select ${replyColumn}
		from chat_message as next_message
		where next_message.chat_id = ${s.chatMessage.chatId}
			and next_message.role = 'assistant'
			and ${replyColumn} is not null
			and next_message.created_at > ${s.chatMessage.createdAt}
			and not exists (
				select 1
				from chat_message as next_user_message
				where next_user_message.chat_id = ${s.chatMessage.chatId}
					and next_user_message.role = 'user'
					and next_user_message.created_at > ${s.chatMessage.createdAt}
					and next_user_message.created_at < next_message.created_at
			)
		order by next_message.created_at asc
		limit 1
	)
	else ${column}
end`;
}

export function getDateExpr(field: SQLWrapper, granularity: Granularity): SQL<string> {
	if (dbConfig.dialect === Dialect.Postgres) {
		const format = sql.raw(`'${pgFormats[granularity]}'`);
		return sql<string>`to_char(${field}, ${format})`;
	} else {
		const format = sql.raw(`'${sqliteFormats[granularity]}'`);
		return sql<string>`strftime(${format}, ${field} / 1000, 'unixepoch')`;
	}
}

function costLookupJoin(provider: SQLWrapper, modelId: SQLWrapper, llmConfigId: SQLWrapper): SQL {
	return sql`cost_lookup.provider = ${provider}
		AND cost_lookup.model_id = ${modelId}
		AND cost_lookup.llm_config_id = coalesce(${llmConfigId}, '')`;
}

/** Build a SQL values table with cost-per-million for each provider, model and credential. */
async function buildCostValuesTable(projectId: string): Promise<SQL> {
	const tuples = await getCostLookupTuples(projectId);

	if (dbConfig.dialect === Dialect.Postgres) {
		const rows = tuples.map(tupleToValuesRow);
		return sql`(VALUES ${sql.join(rows, sql`, `)}) AS cost_lookup(${sql.raw(COST_COLS.join(', '))})`;
	} else {
		const rows = tuples.map(tupleToSqliteValuesRow);
		const columns = COST_COLS.map((column, index) => `column${index + 1} AS ${column}`).join(', ');
		return sql`(SELECT ${sql.raw(columns)} FROM (VALUES ${sql.join(rows, sql`, `)})) AS cost_lookup`;
	}
}

export async function getCostLookupTuples(projectId: string): Promise<CostLookupTuple[]> {
	const [usedModels, availableModels, declaredSources, retainedConfigs] = await Promise.all([
		getProjectUsedModels(projectId),
		getProjectAvailableModels(projectId),
		getProjectDeclaredModels(projectId),
		getAllProjectLlmConfigs(projectId),
	]);
	const declaredPrices = new Map<string, ModelCosts | undefined>(
		[...getCatalogueModels(), ...usedModels, ...availableModels].map((model) => [costKey(model), undefined]),
	);
	const legacyCredentialPrices = new Set<string>();
	for (const config of retainedConfigs) {
		for (const model of config.customModels) {
			const legacyKey = costKey({ provider: config.provider, modelId: model.id });
			declaredPrices.set(
				costKey({ provider: config.provider, modelId: model.id, llmConfigId: config.id }),
				model.costPerM,
			);
			if (!legacyCredentialPrices.has(legacyKey)) {
				declaredPrices.set(legacyKey, model.costPerM);
				legacyCredentialPrices.add(legacyKey);
			}
		}
	}

	for (const { provider, llmConfigId, models } of declaredSources) {
		for (const model of models) {
			declaredPrices.set(costKey({ provider, modelId: model.id, llmConfigId }), model.costPerM);
		}
	}

	const tuples = [...declaredPrices].flatMap(([key, declared]) => {
		const [provider, modelId, llmConfigId] = key.split('\u0000') as [PricedProvider, string, string];
		const prices = resolveModelPrices(provider, modelId, declared);
		return prices ? [toCostLookupTuple(provider, modelId, llmConfigId, prices)] : [];
	});
	return tuples.length > 0 ? tuples : [toCostLookupTuple('', '', '', {})];
}

function getCatalogueModels(): ProjectModel[] {
	return [...listModels(PROVIDER_META), ...listModels(DECISION_PROVIDER_META)];
}

function listModels(catalogue: Record<string, { models: readonly { id: string }[] }>): ProjectModel[] {
	return Object.entries(catalogue).flatMap(([provider, meta]) =>
		meta.models.map((model) => ({ provider: provider as PricedProvider, modelId: model.id })),
	);
}

/**
 * Cached because budget checks build the cost lookup on every message. Models used since the cache was filled are read
 * fresh, since a credential can run a model outside its picker, such as a summary model; the window starts one TTL
 * earlier to absorb clock skew between the app and the database.
 */
async function getProjectUsedModels(projectId: string): Promise<ProjectModel[]> {
	const cached = usedModelsCache.get(projectId);
	if (cached && cached.expiresAt > Date.now()) {
		const [models, recentModels] = await Promise.all([
			cached.models,
			queryProjectUsedModels(projectId, cached.since),
		]);
		return [...models, ...recentModels];
	}
	evictExpiredUsedModels();
	const since = new Date(Date.now() - USED_MODELS_CACHE_TTL_MS);
	const models = queryProjectUsedModels(projectId);
	usedModelsCache.set(projectId, { expiresAt: Date.now() + USED_MODELS_CACHE_TTL_MS, since, models });
	models.catch(() => usedModelsCache.delete(projectId));
	return models;
}

function evictExpiredUsedModels(): void {
	const now = Date.now();
	for (const [projectId, entry] of usedModelsCache) {
		if (entry.expiresAt <= now) {
			usedModelsCache.delete(projectId);
		}
	}
}

async function queryProjectUsedModels(projectId: string, since?: Date): Promise<ProjectModel[]> {
	const [messageModels, inferenceModels] = await Promise.all([
		db
			.selectDistinct({
				provider: s.chatMessage.llmProvider,
				modelId: s.chatMessage.llmModelId,
				llmConfigId: s.chatMessage.llmConfigId,
			})
			.from(s.chatMessage)
			.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
			.where(
				and(
					eq(s.chat.projectId, projectId),
					isNotNull(s.chatMessage.llmModelId),
					since && gte(s.chatMessage.createdAt, since),
				),
			)
			.execute(),
		db
			.selectDistinct({
				provider: s.llmInference.llmProvider,
				modelId: s.llmInference.llmModelId,
				llmConfigId: s.llmInference.llmConfigId,
			})
			.from(s.llmInference)
			.where(and(eq(s.llmInference.projectId, projectId), since && gte(s.llmInference.createdAt, since)))
			.execute(),
	]);
	const models: ProjectModel[] = [];
	for (const { provider, modelId, llmConfigId } of [...messageModels, ...inferenceModels]) {
		if (provider && modelId) {
			models.push({ provider, modelId, ...(llmConfigId && { llmConfigId }) });
		}
	}
	return models;
}

function costKey({ provider, modelId, llmConfigId }: ProjectModel): string {
	return `${provider}\u0000${modelId}\u0000${llmConfigId ?? ''}`;
}

function toCostLookupTuple(
	provider: string,
	modelId: string,
	llmConfigId: string,
	prices: ModelCosts,
): CostLookupTuple {
	return [
		provider,
		modelId,
		llmConfigId,
		prices.inputNoCache ?? 0,
		prices.inputCacheRead ?? 0,
		prices.inputCacheWrite ?? 0,
		prices.output ?? 0,
	];
}

function tupleToValuesRow(tuple: CostLookupTuple): SQL {
	return sql`(${tuple[0]}::text, ${tuple[1]}::text, ${tuple[2]}::text, ${tuple[3]}::double precision, ${tuple[4]}::double precision, ${tuple[5]}::double precision, ${tuple[6]}::double precision)`;
}

function tupleToSqliteValuesRow(tuple: CostLookupTuple): SQL {
	return sql`(${tuple[0]}, ${tuple[1]}, ${tuple[2]}, ${tuple[3]}, ${tuple[4]}, ${tuple[5]}, ${tuple[6]})`;
}
