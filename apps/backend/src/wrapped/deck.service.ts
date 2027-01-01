import { readFile } from 'node:fs/promises';

import { env } from '../env';
import { hasEnterpriseLicense } from '../services/license.service';
import { withKeyedLock } from '../utils/keyed-lock';
import { pickAwards } from './awards';
import { assembleWrappedDeck, indexOrgActivity, measureMember, type OrgActivity } from './deck';
import { pickPartners } from './partner';
import { assignPersonalities } from './personality';
import { findTopWord, rankByPoliteness, scorePoliteness } from './scoring';
import { EMPTY_MEMBER_SIGNALS, type OrgWrappedOverview, type WrappedAvailability, type WrappedDeck } from './types';
import type { PromptWindow } from './wrapped.queries';
import * as wrappedQueries from './wrapped.queries';

export const WRAPPED_YEAR = 2026;

const TRACKED_TOOLS = ['execute_sql', 'execute_semantic_query', 'display_chart', 'clarification'];
/** Fixed for the release: the same seed and data always give the same charts. */
const PERSONALITY_SEED = `wrapped-${WRAPPED_YEAR}`;

/** Only an Enterprise license lets admins turn Wrapped off: without one it is always on. */
export async function getWrappedAvailability(
	organization: { id: string; wrappedEnabled: boolean },
	userId: string,
): Promise<WrappedAvailability> {
	const canToggle = await hasEnterpriseLicense({ orgId: organization.id });
	const enabled = !canToggle || organization.wrappedEnabled;
	return { canToggle, enabled, hasDeck: enabled && (await memberHasDeck(organization.id, userId)) };
}

/**
 * The member's Wrapped for the year, or null when they were not active in the window it counts.
 * The first request of an organization freezes every active member's deck at once, so they all count the same months
 * and rank against the same data; members who join later get none.
 * `WRAPPED_SNAPSHOT_PATH` replaces it with a deck saved as JSON, to preview Wrapped with another instance's data.
 */
export async function getWrappedDeck(orgId: string, userId: string, timeZone: string): Promise<WrappedDeck | null> {
	if (env.WRAPPED_SNAPSHOT_PATH) {
		return readSnapshot(env.WRAPPED_SNAPSHOT_PATH);
	}
	const stored = await wrappedQueries.getStoredWrappedDeck(orgId, userId, WRAPPED_YEAR);
	if (stored) {
		return stored;
	}
	await generateOrgWrapped(orgId, timeZone);
	return wrappedQueries.getStoredWrappedDeck(orgId, userId, WRAPPED_YEAR);
}

/** Freezes every active member's deck, unless the org's decks were frozen already. */
export async function generateOrgWrapped(orgId: string, timeZone: string): Promise<void> {
	await withKeyedLock(wrappedLockKey(orgId), async () => {
		const { decks } = await wrappedQueries.countWrappedDecks(orgId, WRAPPED_YEAR);
		if (decks === 0) {
			await wrappedQueries.saveWrappedDecks(await computeOrgDecks(orgId, validTimeZone(timeZone)));
		}
	});
}

/**
 * Freezes the org's decks again from today's data, closing cards dropped. The old decks are only replaced once the new
 * ones are computed, so a recompute that fails keeps them.
 */
export async function regenerateOrgWrapped(orgId: string, timeZone: string): Promise<void> {
	await withKeyedLock(wrappedLockKey(orgId), async () => {
		const decks = await computeOrgDecks(orgId, validTimeZone(timeZone));
		await wrappedQueries.replaceWrappedDecks(orgId, WRAPPED_YEAR, decks);
	});
}

export async function getOrgWrappedOverview(orgId: string): Promise<OrgWrappedOverview> {
	const decks = await wrappedQueries.listWrappedDecks(orgId, WRAPPED_YEAR);
	const members = decks
		.map(({ userId, name, email, deck }) => ({
			userId,
			name,
			email,
			messages: deck.messages,
			conversations: deck.conversations,
			sqlQueries: deck.sqlQueries,
			hours: deck.hours,
			topPct: deck.topPct,
			topRank: deck.topRank,
			topBy: deck.topBy,
			profile: deck.chart.title,
			chart: deck.chart.name,
		}))
		.sort((a, b) => b.messages - a.messages);
	return { frozenAt: decks[0]?.createdAt ?? null, windowEnd: decks[0]?.windowEnd ?? null, members };
}

export async function getMemberWrappedDeck(orgId: string, userId: string): Promise<WrappedDeck | null> {
	return wrappedQueries.getStoredWrappedDeck(orgId, userId, WRAPPED_YEAR);
}

/** From January to the end of the last full month, or the whole year once it is over. */
export function wrappedWindow(now: Date): PromptWindow {
	const start = new Date(Date.UTC(WRAPPED_YEAR, 0, 1));
	const yearEnd = new Date(Date.UTC(WRAPPED_YEAR + 1, 0, 1));
	const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
	return { start, end: monthStart < yearEnd ? monthStart : yearEnd };
}

function wrappedLockKey(orgId: string): string {
	return `wrapped:${orgId}:${WRAPPED_YEAR}`;
}

async function memberHasDeck(orgId: string, userId: string): Promise<boolean> {
	if (env.WRAPPED_SNAPSHOT_PATH) {
		return true;
	}
	const { decks, mine } = await wrappedQueries.countWrappedDecks(orgId, WRAPPED_YEAR, userId);
	if (decks > 0) {
		return mine > 0;
	}
	return wrappedQueries.hasActivityPrompt(orgId, userId, wrappedWindow(new Date()));
}

/**
 * Members' prompt texts are read one at a time and only what the deck needs is kept, so a large org never holds them
 * all in memory. Charts and awards are given once everyone is measured, because they compare members.
 */
async function computeOrgDecks(orgId: string, timeZone: string): Promise<wrappedQueries.StoredWrappedDeck[]> {
	const window = wrappedWindow(new Date());
	const [org, memberStats, signals, storiesByUser] = await Promise.all([
		loadOrgActivity(orgId, timeZone, window),
		wrappedQueries.listOrgWrappedStats(orgId, window),
		wrappedQueries.listMemberSignals(orgId, window),
		wrappedQueries.listOrgStoryViews(orgId, window),
	]);
	const members = [];
	for (const stats of memberStats) {
		const promptTexts = await wrappedQueries.getUserPromptTexts(orgId, stats.userId, window);
		members.push({
			stats,
			stories: storiesByUser.get(stats.userId) ?? [],
			politeness: scorePoliteness(promptTexts),
			topWord: findTopWord(promptTexts),
			measure: measureMember(org, stats.userId, promptTexts, signals.get(stats.userId) ?? EMPTY_MEMBER_SIGNALS),
		});
	}
	const personalities = assignPersonalities(
		members.map((member) => member.measure),
		PERSONALITY_SEED,
	);
	const politenessRanks = rankByPoliteness(
		members.map(({ stats, politeness }) => ({ userId: stats.userId, ...politeness })),
	);
	const awards = pickAwards(
		members.map(({ stats, measure, politeness }) => ({
			userId: stats.userId,
			stats,
			measure,
			prompts: org.promptsByUser.get(stats.userId) ?? [],
			tokens: org.tokensByUser.get(stats.userId) ?? 0,
			politeness: politenessRanks.get(stats.userId) == null ? null : politeness.score,
		})),
		org.userNames,
	);
	const partners = pickPartners(
		members.map(({ stats, measure, politeness }) => ({
			userId: stats.userId,
			stats,
			measure,
			prompts: org.promptsByUser.get(stats.userId) ?? [],
			tables: org.favouritesByUser.get(stats.userId)?.tables ?? [],
			politeness,
		})),
		{ timeZone: org.timeZone, monthCount: org.monthCount, userNames: org.userNames },
	);
	return members.map((member): wrappedQueries.StoredWrappedDeck => {
		const userId = member.stats.userId;
		const deck = assembleWrappedDeck(org, {
			...member,
			userId,
			nicerThanPercent: politenessRanks.get(userId) ?? null,
			personality: personalities.get(userId)!,
			awards: awards.get(userId) ?? [],
			partner: partners.get(userId) ?? null,
		});
		return { orgId, userId, year: WRAPPED_YEAR, windowEnd: window.end, deck };
	});
}

async function loadOrgActivity(orgId: string, timeZone: string, window: PromptWindow): Promise<OrgActivity> {
	const prompts = await wrappedQueries.listOrgActivityPrompts(orgId, window);
	const chatIds = [...new Set(prompts.map((prompt) => prompt.chatId))];
	const [toolCalls, chatTokens, automationRuns, chatTitles] = await Promise.all([
		wrappedQueries.listToolCalls(chatIds, TRACKED_TOOLS, window),
		wrappedQueries.listChatTokens(chatIds, window),
		wrappedQueries.countAutomationRunsByUser(orgId, window),
		wrappedQueries.getChatTitles(chatIds),
	]);
	const userIds = new Set([...prompts.map((prompt) => prompt.userId), ...automationRuns.keys()]);
	return indexOrgActivity({
		year: WRAPPED_YEAR,
		timeZone,
		monthCount: monthsBetween(window),
		prompts,
		toolCalls,
		chatTokens,
		automationRuns,
		chatTitles,
		userNames: await wrappedQueries.getUserNames([...userIds]),
	});
}

function monthsBetween(window: PromptWindow): number {
	return (
		(window.end.getUTCFullYear() - window.start.getUTCFullYear()) * 12 +
		window.end.getUTCMonth() -
		window.start.getUTCMonth()
	);
}

async function readSnapshot(path: string): Promise<WrappedDeck> {
	return JSON.parse(await readFile(path, 'utf8')) as WrappedDeck;
}

function validTimeZone(timeZone: string): string {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone });
		return timeZone;
	} catch {
		return 'UTC';
	}
}
