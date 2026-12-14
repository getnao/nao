import { generateText } from 'ai';
import { z } from 'zod/v4';

import { disableModelReasoning } from '../agents/providers';
import { llmTelemetry } from '../agents/telemetry';
import { env } from '../env';
import { resolveUserBackgroundModel } from '../services/background-model.service';
import { withKeyedLock } from '../utils/keyed-lock';
import { describeError, logger } from '../utils/logger';
import { getWrappedDeck, WRAPPED_YEAR } from './deck.service';
import type { WrappedDeck, WrappedSummary } from './types';
import * as wrappedQueries from './wrapped.queries';

const ClosingLine = z
	.string()
	.trim()
	.min(15)
	.max(96)
	.regex(/^[^.!?\r\n\d%]+[.?]?$/u);

const SYSTEM_PROMPT = `Write the closing sentence of someone's year in data. The card already shows their title, award and statistics.
Choose one habit supported by the facts and show the reader why it's worth keeping. Address them as "you".
Be warm, specific and understated. For someone who shares stories, for example: Every story you shared gave someone else a place to start.
Do not invent results. No names, numbers, rankings, titles, slogans, metaphors about royalty or magic, or emojis.
Return only one plain sentence, 8–16 words, at most 96 characters.`;

/**
 * The member's closing card text. Written once by the project's default LLM when they open their own Wrapped, then
 * kept with their deck. Null when there is no deck, no model or the LLM fails: the deck then shows a template.
 */
export async function getWrappedSummary(
	orgId: string,
	userId: string,
	timeZone: string,
): Promise<WrappedSummary | null> {
	const deck = await getWrappedDeck(orgId, userId, timeZone);
	if (!deck) {
		return null;
	}
	if (deck.summary) {
		return deck.summary;
	}
	if (env.WRAPPED_SNAPSHOT_PATH) {
		return writeSummary(orgId, userId, deck);
	}
	return withKeyedLock(`wrapped-summary:${orgId}:${userId}:${WRAPPED_YEAR}`, async () => {
		const stored = await wrappedQueries.getStoredWrappedDeck(orgId, userId, WRAPPED_YEAR);
		if (!stored || stored.summary) {
			return stored?.summary ?? null;
		}
		const summary = await writeSummary(orgId, userId, stored);
		if (summary && (await isStillStored(orgId, userId, stored))) {
			await wrappedQueries.saveWrappedSummary(orgId, userId, WRAPPED_YEAR, summary);
		}
		return summary;
	});
}

/** An admin may recompute the org's decks while the LLM writes: the card then describes a deck that is gone. */
async function isStillStored(orgId: string, userId: string, deck: WrappedDeck): Promise<boolean> {
	const current = await wrappedQueries.getStoredWrappedDeck(orgId, userId, WRAPPED_YEAR);
	return JSON.stringify(current) === JSON.stringify(deck);
}

async function writeSummary(orgId: string, userId: string, deck: WrappedDeck): Promise<WrappedSummary | null> {
	const projectId = await wrappedQueries.getMemberLastProjectId(orgId, userId);
	if (!projectId) {
		return null;
	}
	try {
		const model = await resolveUserBackgroundModel({
			projectId,
			userId,
			defaultCategory: 'other',
			usageContext: { userId, projectId, category: 'title' },
		});
		if (!model) {
			return null;
		}
		const { text } = await generateText({
			...disableModelReasoning(model.provider, model.model),
			system: SYSTEM_PROMPT,
			messages: [{ role: 'user', content: JSON.stringify(summaryFacts(deck)) }],
			maxOutputTokens: 120,
			experimental_telemetry: llmTelemetry('nao-wrapped-summary', { projectId }),
		});
		const line = ClosingLine.safeParse(text);
		return line.success ? { blurb: line.data } : null;
	} catch (error) {
		logger.warn(`Wrapped summary failed for ${userId}: ${describeError(error)}`, { source: 'system' });
		return null;
	}
}

/**
 * What the LLM may write about. Names of tables, stories, chats and colleagues stay out: the card is meant to be
 * shared outside the company.
 */
export function summaryFacts(deck: WrappedDeck) {
	return {
		messages: deck.messages,
		conversations: deck.conversations,
		sqlQueries: deck.sqlQueries,
		habit: deck.chart.why,
		headlineStat: deck.chart.stat,
		rhythm: { peakDay: deck.rhythm.peakDay, peakHour: deck.rhythm.peakHour, busiestMonth: deck.rhythm.busiest },
		channels: deck.rhythm.channels.map(([channel, share]) => `${channel} ${share}%`),
		politeness: deck.nice?.verdict ?? null,
	};
}
