import { describe, expect, it } from 'vitest';

import {
	assembleWrappedDeck,
	indexOrgActivity,
	type MemberWrappedInputs,
	type OrgWrappedInputs,
} from '../../src/wrapped/deck';
import { scorePoliteness } from '../../src/wrapped/scoring';
import type { WrappedPartner, WrappedPersonality } from '../../src/wrapped/types';
import type { ActivityPrompt, ToolCall } from '../../src/wrapped/wrapped.queries';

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
const PARTNER: WrappedPartner = {
	name: 'Sam Rivera',
	similarity: 84,
	tables: 1,
	topTable: 'fct_orders',
	traits: [{ label: 'Shared data', score: 90, detail: 'Both queried fct_orders' }],
};

describe('assembleWrappedDeck', () => {
	it('summarises the user against their colleagues', () => {
		const deck = assembleWrappedDeck(indexOrgActivity(orgInputs()), member());

		expect(deck).toMatchObject({
			firstName: 'Alex',
			topPct: 10,
			topRank: 1,
			topBy: 'sqlQueries',
			nice: { score: 67, nicerThanPercent: null, word: ['orders', 2], chips: [['Gratitude', 1]] },
			topTable: 'fct_orders',
			tableUsage: {
				distinctTables: 3,
				chats: 1,
				months: [0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0],
				pairedWith: ['dim_customers', 1],
			},
			partner: PARTNER,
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

	it('ranks the member on a metric they used, not on one the whole org left at zero', () => {
		const deck = assembleWrappedDeck(indexOrgActivity(orgInputs()), {
			...member(),
			stats: {
				...member().stats,
				sqlQueries: 0,
				hours: 0,
				topPct: { messages: 50, sqlQueries: 100, hours: 100, conversations: 100 },
				rank: { messages: 2, sqlQueries: 1, hours: 1, conversations: 3 },
			},
		});

		expect(deck).toMatchObject({ topBy: 'messages', topRank: 2, topPct: 50 });
	});

	it.each([
		[
			'the busiest hour of the heatmap cell it lights up, not an hour off the heatmap',
			[
				'2026-03-02T07:00:00Z',
				'2026-03-09T07:10:00Z',
				'2026-03-16T07:20:00Z',
				'2026-03-05T16:00:00Z',
				'2026-03-12T17:00:00Z',
				'2026-03-19T17:30:00Z',
			],
			{ peakDay: 'Thursday', peakHour: 17 },
		],
		[
			'the busiest weekday and hour when nothing falls on the heatmap',
			['2026-03-07T22:00:00Z', '2026-03-14T22:30:00Z', '2026-03-02T06:00:00Z'],
			{ peakDay: 'Saturday', peakHour: 22 },
		],
	])('peaks on %s', (_, times, peak) => {
		const prompts = times.map((at, index) => prompt(ME, `chat-${index}`, at, 'web'));
		const deck = assembleWrappedDeck(indexOrgActivity({ ...orgInputs(), prompts }), member());

		expect(deck.rhythm).toMatchObject(peak);
	});

	it('leaves out the slides a new user has no data for', () => {
		const deck = assembleWrappedDeck(
			indexOrgActivity({ ...orgInputs(), prompts: [], toolCalls: [], chatTokens: [], automationRuns: new Map() }),
			{
				...member(),
				stories: [{ id: 'unviewed', custom: true, title: 'Unviewed', views: 0 }],
				politeness: scorePoliteness(['[Automation run] thanks', '`select 1`']),
				topWord: null,
				partner: null,
			},
		);

		expect(deck).toMatchObject({ nice: null, story: null, inv: null, partner: null, awards: [] });
		expect(deck.data).toEqual([]);
		expect(deck.tableUsage).toBeUndefined();
	});

	it('counts each measure once per chart, skips pivoted series and keeps titles, breakdowns and metrics separate', () => {
		const chart = {
			chart_type: 'line',
			title: 'Sales by country',
			series: [{ label: 'Revenue', data_key: 'usd' }, { label: 'Revenue' }, { data_key: 'orders' }],
			breakdown_key: 'country',
			x_axis_key: 'month',
		};
		const toolCalls = [
			tool('display_chart', chart),
			tool('display_chart', { ...chart, series: [{ label: 'Revenue' }], breakdown_key: undefined }),
			tool('display_chart', { chart_type: 'line', series: [{ label: 'Christophe' }, { label: 'Claire' }] }),
			tool('display_chart', { chart_type: 'table', title: 'Not a chart' }),
			tool('execute_semantic_query', {
				metrics: ['net_sales', 'net_sales', '{{ params.metric }}'],
				group_by: ['customer__region'],
				where: ['private filter'],
			}),
		];
		const deck = assembleWrappedDeck(indexOrgActivity({ ...orgInputs(), toolCalls }), member());

		expect(Object.fromEntries(deck.data)).toEqual({
			Metrics: [['net_sales', 1]],
			Dimensions: [['customer__region', 1]],
			Measures: [
				['Revenue', 2],
				['orders', 1],
			],
			Breakdowns: [
				['country', 1],
				['month', 1],
			],
			'Chart types': [['line', 3]],
			Charts: [['Sales by country', 2]],
		});
		expect(deck.tableUsage).toBeUndefined();
	});

	it('counts only the member’s own uses of a table across chats, in the deck time zone', () => {
		const toolCalls = [
			sql('investigation', 'select * from orders a join orders b on a.id = b.id'),
			{ ...sql('quick', 'select * from orders'), createdAt: new Date('2026-04-01T01:00:00Z') },
			{ ...sql('quick', 'select * from customers'), userId: COLLEAGUE },
		];
		const org = indexOrgActivity({ ...orgInputs(), timeZone: 'America/New_York', toolCalls });
		const deck = assembleWrappedDeck(org, member());
		expect(deck.data).toEqual([['Tables', [['orders', 2]]]]);
		expect(deck.tableUsage).toEqual({
			distinctTables: 1,
			chats: 2,
			months: [0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0],
			pairedWith: null,
		});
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
			rank: { messages: 2, sqlQueries: 1, hours: 1, conversations: 3 },
		},
		stories: [],
		politeness: scorePoliteness(['Tusen takk for orders', 'show orders again']),
		nicerThanPercent: null,
		topWord: { word: 'orders', count: 2 },
		personality: PERSONALITY,
		awards: [],
		partner: PARTNER,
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
			sql('investigation', 'select * from analytics.fct_orders'),
			sql('investigation', 'select * from fct_orders join dim_customers using (customer_id)'),
			sql('quick', 'select count(*) from stg_payments'),
			{ ...sql('sam-chat', 'select * from fct_orders'), userId: COLLEAGUE },
			tool('display_chart', { chart_type: 'bar', title: 'Orders' }),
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

function sql(chatId: string, query: string): ToolCall {
	return { ...tool('execute_sql', { sql_query: query }), chatId };
}

function tool(toolName: string, toolInput: unknown): ToolCall {
	return { chatId: 'quick', userId: ME, createdAt: new Date('2026-03-05T09:11:00Z'), toolName, toolInput };
}
