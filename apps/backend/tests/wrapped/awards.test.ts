import { describe, expect, it } from 'vitest';

import { type AwardMember, pickAwards } from '../../src/wrapped/awards';
import { measurePersonality } from '../../src/wrapped/personality';
import { EMPTY_MEMBER_SIGNALS } from '../../src/wrapped/types';
import type { ActivityPrompt } from '../../src/wrapped/wrapped.queries';

const NAMES = new Map([
	['alice', 'Alice Martin'],
	['bob', 'Bob Stone'],
	['carol', 'Carol Diaz'],
]);

describe('pickAwards', () => {
	const awards = pickAwards(
		[
			member('alice', { messages: 10, tokens: 5_000 }),
			member('bob', { messages: 9, tokens: 500, automationRuns: 4 }),
			member('carol', { messages: 1, automationRuns: 1 }),
		],
		NAMES,
	);

	it('crowns a member once, on the category they lead by the widest margin', () => {
		expect(awards.get('alice')?.map((award) => [award.title, award.value])).toEqual([
			[['Most', 'expensive'], '5K'],
		]);
		expect(awards.get('alice')?.[0].board).toEqual([
			['You', '5K', true, 1],
			['Bob', '500', false, 2],
		]);
	});

	it.each([
		['bob', ['Ruler of', 'automation']],
		['carol', ['Top 67%', 'in automation runs']],
	])('gives %s what they lead, or else their best placing as a top %', (userId, title) => {
		expect(awards.get(userId)?.map((award) => award.title)).toEqual([title]);
	});

	it('crowns nobody on a shared first place and gives tied rows the same board rank', () => {
		const twins = pickAwards([member('alice', { messages: 2 }), member('bob', { messages: 2 })], NAMES);

		expect(twins.get('alice')?.map((award) => award.title[0])).toEqual(['Top 100%']);
		expect(twins.get('alice')?.[0].board).toEqual([
			['You', 2, true, 2],
			['Bob', 2, false, 2],
		]);
	});

	it('compares unrounded politeness scores only among ranked members', () => {
		const results = pickAwards(
			[
				{ ...member('alice', { messages: 10 }), politeness: 81.4 },
				{ ...member('bob', { messages: 10 }), politeness: 81.1 },
				member('carol', { messages: 10 }),
			],
			NAMES,
		);

		expect(results.get('alice')?.[0].title).toEqual(['Most', 'polite']);
		expect(results.get('bob')?.[0].title).toEqual(['Top 100%', 'in politeness']);
		expect(results.get('bob')?.[0].board.map(([name]) => name)).toEqual(['Alice', 'You']);
	});
});

function member(userId: string, activity: { messages: number; tokens?: number; automationRuns?: number }): AwardMember {
	const prompts: ActivityPrompt[] = Array.from({ length: activity.messages }, () => ({
		userId,
		chatId: `${userId}-chat`,
		createdAt: new Date(Date.UTC(2026, 2, 2, 10)),
		source: 'web',
	}));
	const signals = { ...EMPTY_MEMBER_SIGNALS, automationRuns: activity.automationRuns ?? 0 };
	return {
		userId,
		stats: {
			userId,
			messages: activity.messages,
			conversations: 1,
			sqlQueries: 0,
			hours: 0,
			topPct: { messages: 1, sqlQueries: 1, hours: 1, conversations: 1 },
			rank: { messages: 1, sqlQueries: 1, hours: 1, conversations: 1 },
		},
		measure: measurePersonality({ userId, prompts, promptTexts: [], tables: 0, clarifications: 0, signals }, 'UTC'),
		prompts,
		tokens: activity.tokens ?? 0,
		politeness: null,
	};
}
