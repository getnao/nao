import { generateText, Output } from 'ai';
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

const MAX_OUTPUT_TOKENS = 600;
/** Small numbers (days, hours, "top 3") and scales ("out of 100") read naturally without being in the deck; bigger ones must come from it. */
const FREE_NUMBER_LIMIT = 24;
const FREE_NUMBERS = new Set(['100']);

const SummarySchema = z.object({
	headline: z.string().min(3).max(48),
	blurb: z.string().min(20).max(240),
	highlights: z.array(z.string().min(3).max(48)).length(3),
});

const SYSTEM_PROMPT = `You write the closing card of a person's yearly "Wrapped" for nao, an AI data analyst they chat with.
The card is shared on social networks, so it must be fun, warm and flattering: a toast, never a roast.

You get the person's numbers for the year as JSON. Write:
- headline: a punchy title of at most 6 words about who they were this year, no quotes, no trailing period.
- blurb: 2 short sentences, in the second person ("you"), that tell the story of their year with nao.
- highlights: exactly 3 one-liners of at most 6 words each, each built on one fact from the JSON.

Rules:
- Only use facts and numbers from the JSON. Never invent a number, a name, a topic or a company.
- Write numbers exactly as they appear in the JSON.
- No hashtags, no emojis, no exclamation marks in a row.`;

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
		if (stored?.summary) {
			return stored.summary;
		}
		const summary = await writeSummary(orgId, userId, deck);
		if (summary) {
			await wrappedQueries.saveWrappedSummary(orgId, userId, WRAPPED_YEAR, summary);
		}
		return summary;
	});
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
		const facts = summaryFacts(deck);
		const { output } = await generateText({
			...disableModelReasoning(model.provider, model.model),
			output: Output.object({ schema: SummarySchema }),
			system: SYSTEM_PROMPT,
			messages: [{ role: 'user', content: JSON.stringify(facts) }],
			maxOutputTokens: MAX_OUTPUT_TOKENS,
			experimental_telemetry: llmTelemetry('nao-wrapped-summary', { projectId }),
		});
		return usesOnlyKnownNumbers(output, facts) ? output : null;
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
		firstName: deck.firstName,
		year: deck.year,
		messages: deck.messages,
		conversations: deck.conversations,
		sqlQueries: deck.sqlQueries,
		hoursWithNao: deck.hours,
		rankInTeam: { topPercent: deck.topPct, by: deck.topBy },
		chartPersonality: {
			persona: deck.chart.title,
			chart: deck.chart.name,
			why: deck.chart.why,
			topPercentOfNaoUsers: deck.chart.topPct,
			headlineStat: deck.chart.stat,
		},
		rhythm: { peakDay: deck.rhythm.peakDay, peakHour: deck.rhythm.peakHour, busiestMonth: deck.rhythm.busiest },
		channels: deck.rhythm.channels.map(([channel, share]) => `${channel} ${share}%`),
		politeness: deck.nice ? { score: deck.nice.score, verdict: deck.nice.verdict } : null,
		awards: deck.awards.map((award) => ({ title: award.title.join(' '), value: award.value })),
	};
}

/** Rejects a summary quoting a number the facts do not hold, the usual sign of an invented stat. */
export function usesOnlyKnownNumbers(summary: WrappedSummary, facts: object): boolean {
	const known = new Set(numbersIn(JSON.stringify(facts)));
	return numbersIn([summary.headline, summary.blurb, ...summary.highlights].join(' ')).every(
		(number) => known.has(number) || FREE_NUMBERS.has(number) || Number(number) <= FREE_NUMBER_LIMIT,
	);
}

function numbersIn(text: string): string[] {
	return [...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((match) => match[0].replace(/,/g, ''));
}
