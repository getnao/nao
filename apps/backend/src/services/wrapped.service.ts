import * as wrappedQueries from '../queries/wrapped.queries';
import type { WrappedMemberStats } from '../types/wrapped';
import {
	findTopWord,
	type PolitenessBreakdown,
	rankByPoliteness,
	scorePoliteness,
	type TopWord,
} from '../utils/wrapped-scoring';
import { WRAPPED_YEAR, wrappedWindow } from './wrapped-deck.service';

export interface WrappedWordAndPoliteness {
	userId: string;
	topWord: TopWord | null;
	politeness: PolitenessBreakdown & { nicerThanPercent: number | null };
	stats: WrappedMemberStats;
	/** End of the window of the member's frozen deck, null until they open it. */
	frozenWindowEnd: Date | null;
}

/** Loads one member's prompts at a time so a large org never holds every prompt in memory. */
export async function computeWrappedWordAndPoliteness(orgId: string): Promise<WrappedWordAndPoliteness[]> {
	const window = wrappedWindow(new Date());
	const [senderIds, frozenDecks, memberStats] = await Promise.all([
		wrappedQueries.listOrgPromptSenders(orgId, window),
		wrappedQueries.listFrozenWrappedDecks(orgId, WRAPPED_YEAR),
		wrappedQueries.listOrgWrappedStats(orgId, window),
	]);
	const statsByUser = new Map(memberStats.map((stats) => [stats.userId, stats]));

	const results: (Omit<WrappedWordAndPoliteness, 'politeness'> & { politeness: PolitenessBreakdown })[] = [];
	for (const userId of senderIds) {
		const texts = await wrappedQueries.getUserPromptTexts(orgId, userId, window);
		const politeness = scorePoliteness(texts);
		const stats = statsByUser.get(userId);
		if (politeness.prompts > 0 && stats) {
			results.push({
				userId,
				topWord: findTopWord(texts),
				politeness,
				stats,
				frozenWindowEnd: frozenDecks.get(userId) ?? null,
			});
		}
	}

	const ranks = rankByPoliteness(results.map(({ userId, politeness }) => ({ userId, ...politeness })));
	return results.map((result) => ({
		...result,
		politeness: { ...result.politeness, nicerThanPercent: ranks.get(result.userId) ?? null },
	}));
}
