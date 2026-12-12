import { describe, expect, it } from 'vitest';

import type { ActivityPrompt, ToolCall } from '../../src/queries/wrapped.queries';
import type { WrappedPersonality } from '../../src/types/wrapped';
import {
	assembleWrappedDeck,
	indexOrgActivity,
	type MemberWrappedInputs,
	type OrgWrappedInputs,
} from '../../src/utils/wrapped-deck';
import { scorePoliteness } from '../../src/utils/wrapped-scoring';

const ME = 'me';
const COLLEAGUE = 'sam';
const PERSONALITY: WrappedPersonality = {
	id: 'scatter',
	name: 'Scatter',
	title: 'The Detective',
	zinger: 'Nothing happens alone.',
	why: 'You explored lots of tables.',
	topPct: 13,
	stat: { value: '11', label: 'different tables explored' },
	teammates: 0,
};

describe('assembleWrappedDeck', () => {
	it('summarises the user against their colleagues', () => {
		const deck = assembleWrappedDeck(indexOrgActivity(orgInputs()), member());

		expect(deck).toMatchObject({
			firstName: 'Alex',
			topPct: 10,
			topBy: 'sqlQueries',
			topTable: 'fct_orders',
			partner: { name: 'Sam Rivera', tables: 1, topTable: 'fct_orders' },
			inv: { title: 'A very long investigation title…', queries: 2, messages: 2 },
			chart: PERSONALITY,
		});
		expect(deck.rhythm).toMatchObject({ peakDay: 'Thursday', peakHour: 9, busiest: 'March' });
		expect(deck.rhythm.months).toEqual([0, 0, 2, 1, 0, 0, 0, 0, 0, 0, 0]);
		expect(deck.rhythm.channels).toEqual([
			['UI', 67],
			['Slack', 33],
		]);
	});

	it('leaves out the slides a new user has no data for', () => {
		const deck = assembleWrappedDeck(
			indexOrgActivity({ ...orgInputs(), prompts: [], toolCalls: [], chatTokens: [], automationRuns: new Map() }),
			{ ...member(), stories: [{ title: 'Unviewed', views: 0 }] },
		);

		expect(deck).toMatchObject({ story: null, inv: null, partner: null, awards: [] });
	});

	it('groups channels beyond the top two into Other', () => {
		const prompts = [
			prompt(ME, 'c1', '2026-03-05T09:10:00Z', 'web'),
			prompt(ME, 'c1', '2026-03-05T09:11:00Z', 'web'),
			prompt(ME, 'c1', '2026-03-05T09:12:00Z', 'web'),
			prompt(ME, 'c1', '2026-03-05T09:13:00Z', 'slack'),
			prompt(ME, 'c1', '2026-03-05T09:14:00Z', 'slack'),
			prompt(ME, 'c1', '2026-03-05T09:15:00Z', 'mcp'),
			prompt(ME, 'c1', '2026-03-05T09:16:00Z', 'teams'),
		];
		const deck = assembleWrappedDeck(indexOrgActivity({ ...orgInputs(), prompts }), member());

		expect(deck.rhythm.channels).toEqual([
			['UI', 42],
			['Slack', 29],
			['Other', 29],
		]);
	});
});

function member(): MemberWrappedInputs {
	return {
		userId: ME,
		stats: {
			userId: ME,
			messages: 3,
			conversations: 2,
			sqlQueries: 3,
			hours: 1,
			topPct: { messages: 40, sqlQueries: 10, hours: 10, conversations: 60 },
		},
		stories: [],
		politeness: scorePoliteness(['thanks!']),
		topWord: { word: 'orders', count: 2 },
		personality: PERSONALITY,
		awards: [],
	};
}

function orgInputs(): OrgWrappedInputs {
	return {
		year: 2026,
		timeZone: 'UTC',
		monthCount: 11,
		prompts: [
			prompt(ME, 'investigation', '2026-03-05T09:10:00Z', 'web'),
			prompt(ME, 'investigation', '2026-03-05T09:20:00Z', 'web'),
			prompt(ME, 'quick', '2026-04-01T15:00:00Z', 'slack'),
			prompt(COLLEAGUE, 'sam-chat', '2026-02-01T10:00:00Z', 'web'),
		],
		toolCalls: [
			sql(ME, 'investigation', 'select * from analytics.fct_orders'),
			sql(ME, 'investigation', 'select * from fct_orders join dim_customers using (customer_id)'),
			sql(ME, 'quick', 'select count(*) from stg_payments'),
			sql(COLLEAGUE, 'sam-chat', 'select * from fct_orders'),
			{
				chatId: 'quick',
				userId: ME,
				toolName: 'display_chart',
				toolInput: { chart_type: 'bar', title: 'Orders' },
			},
		],
		chatTokens: [
			{ chatId: 'investigation', userId: ME, tokens: 1_000 },
			{ chatId: 'quick', userId: ME, tokens: 500 },
			{ chatId: 'sam-chat', userId: COLLEAGUE, tokens: 200 },
		],
		automationRuns: new Map([
			[ME, 4],
			[COLLEAGUE, 9],
		]),
		chatTitles: new Map([['investigation', 'A very long investigation title that goes on and on']]),
		userNames: new Map([
			[ME, 'Alex Martin'],
			[COLLEAGUE, 'Sam Rivera'],
		]),
	};
}

function prompt(userId: string, chatId: string, at: string, source: ActivityPrompt['source']): ActivityPrompt {
	return { userId, chatId, createdAt: new Date(at), source };
}

function sql(userId: string, chatId: string, query: string): ToolCall {
	return { chatId, userId, toolName: 'execute_sql', toolInput: { sql_query: query } };
}
