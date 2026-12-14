import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { WrappedDeck, WrappedSummary } from '../../src/wrapped/types';

const mocks = vi.hoisted(() => ({
	stored: null as WrappedSummary | null,
	written: null as WrappedSummary | null,
	saveWrappedSummary: vi.fn(),
	generateText: vi.fn(),
}));

vi.mock('ai', async (importOriginal) => ({
	...(await importOriginal<typeof import('ai')>()),
	generateText: mocks.generateText,
}));
vi.mock('../../src/services/background-model.service', () => ({
	resolveUserBackgroundModel: vi.fn(async () => ({ provider: 'openai', model: {} })),
}));
vi.mock('../../src/agents/providers', () => ({ disableModelReasoning: (_: unknown, model: unknown) => model }));
vi.mock('../../src/wrapped/wrapped.queries', () => ({
	getStoredWrappedDeck: vi.fn(async () => ({ ...deck(), summary: mocks.stored })),
	getMemberLastProjectId: vi.fn(async () => 'project-id'),
	saveWrappedSummary: mocks.saveWrappedSummary,
}));

import { getWrappedSummary, summaryFacts, usesOnlyKnownNumbers } from '../../src/wrapped/summary.service';

describe('getWrappedSummary', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.stored = null;
		mocks.generateText.mockImplementation(async () => ({ output: mocks.written }));
	});

	it('writes the summary on the first open and keeps it', async () => {
		mocks.written = summary('1,284 messages, all of them curious');

		expect(await getWrappedSummary('org-id', 'user-id', 'UTC')).toEqual(mocks.written);
		expect(mocks.saveWrappedSummary).toHaveBeenCalledWith('org-id', 'user-id', 2026, mocks.written);
	});

	it('returns the stored summary without asking the LLM again', async () => {
		mocks.stored = summary('Already written');

		expect(await getWrappedSummary('org-id', 'user-id', 'UTC')).toEqual(mocks.stored);
		expect(mocks.generateText).not.toHaveBeenCalled();
	});

	it('drops a summary quoting a number the deck does not hold', async () => {
		mocks.written = summary('5,000 queries and counting');

		expect(await getWrappedSummary('org-id', 'user-id', 'UTC')).toBeNull();
		expect(mocks.saveWrappedSummary).not.toHaveBeenCalled();
	});
});

describe('usesOnlyKnownNumbers', () => {
	it.each([
		['1,284 messages', true],
		['top 3% of the team', true],
		['12 weekends in a row', true],
		['3417 SQL queries', true],
		['Kind to nao, 82 out of 100', true],
		['2,000 charts', false],
	])('%s → %s', (headline, expected) => {
		expect(usesOnlyKnownNumbers(summary(headline), summaryFacts(deck()))).toBe(expected);
	});

	it('keeps table and colleague names away from the LLM', () => {
		const facts = JSON.stringify(summaryFacts(deck()));

		expect(facts).not.toContain('fct_orders');
		expect(facts).not.toContain('Sam Rivera');
	});

	it('does not give the summary a score for a member with no typed prompts', () => {
		expect(summaryFacts({ ...deck(), nice: null }).politeness).toBeNull();
	});
});

function summary(headline: string): WrappedSummary {
	return { headline, blurb: 'You asked, nao answered, and the data told its story.', highlights: ['a', 'b', 'c'] };
}

function deck(): WrappedDeck {
	return {
		year: 2026,
		firstName: 'Alex',
		messages: 1284,
		conversations: 212,
		sqlQueries: 3417,
		hours: 96,
		topPct: 3,
		topBy: 'sqlQueries',
		data: [['Tables', [['fct_orders', 412]]]],
		nice: { score: 82, verdict: 'Kind', nicerThanPercent: 75, word: ['revenue', 214], chips: [] },
		story: null,
		inv: null,
		rhythm: {
			peakDay: 'Thursday',
			peakHour: 12,
			busiest: 'October',
			heat: [],
			months: [],
			channels: [['UI', 100]],
		},
		awards: [],
		partner: {
			name: 'Sam Rivera',
			similarity: 91,
			tables: 14,
			topTable: 'fct_orders',
			traits: [{ label: 'Shared data', score: 94, detail: '14 tables, led by fct_orders' }],
		},
		chart: {
			id: 'scatter',
			name: 'Scatter',
			title: 'The Detective',
			zinger: 'Nothing happens alone.',
			why: 'You explored lots of tables.',
			topPct: 8,
			stat: { value: '42', label: 'different tables explored' },
			teammates: 0,
		},
		topTable: 'fct_orders',
	};
}
