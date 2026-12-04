import * as wrappedQueries from '../queries/wrapped.queries';
import {
	findTopWord,
	type PolitenessBreakdown,
	rankByPoliteness,
	scorePoliteness,
	type TopWord,
} from '../utils/wrapped-scoring';

const WRAPPED_YEAR = 2026;

export interface WrappedWordAndPoliteness {
	userId: string;
	topWord: TopWord | null;
	politeness: PolitenessBreakdown & { nicerThanPercent: number | null };
}

/** Loads one member's prompts at a time so a large org never holds every prompt in memory. */
export async function computeWrappedWordAndPoliteness(orgId: string): Promise<WrappedWordAndPoliteness[]> {
	const window = { start: new Date(Date.UTC(WRAPPED_YEAR, 0, 1)), end: new Date(Date.UTC(WRAPPED_YEAR + 1, 0, 1)) };
	const senderIds = await wrappedQueries.listOrgPromptSenders(orgId, window);

	const results: { userId: string; topWord: TopWord | null; politeness: PolitenessBreakdown }[] = [];
	for (const userId of senderIds) {
		const texts = await wrappedQueries.getUserPromptTexts(orgId, userId, window);
		const politeness = scorePoliteness(texts);
		if (politeness.prompts > 0) {
			results.push({ userId, topWord: findTopWord(texts), politeness });
		}
	}

	const ranks = rankByPoliteness(results.map(({ userId, politeness }) => ({ userId, ...politeness })));
	return results.map((result) => ({
		...result,
		politeness: { ...result.politeness, nicerThanPercent: ranks.get(result.userId) ?? null },
	}));
}
