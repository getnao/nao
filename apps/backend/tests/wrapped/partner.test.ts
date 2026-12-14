import { describe, expect, it } from 'vitest';

import { type PartnerMember, pickPartners } from '../../src/wrapped/partner';
import { measurePersonality } from '../../src/wrapped/personality';
import { scorePoliteness } from '../../src/wrapped/scoring';
import { EMPTY_MEMBER_SIGNALS, type MemberSignals, type WrappedMemberStats } from '../../src/wrapped/types';
import type { ActivityPrompt } from '../../src/wrapped/wrapped.queries';

const NAMES = new Map([
	['alex', 'Alex Martin'],
	['sam', 'Sam Rivera'],
	['jordan', 'Jordan Lee'],
	['priya', 'Priya Patel'],
]);

describe('pickPartners', () => {
	it('returns null when there is no other active member', () => {
		const solo = buildMember('alex', {
			prompts: [prompt('alex', 'c1', '2026-03-05T10:00:00Z')],
			tables: [['fct_orders', 5]],
		});
		const inactive = buildMember('sam', { prompts: [] });

		const partners = pickPartners([solo, inactive], { timeZone: 'UTC', monthCount: 11, userNames: NAMES });

		expect(partners.get('alex')).toBeNull();
		expect(partners.get('sam')).toBeNull();
	});

	it('prefers overall multi-metric closeness over a coincidental extra shared table', () => {
		const alex = buildMember('alex', {
			prompts: repeatedPrompts('alex', '2026-03-05T12:00:00Z', 40, 'slack', 8),
			promptTexts: Array.from({ length: 40 }, () => 'Please check revenue by region, thank you!'),
			sqlQueries: 80,
			hours: 20,
			tables: [
				['fct_orders', 50],
				['dim_customers', 25],
				['stg_payments', 5],
			],
		});
		const sam = buildMember('sam', {
			prompts: repeatedPrompts('sam', '2026-03-05T13:00:00Z', 36, 'slack', 7),
			promptTexts: Array.from({ length: 36 }, () => 'Thanks for showing revenue by segment!'),
			sqlQueries: 72,
			hours: 18,
			tables: [
				['fct_orders', 45],
				['dim_customers', 22],
			],
		});
		const jordan = buildMember('jordan', {
			prompts: [
				prompt('jordan', 'j1', '2026-09-06T22:00:00Z', 'web'),
				prompt('jordan', 'j2', '2026-10-04T23:00:00Z', 'web'),
			],
			promptTexts: ['bad', 'useless'],
			sqlQueries: 3,
			hours: 1,
			tables: [
				['fct_orders', 1],
				['dim_customers', 1],
				['stg_payments', 1],
			],
		});

		const partners = pickPartners([alex, sam, jordan], { timeZone: 'UTC', monthCount: 11, userNames: NAMES });
		const alexPartner = partners.get('alex');

		expect(alexPartner).not.toBeNull();
		expect(alexPartner?.name).toBe('Sam');
		expect(alexPartner?.similarity).toBeGreaterThan(80);
		expect(alexPartner?.tables).toBe(2);
		expect(alexPartner?.topTable).toBe('fct_orders');
		expect(alexPartner?.traits.length).toBeGreaterThanOrEqual(2);
		expect(alexPartner?.traits.length).toBeLessThanOrEqual(3);
	});

	it('matches colleagues across rhythm, style and volume even with zero shared tables', () => {
		const alex = buildMember('alex', {
			prompts: repeatedPrompts('alex', '2026-04-07T14:00:00Z', 24, 'web', 6),
			promptTexts: Array.from({ length: 24 }, () => 'Please pull the monthly revenue trend thanks'),
			sqlQueries: 0,
			hours: 8,
			tables: [],
			signals: { stories: 4 },
		});
		const priya = buildMember('priya', {
			prompts: repeatedPrompts('priya', '2026-04-07T15:00:00Z', 20, 'web', 5),
			promptTexts: Array.from({ length: 20 }, () => 'Thanks, can we see the quarterly funnel?'),
			sqlQueries: 0,
			hours: 7,
			tables: [],
			signals: { stories: 3 },
		});
		const jordan = buildMember('jordan', {
			prompts: repeatedPrompts('jordan', '2026-08-01T22:00:00Z', 2, 'mcp', 2),
			promptTexts: ['x', 'y'],
			sqlQueries: 0,
			hours: 1,
			tables: [],
			signals: { mcpCalls: 50 },
		});

		const partners = pickPartners([alex, priya, jordan], { timeZone: 'UTC', monthCount: 11, userNames: NAMES });
		const match = partners.get('alex');

		expect(match).toMatchObject({ name: 'Priya', tables: 0, topTable: null });
		expect(match?.similarity).toBeGreaterThan(75);
		expect(match?.traits.map((trait) => trait.label)).not.toContain('Shared data');
	});

	it('treats midnight-adjacent hours as close and keeps tiny two-member org scores calibrated', () => {
		const lateNightA = buildMember('alex', {
			prompts: [
				prompt('alex', 'a1', '2026-05-07T23:10:00Z', 'web'),
				prompt('alex', 'a1', '2026-05-07T23:20:00Z', 'web'),
			],
			promptTexts: ['Thanks for the numbers', 'Great chart'],
			sqlQueries: 4,
			hours: 1,
			tables: [['orders', 4]],
		});
		const lateNightB = buildMember('sam', {
			prompts: [
				prompt('sam', 's1', '2026-05-07T00:15:00Z', 'web'),
				prompt('sam', 's1', '2026-05-07T00:25:00Z', 'web'),
			],
			promptTexts: ['Show numbers', 'Export csv'],
			sqlQueries: 4,
			hours: 1,
			tables: [['invoices', 4]],
		});
		const noonC = buildMember('jordan', {
			prompts: [
				prompt('jordan', 'j1', '2026-05-07T12:15:00Z', 'web'),
				prompt('jordan', 'j1', '2026-05-07T12:25:00Z', 'web'),
			],
			promptTexts: ['Show numbers', 'Export csv'],
			sqlQueries: 4,
			hours: 1,
			tables: [['invoices', 4]],
		});

		const threeWay = pickPartners([lateNightA, lateNightB, noonC], {
			timeZone: 'UTC',
			monthCount: 11,
			userNames: NAMES,
		});
		const match = threeWay.get('alex');

		expect(match?.name).toBe('Sam');
		expect(match?.traits.some((trait) => trait.label === 'Rhythm' && trait.detail.includes('around'))).toBe(true);

		const twoPerson = pickPartners([lateNightA, { ...lateNightA, userId: 'sam', tables: [['orders', 5]] }], {
			timeZone: 'UTC',
			monthCount: 11,
			userNames: NAMES,
		});
		expect(twoPerson.get('alex')?.similarity).toBeGreaterThanOrEqual(95);
	});

	it('does not inflate similarity from unused workflow dimensions and breaks ties deterministically', () => {
		const alex = buildMember('alex', {
			prompts: [prompt('alex', 'a1', '2026-01-05T09:00:00Z', 'web')],
			promptTexts: ['Show revenue'],
			sqlQueries: 1,
			hours: 1,
			tables: [['orders', 1]],
		});
		const sam = buildMember('sam', {
			prompts: [prompt('sam', 's1', '2026-01-05T09:00:00Z', 'web')],
			promptTexts: ['Show revenue'],
			sqlQueries: 1,
			hours: 1,
			tables: [['orders', 1]],
		});
		const jordan = buildMember('jordan', {
			prompts: [prompt('jordan', 'j1', '2026-01-05T09:00:00Z', 'web')],
			promptTexts: ['Show revenue'],
			sqlQueries: 1,
			hours: 1,
			tables: [['orders', 1]],
		});

		const partners = pickPartners([alex, sam, jordan], { timeZone: 'UTC', monthCount: 11, userNames: NAMES });
		const alexMatch = partners.get('alex');

		expect(alexMatch).toMatchObject({ name: 'Jordan', similarity: 100, tables: 1, topTable: 'orders' });
		expect(alexMatch?.traits.map((trait) => trait.label)).not.toContain('Workflow');
	});
});

interface MemberSeed {
	prompts: ActivityPrompt[];
	promptTexts?: string[];
	sqlQueries?: number;
	hours?: number;
	tables?: [string, number][];
	signals?: Partial<MemberSignals>;
}

function buildMember(userId: string, seed: MemberSeed): PartnerMember {
	const prompts = seed.prompts;
	const promptTexts = seed.promptTexts ?? prompts.map((_, index) => `Query ${index}`);
	const tables = seed.tables ?? [];
	const conversations = new Set(prompts.map((item) => item.chatId)).size;
	const stats: WrappedMemberStats = {
		userId,
		messages: prompts.length,
		conversations,
		sqlQueries: seed.sqlQueries ?? tables.reduce((sum, [, count]) => sum + count, 0),
		hours: seed.hours ?? Math.max(0, Math.round(prompts.length / 4)),
		topPct: { messages: 50, sqlQueries: 50, hours: 50, conversations: 50 },
		rank: { messages: 1, sqlQueries: 1, hours: 1, conversations: 1 },
	};
	const measure = measurePersonality(
		{
			userId,
			prompts,
			promptTexts,
			tables: tables.length,
			clarifications: 0,
			signals: { ...EMPTY_MEMBER_SIGNALS, ...seed.signals },
		},
		'UTC',
	);
	return {
		userId,
		stats,
		measure,
		prompts,
		tables,
		politeness: scorePoliteness(promptTexts),
	};
}

function prompt(userId: string, chatId: string, at: string, source: ActivityPrompt['source'] = 'web'): ActivityPrompt {
	return { userId, chatId, createdAt: new Date(at), source };
}

function repeatedPrompts(
	userId: string,
	startIso: string,
	count: number,
	source: ActivityPrompt['source'],
	chats: number,
): ActivityPrompt[] {
	const baseMs = new Date(startIso).getTime();
	return Array.from({ length: count }, (_, index) => ({
		userId,
		chatId: `${userId}-chat-${index % chats}`,
		createdAt: new Date(baseMs + (index % 4) * 7 * 86_400_000 + Math.floor(index / 4) * 60_000),
		source,
	}));
}
