import { and, asc, count, eq, gte, inArray, isNotNull, isNull, lt, or, sql, type SQLWrapper, sum } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';
import { runStepsInTransaction, type Steps, write } from '../db/query-steps';
import { MESSAGE_SENDER_EXPR } from '../queries/usage.queries';
import type { MessageSource } from '../types/chat';
import {
	EMPTY_MEMBER_SIGNALS,
	type MemberSignals,
	type WrappedDeck,
	type WrappedMemberStats,
	type WrappedSummary,
} from './types';

/** Sources where a human typed the prompt; the others are written by automations, other AIs or canned buttons. */
const HUMAN_PROMPT_SOURCES: MessageSource[] = [
	'web',
	'slack',
	'teams',
	'telegram',
	'mattermost',
	'discord',
	'whatsapp',
];

/** Human prompts plus prompts sent from another AI client through nao's MCP server: what counts as activity. */
const ACTIVITY_SOURCES: MessageSource[] = [...HUMAN_PROMPT_SOURCES, 'mcp'];

const SESSION_GAP_MS = 30 * 60_000;
const READING_MINUTES_PER_PROMPT = 5;
/** In shared chats a tool call belongs to the prompt that started its turn, not every participant. */
const TURN_SENDER = sql<string | null>`(
	select case when prompt.source in ${ACTIVITY_SOURCES} and prompt.superseded_at is null
		then coalesce(prompt.sender_user_id, ${s.chat.userId}) end
	from chat_message as prompt
	where prompt.chat_id = ${s.chatMessage.chatId} and prompt.role = 'user'
		and prompt.created_at <= ${s.chatMessage.createdAt}
	order by prompt.created_at desc, prompt.id desc limit 1
)`;

export interface PromptWindow {
	start: Date;
	end: Date;
}

export interface ActivityPrompt {
	userId: string;
	chatId: string;
	createdAt: Date;
	source: MessageSource | null;
}

export interface ToolCall {
	chatId: string;
	userId: string;
	createdAt: Date;
	toolName: string;
	toolInput: unknown;
}

export interface ChatTokens {
	chatId: string;
	userId: string;
	tokens: number;
}

export interface StoryViews {
	id: string;
	custom: boolean;
	title: string;
	views: number;
}

export interface StoredWrappedDeck {
	orgId: string;
	userId: string;
	year: number;
	windowEnd: Date;
	deck: WrappedDeck;
}

/**
 * Every active member's headline numbers for the window, counted in one query.
 * Hours are an estimate: the gaps of at most 30 minutes between their prompts, plus 5 minutes per prompt to read the answer.
 * A top % is the share of active members who reach at least the member's value, rounded up.
 */
export const listOrgWrappedStats = async (orgId: string, window: PromptWindow): Promise<WrappedMemberStats[]> => {
	const prompts = db.$with('wrapped_prompts').as(
		db
			.select({
				userId: sql<string>`${MESSAGE_SENDER_EXPR}`.as('user_id'),
				chatId: sql<string>`${s.chatMessage.chatId}`.as('chat_id'),
				createdAtMs: epochMs(s.chatMessage.createdAt).as('created_at_ms'),
			})
			.from(s.chatMessage)
			.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
			.innerJoin(s.project, eq(s.chat.projectId, s.project.id))
			.where(humanPromptsOfOrg(orgId, window, ACTIVITY_SOURCES)),
	);
	const gaps = db.$with('wrapped_gaps').as(
		db
			.select({
				userId: sql<string>`${prompts.userId}`.as('gap_user_id'),
				gapMs: sql<number>`${prompts.createdAtMs} - lag(${prompts.createdAtMs}) over (partition by ${prompts.userId} order by ${prompts.createdAtMs})`.as(
					'gap_ms',
				),
			})
			.from(prompts),
	);
	const activeTime = db.$with('wrapped_active_time').as(
		db
			.select({
				userId: sql<string>`${gaps.userId}`.as('active_user_id'),
				activeMs:
					sql<number>`sum(case when ${gaps.gapMs} <= ${SESSION_GAP_MS} then ${gaps.gapMs} else 0 end)`.as(
						'active_ms',
					),
			})
			.from(gaps)
			.groupBy(sql`${gaps.userId}`),
	);
	const sqlCalls = db.$with('wrapped_sql_calls').as(
		db
			.select({ userId: TURN_SENDER.as('sql_user_id') })
			.from(s.messagePart)
			.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
			.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
			.where(
				and(
					inArray(s.chatMessage.chatId, db.select({ chatId: prompts.chatId }).from(prompts)),
					eq(s.messagePart.toolName, 'execute_sql'),
					eq(s.messagePart.toolState, 'output-available'),
					isNull(s.chatMessage.supersededAt),
					gte(s.chatMessage.createdAt, window.start),
					lt(s.chatMessage.createdAt, window.end),
				),
			),
	);
	const memberSqlQueries = db.$with('wrapped_member_sql_queries').as(
		db
			.select({
				userId: sql`${sqlCalls.userId}`.as('sql_member_id'),
				queries: sql<number>`count(*)`.as('member_queries'),
			})
			.from(sqlCalls)
			.groupBy(sql`${sqlCalls.userId}`),
	);
	const members = db.$with('wrapped_members').as(
		db
			.select({
				userId: prompts.userId,
				messages: sql<number>`count(*)`.as('messages'),
				conversations: sql<number>`count(distinct ${prompts.chatId})`.as('conversations'),
			})
			.from(prompts)
			.groupBy(sql`${prompts.userId}`),
	);
	const memberStats = db.$with('wrapped_member_stats').as(
		db
			.select({
				userId: sql<string>`${members.userId}`.as('member_id'),
				messages: sql<number>`${members.messages}`.as('member_messages'),
				conversations: sql<number>`${members.conversations}`.as('member_conversations'),
				sqlQueries: sql<number>`coalesce(${memberSqlQueries.queries}, 0)`.as('member_sql_queries'),
				hours: sql<number>`cast(round((coalesce(${activeTime.activeMs}, 0) / 60000.0 + ${members.messages} * ${READING_MINUTES_PER_PROMPT}) / 60.0) as integer)`.as(
					'member_hours',
				),
			})
			.from(members)
			.leftJoin(activeTime, sql`${activeTime.userId} = ${members.userId}`)
			.leftJoin(memberSqlQueries, sql`${memberSqlQueries.userId} = ${members.userId}`),
	);

	const rows = await db
		.with(prompts, gaps, activeTime, sqlCalls, memberSqlQueries, members, memberStats)
		.select({
			userId: memberStats.userId,
			messages: sql`${memberStats.messages}`.mapWith(Number),
			conversations: sql`${memberStats.conversations}`.mapWith(Number),
			sqlQueries: sql`${memberStats.sqlQueries}`.mapWith(Number),
			hours: sql`${memberStats.hours}`.mapWith(Number),
			messagesTop: topPercentOf(memberStats.messages),
			sqlQueriesTop: topPercentOf(memberStats.sqlQueries),
			hoursTop: topPercentOf(memberStats.hours),
			conversationsTop: topPercentOf(memberStats.conversations),
			messagesRank: rankOf(memberStats.messages),
			sqlQueriesRank: rankOf(memberStats.sqlQueries),
			hoursRank: rankOf(memberStats.hours),
			conversationsRank: rankOf(memberStats.conversations),
		})
		.from(memberStats);
	return rows.map(
		({
			messagesTop,
			sqlQueriesTop,
			hoursTop,
			conversationsTop,
			messagesRank,
			sqlQueriesRank,
			hoursRank,
			conversationsRank,
			...stats
		}) => ({
			...stats,
			topPct: {
				messages: messagesTop,
				sqlQueries: sqlQueriesTop,
				hours: hoursTop,
				conversations: conversationsTop,
			},
			rank: {
				messages: messagesRank,
				sqlQueries: sqlQueriesRank,
				hours: hoursRank,
				conversations: conversationsRank,
			},
		}),
	);
};

/** Members tied on the value share the rank, so the count runs up to the last of them. */
function topPercentOf(value: SQLWrapper) {
	return sql`(100 * count(*) over (order by ${value} desc) + count(*) over () - 1) / count(*) over ()`.mapWith(
		Number,
	);
}

function rankOf(value: SQLWrapper) {
	return sql`rank() over (order by ${value} desc)`.mapWith(Number);
}

/** How many decks the org froze for the year, and whether the member has one among them. */
export const countWrappedDecks = async (
	orgId: string,
	year: number,
	userId?: string,
): Promise<{ decks: number; mine: number }> => {
	const [row] = await db
		.select({
			decks: sql`count(*)`.mapWith(Number),
			mine: sql`coalesce(sum(case when ${s.wrappedDeck.userId} = ${userId ?? null} then 1 else 0 end), 0)`.mapWith(
				Number,
			),
		})
		.from(s.wrappedDeck)
		.where(and(eq(s.wrappedDeck.orgId, orgId), eq(s.wrappedDeck.year, year)));
	return row;
};

export const hasActivityPrompt = async (orgId: string, userId: string, window: PromptWindow): Promise<boolean> => {
	const rows = await db
		.select({ id: s.chatMessage.id })
		.from(s.chatMessage)
		.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
		.innerJoin(s.project, eq(s.chat.projectId, s.project.id))
		.where(and(humanPromptsOfOrg(orgId, window, ACTIVITY_SOURCES), eq(MESSAGE_SENDER_EXPR, userId)))
		.limit(1);
	return rows.length > 0;
};

export const getStoredWrappedDeck = async (
	orgId: string,
	userId: string,
	year: number,
): Promise<WrappedDeck | null> => {
	const [row] = await db
		.select({ deck: s.wrappedDeck.deck, summary: s.wrappedDeck.summary })
		.from(s.wrappedDeck)
		.where(and(eq(s.wrappedDeck.orgId, orgId), eq(s.wrappedDeck.userId, userId), eq(s.wrappedDeck.year, year)));
	return row ? { ...row.deck, summary: row.summary ?? null } : null;
};

/** Keeps the first summary written for the deck, so two tabs opening it at once agree. */
export const saveWrappedSummary = async (
	orgId: string,
	userId: string,
	year: number,
	summary: WrappedSummary,
): Promise<void> => {
	await db
		.update(s.wrappedDeck)
		.set({ summary })
		.where(
			and(
				eq(s.wrappedDeck.orgId, orgId),
				eq(s.wrappedDeck.userId, userId),
				eq(s.wrappedDeck.year, year),
				isNull(s.wrappedDeck.summary),
			),
		);
};

/** The org project the member chatted in last: its LLM settings write their summary. */
export const getMemberLastProjectId = async (orgId: string, userId: string): Promise<string | null> => {
	const [row] = await db
		.select({ projectId: s.chat.projectId })
		.from(s.chatMessage)
		.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
		.innerJoin(s.project, eq(s.chat.projectId, s.project.id))
		.where(
			and(
				eq(s.project.orgId, orgId),
				isNull(s.project.deactivatedAt),
				isNull(s.chat.deletedAt),
				eq(MESSAGE_SENDER_EXPR, userId),
			),
		)
		.orderBy(sql`${s.chatMessage.createdAt} desc`)
		.limit(1);
	return row?.projectId ?? null;
};

export interface MemberWrappedDeck extends StoredWrappedDeck {
	name: string;
	email: string;
	createdAt: Date;
}

export const listWrappedDecks = async (orgId: string, year: number): Promise<MemberWrappedDeck[]> =>
	db
		.select({
			orgId: s.wrappedDeck.orgId,
			userId: s.wrappedDeck.userId,
			year: s.wrappedDeck.year,
			windowEnd: s.wrappedDeck.windowEnd,
			deck: s.wrappedDeck.deck,
			createdAt: s.wrappedDeck.createdAt,
			name: s.user.name,
			email: s.user.email,
		})
		.from(s.wrappedDeck)
		.innerJoin(s.user, eq(s.wrappedDeck.userId, s.user.id))
		.where(and(eq(s.wrappedDeck.orgId, orgId), eq(s.wrappedDeck.year, year)));

/** In one transaction: a freeze that fails halfway saves no deck, so the next request freezes the org again. */
export const saveWrappedDecks = async (decks: StoredWrappedDeck[]): Promise<void> =>
	runStepsInTransaction(() => insertWrappedDecks(decks));

/** Swaps the org's decks for the year in one transaction, so a failed save keeps the previous ones. */
export const replaceWrappedDecks = async (orgId: string, year: number, decks: StoredWrappedDeck[]): Promise<void> =>
	runStepsInTransaction(function* () {
		yield* write((executor) =>
			executor.delete(s.wrappedDeck).where(and(eq(s.wrappedDeck.orgId, orgId), eq(s.wrappedDeck.year, year))),
		);
		yield* insertWrappedDecks(decks);
	});

function* insertWrappedDecks(decks: StoredWrappedDeck[]): Steps<void> {
	for (let start = 0; start < decks.length; start += 200) {
		const batch = decks.slice(start, start + 200);
		yield* write((executor) => executor.insert(s.wrappedDeck).values(batch).onConflictDoNothing());
	}
}

/** One text per prompt, its text parts joined in order. */
export const getUserPromptTexts = async (orgId: string, userId: string, window: PromptWindow): Promise<string[]> => {
	const rows = await db
		.select({ messageId: s.messagePart.messageId, text: s.messagePart.text })
		.from(s.messagePart)
		.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
		.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
		.innerJoin(s.project, eq(s.chat.projectId, s.project.id))
		.where(and(humanPromptsOfOrg(orgId, window), eq(MESSAGE_SENDER_EXPR, userId), eq(s.messagePart.type, 'text')))
		.orderBy(asc(s.chatMessage.createdAt), asc(s.messagePart.order));

	const partsByMessage = new Map<string, string[]>();
	for (const row of rows) {
		partsByMessage.set(row.messageId, [...(partsByMessage.get(row.messageId) ?? []), row.text ?? '']);
	}
	return [...partsByMessage.values()].map((parts) => parts.join('\n'));
};

export const listOrgActivityPrompts = async (orgId: string, window: PromptWindow): Promise<ActivityPrompt[]> =>
	db
		.select({
			userId: MESSAGE_SENDER_EXPR,
			chatId: s.chatMessage.chatId,
			createdAt: s.chatMessage.createdAt,
			source: s.chatMessage.source,
		})
		.from(s.chatMessage)
		.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
		.innerJoin(s.project, eq(s.chat.projectId, s.project.id))
		.where(humanPromptsOfOrg(orgId, window, ACTIVITY_SOURCES));

/** Tool calls that succeeded in the window, in the given chats. */
export const listToolCalls = async (
	chatIds: string[],
	toolNames: string[],
	window: PromptWindow,
): Promise<ToolCall[]> => {
	const rows = await inBatches(chatIds, (batch) =>
		db
			.select({
				chatId: s.chatMessage.chatId,
				userId: TURN_SENDER,
				createdAt: s.chatMessage.createdAt,
				toolName: s.messagePart.toolName,
				toolInput: s.messagePart.toolInput,
			})
			.from(s.messagePart)
			.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
			.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
			.where(
				and(
					inArray(s.chatMessage.chatId, batch),
					inArray(s.messagePart.toolName, toolNames),
					eq(s.messagePart.toolState, 'output-available'),
					isNull(s.chatMessage.supersededAt),
					gte(s.chatMessage.createdAt, window.start),
					lt(s.chatMessage.createdAt, window.end),
				),
			),
	);
	return rows.flatMap((row) =>
		row.userId && row.toolName ? [{ ...row, userId: row.userId, toolName: row.toolName }] : [],
	);
};

export const listChatTokens = async (chatIds: string[], window: PromptWindow): Promise<ChatTokens[]> => {
	const rows = await inBatches(chatIds, (batch) =>
		db
			.select({ chatId: s.chat.id, userId: s.chat.userId, tokens: sum(s.chatMessage.totalTokens) })
			.from(s.chatMessage)
			.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
			.where(
				and(
					inArray(s.chat.id, batch),
					isNull(s.chatMessage.supersededAt),
					gte(s.chatMessage.createdAt, window.start),
					lt(s.chatMessage.createdAt, window.end),
				),
			)
			.groupBy(s.chat.id, s.chat.userId),
	);
	return rows.map((row) => ({ ...row, tokens: Number(row.tokens ?? 0) }));
};

export const countAutomationRunsByUser = async (orgId: string, window: PromptWindow): Promise<Map<string, number>> => {
	const rows = await db
		.select({ userId: s.automation.userId, runs: count() })
		.from(s.automationRun)
		.innerJoin(s.automation, eq(s.automationRun.automationId, s.automation.id))
		.innerJoin(s.project, eq(s.automation.projectId, s.project.id))
		.where(
			and(
				eq(s.project.orgId, orgId),
				gte(s.automationRun.startedAt, window.start),
				lt(s.automationRun.startedAt, window.end),
			),
		)
		.groupBy(s.automation.userId);
	return new Map(rows.map((row) => [row.userId, Number(row.runs)]));
};

/**
 * What each org member did in the window besides prompting: MCP calls, stories and their versions, shares, page views,
 * downloads, whose stories they read and who read theirs, automations, failed tool calls and rated answers.
 * A story belongs to its chat's owner when it has no user; errors and ratings belong to the chat's owner.
 */
export const listMemberSignals = async (orgId: string, window: PromptWindow): Promise<Map<string, MemberSignals>> => {
	const storyOwner = sql<string>`coalesce(${s.story.userId}, ${s.chat.userId})`;
	const storyProject = eq(s.project.id, sql`coalesce(${s.story.projectId}, ${s.chat.projectId})`);
	const ofOrg = eq(s.project.orgId, orgId);
	const inWindow = (column: SQLWrapper) => and(gte(column, window.start), lt(column, window.end));
	const countIf = (condition: SQLWrapper) =>
		sql<number>`sum(case when ${condition} then 1 else 0 end)`.mapWith(Number);

	const [mcpCalls, storiesByChat, versionsByStory, shares, events, storyReads, automations, toolErrors, feedback] =
		await Promise.all([
			db
				.select({ userId: s.mcpCallLog.userId, value: count() })
				.from(s.mcpCallLog)
				.innerJoin(s.project, eq(s.mcpCallLog.projectId, s.project.id))
				.where(and(ofOrg, inWindow(s.mcpCallLog.calledAt)))
				.groupBy(s.mcpCallLog.userId),
			db
				.select({ userId: storyOwner, chatId: s.story.chatId, stories: count() })
				.from(s.story)
				.leftJoin(s.chat, eq(s.story.chatId, s.chat.id))
				.innerJoin(s.project, storyProject)
				.where(and(ofOrg, isNull(s.story.archivedAt), inWindow(s.story.createdAt)))
				.groupBy(storyOwner, s.story.chatId),
			db
				.select({ userId: storyOwner, versions: count() })
				.from(s.storyVersion)
				.innerJoin(s.story, eq(s.storyVersion.storyId, s.story.id))
				.leftJoin(s.chat, eq(s.story.chatId, s.chat.id))
				.innerJoin(s.project, storyProject)
				.where(and(ofOrg, inWindow(s.storyVersion.createdAt)))
				.groupBy(storyOwner, s.story.id),
			db
				.select({ userId: s.sharedStory.userId, value: count() })
				.from(s.sharedStory)
				.innerJoin(s.project, eq(s.sharedStory.projectId, s.project.id))
				.where(and(ofOrg, inWindow(s.sharedStory.createdAt)))
				.groupBy(s.sharedStory.userId),
			db
				.select({
					userId: sql<string>`${s.analyticsEvent.actorUserId}`,
					pageViews: countIf(eq(s.analyticsEvent.type, 'page_view')),
					downloads: countIf(eq(s.analyticsEvent.type, 'download')),
				})
				.from(s.analyticsEvent)
				.innerJoin(s.project, eq(s.analyticsEvent.projectId, s.project.id))
				.where(and(ofOrg, inWindow(s.analyticsEvent.createdAt), isNotNull(s.analyticsEvent.actorUserId)))
				.groupBy(s.analyticsEvent.actorUserId),
			db
				.select({ viewerId: sql<string>`${s.analyticsEvent.actorUserId}`, ownerId: storyOwner, views: count() })
				.from(s.analyticsEvent)
				.innerJoin(s.project, eq(s.analyticsEvent.projectId, s.project.id))
				.leftJoin(s.sharedStory, eq(s.analyticsEvent.sharedStoryId, s.sharedStory.id))
				.innerJoin(
					s.story,
					eq(s.story.id, sql`coalesce(${s.analyticsEvent.storyId}, ${s.sharedStory.storyId})`),
				)
				.leftJoin(s.chat, eq(s.story.chatId, s.chat.id))
				.where(
					and(
						ofOrg,
						inWindow(s.analyticsEvent.createdAt),
						eq(s.analyticsEvent.type, 'page_view'),
						eq(s.analyticsEvent.assetType, 'story'),
						sql`${s.analyticsEvent.actorUserId} <> ${storyOwner}`,
					),
				)
				.groupBy(s.analyticsEvent.actorUserId, storyOwner),
			db
				.select({ userId: s.automation.userId, value: count() })
				.from(s.automation)
				.innerJoin(s.project, eq(s.automation.projectId, s.project.id))
				.where(and(ofOrg, inWindow(s.automation.createdAt)))
				.groupBy(s.automation.userId),
			db
				.select({ userId: s.chat.userId, value: count() })
				.from(s.messagePart)
				.innerJoin(s.chatMessage, eq(s.messagePart.messageId, s.chatMessage.id))
				.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
				.innerJoin(s.project, eq(s.chat.projectId, s.project.id))
				.where(
					and(
						ofOrg,
						eq(s.messagePart.toolState, 'output-error'),
						isNull(s.chat.deletedAt),
						isNull(s.chatMessage.supersededAt),
						inWindow(s.chatMessage.createdAt),
					),
				)
				.groupBy(s.chat.userId),
			db
				.select({ userId: s.chat.userId, value: count() })
				.from(s.messageFeedback)
				.innerJoin(s.chatMessage, eq(s.messageFeedback.messageId, s.chatMessage.id))
				.innerJoin(s.chat, eq(s.chatMessage.chatId, s.chat.id))
				.innerJoin(s.project, eq(s.chat.projectId, s.project.id))
				.where(
					and(
						ofOrg,
						isNull(s.chat.deletedAt),
						isNull(s.chatMessage.supersededAt),
						inWindow(s.messageFeedback.createdAt),
					),
				)
				.groupBy(s.chat.userId),
		]);

	const signals = new Map<string, MemberSignals>();
	const of = (userId: string) => {
		const existing = signals.get(userId) ?? { ...EMPTY_MEMBER_SIGNALS };
		signals.set(userId, existing);
		return existing;
	};
	mcpCalls.forEach((row) => (of(row.userId).mcpCalls = row.value));
	for (const row of storiesByChat) {
		if (!row.userId) {
			continue;
		}
		const member = of(row.userId);
		member.stories += row.stories;
		if (row.chatId !== null) {
			member.maxStoriesOneChat = Math.max(member.maxStoriesOneChat, row.stories);
		}
	}
	for (const row of versionsByStory) {
		if (!row.userId) {
			continue;
		}
		const member = of(row.userId);
		member.storyVersions += row.versions;
		member.storiesWithVersions += 1;
		member.maxVersionsOneStory = Math.max(member.maxVersionsOneStory, row.versions);
	}
	shares.forEach((row) => (of(row.userId).sharedStories = row.value));
	for (const row of events) {
		Object.assign(of(row.userId), { pageViews: row.pageViews, downloads: row.downloads });
	}
	for (const row of storyReads) {
		of(row.viewerId).authorsViewed += 1;
		of(row.ownerId).storyViewers += 1;
		of(row.ownerId).storyViews += row.views;
	}
	automations.forEach((row) => (of(row.userId).automations = row.value));
	toolErrors.forEach((row) => (of(row.userId).toolErrors = row.value));
	feedback.forEach((row) => (of(row.userId).feedback = row.value));
	return signals;
};

/** Each member's stories with their page views by others in the window, most viewed first. */
export const listOrgStoryViews = async (orgId: string, window: PromptWindow): Promise<Map<string, StoryViews[]>> => {
	const storyOwner = sql<string>`coalesce(${s.story.userId}, ${s.chat.userId})`;
	const rows = await db
		.select({
			userId: storyOwner,
			id: s.story.id,
			format: s.story.format,
			title: s.story.title,
			views: count(),
		})
		.from(s.analyticsEvent)
		.innerJoin(s.project, eq(s.analyticsEvent.projectId, s.project.id))
		.leftJoin(s.sharedStory, eq(s.analyticsEvent.sharedStoryId, s.sharedStory.id))
		.innerJoin(s.story, eq(s.story.id, sql`coalesce(${s.analyticsEvent.storyId}, ${s.sharedStory.storyId})`))
		.leftJoin(s.chat, eq(s.story.chatId, s.chat.id))
		.where(
			and(
				eq(s.project.orgId, orgId),
				isNull(s.story.archivedAt),
				eq(s.analyticsEvent.type, 'page_view'),
				eq(s.analyticsEvent.assetType, 'story'),
				gte(s.analyticsEvent.createdAt, window.start),
				lt(s.analyticsEvent.createdAt, window.end),
				or(isNull(s.analyticsEvent.actorUserId), sql`${s.analyticsEvent.actorUserId} <> ${storyOwner}`),
			),
		)
		.groupBy(storyOwner, s.story.id, s.story.format, s.story.title)
		.orderBy(sql`count(*) desc`);

	const byUser = new Map<string, StoryViews[]>();
	for (const row of rows) {
		if (!row.userId) {
			continue;
		}
		const list = byUser.get(row.userId) ?? [];
		list.push({ id: row.id, custom: row.format === 'custom', title: row.title, views: Number(row.views) });
		byUser.set(row.userId, list);
	}
	return byUser;
};

export const getChatTitles = async (chatIds: string[]): Promise<Map<string, string>> => {
	const rows = await inBatches(chatIds, (batch) =>
		db.select({ id: s.chat.id, title: s.chat.title }).from(s.chat).where(inArray(s.chat.id, batch)),
	);
	return new Map(rows.map((row) => [row.id, row.title]));
};

export const getUserNames = async (userIds: string[]): Promise<Map<string, string>> => {
	const rows = await inBatches(userIds, (batch) =>
		db.select({ id: s.user.id, name: s.user.name }).from(s.user).where(inArray(s.user.id, batch)),
	);
	return new Map(rows.map((row) => [row.id, row.name]));
};

/** SQLite caps bound parameters, so long id lists are queried in slices. */
async function inBatches<T>(ids: string[], query: (batch: string[]) => Promise<T[]>): Promise<T[]> {
	const batchSize = 500;
	const results: T[] = [];
	for (let start = 0; start < ids.length; start += batchSize) {
		results.push(...(await query(ids.slice(start, start + batchSize))));
	}
	return results;
}

/** Milliseconds since the epoch: SQLite stores them as is, Postgres as a timestamp. */
function epochMs(column: SQLWrapper) {
	return dbConfig.dialect === Dialect.Postgres
		? sql<number>`extract(epoch from ${column}) * 1000`
		: sql<number>`${column}`;
}

/** Prompts of people still in the org: members who left get no deck and never appear on a colleague's. */
function humanPromptsOfOrg(orgId: string, window: PromptWindow, sources: MessageSource[] = HUMAN_PROMPT_SOURCES) {
	return and(
		eq(s.project.orgId, orgId),
		isPersonOfOrg(MESSAGE_SENDER_EXPR, orgId),
		eq(s.chatMessage.role, 'user'),
		inArray(s.chatMessage.source, sources),
		isNull(s.chatMessage.supersededAt),
		isNull(s.chat.deletedAt),
		gte(s.chatMessage.createdAt, window.start),
		lt(s.chatMessage.createdAt, window.end),
	);
}

/** People added to one of the org's projects only have no org membership, yet they are part of it. */
function isPersonOfOrg(userId: SQLWrapper, orgId: string) {
	return or(
		inArray(
			userId,
			db.select({ userId: s.orgMember.userId }).from(s.orgMember).where(eq(s.orgMember.orgId, orgId)),
		),
		inArray(
			userId,
			db
				.select({ userId: s.projectMember.userId })
				.from(s.projectMember)
				.innerJoin(s.project, eq(s.project.id, s.projectMember.projectId))
				.where(and(eq(s.project.orgId, orgId), isNull(s.project.deactivatedAt))),
		),
	);
}

export async function updateOrganizationWrappedEnabled(orgId: string, wrappedEnabled: boolean): Promise<void> {
	await db.update(s.organization).set({ wrappedEnabled }).where(eq(s.organization.id, orgId)).execute();
}
