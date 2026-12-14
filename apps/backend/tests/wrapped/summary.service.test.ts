import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { WrappedDeck, WrappedSummary } from '../../src/wrapped/types';

const mocks = vi.hoisted(() => ({
	stored: null as WrappedSummary | null,
	recomputed: {} as Partial<WrappedDeck>,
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
	getStoredWrappedDeck: vi.fn(async () => ({ ...deck(), ...mocks.recomputed, summary: mocks.stored })),
	getMemberLastProjectId: vi.fn(async () => 'project-id'),
	saveWrappedSummary: mocks.saveWrappedSummary,
}));

import { getWrappedSummary, summaryFacts } from '../../src/wrapped/summary.service';

describe('getWrappedSummary', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.stored = null;
		mocks.recomputed = {};
	});

	it('keeps only the short closing line on the first open', async () => {
		const blurb = 'You kept asking why, even when the first answer sounded right.';
		mocks.generateText.mockResolvedValueOnce({ text: `  ${blurb}\n` });

		expect(await getWrappedSummary('org-id', 'user-id', 'UTC')).toEqual({ blurb });
		expect(mocks.saveWrappedSummary).toHaveBeenCalledWith('org-id', 'user-id', 2026, { blurb });
	});

	it('does not keep a card written for a deck an admin recomputed meanwhile', async () => {
		mocks.generateText.mockImplementationOnce(async () => {
			mocks.recomputed = { messages: 9_999 };
			return { text: 'You kept asking why, even when the first answer sounded right.' };
		});

		expect(await getWrappedSummary('org-id', 'user-id', 'UTC')).not.toBeNull();
		expect(mocks.saveWrappedSummary).not.toHaveBeenCalled();
	});

	it('returns a legacy summary without asking the LLM again', async () => {
		mocks.stored = { headline: 'Already written', blurb: 'Your year in data.', highlights: ['a', 'b', 'c'] };

		expect(await getWrappedSummary('org-id', 'user-id', 'UTC')).toEqual(mocks.stored);
		expect(mocks.generateText).not.toHaveBeenCalled();
	});

	it.each([
		'You ran 5,000 queries this year.',
		'You sent 1,284 messages.',
		'You came back. You asked again.',
		'First highlight\nSecond highlight',
		'Keep asking why '.repeat(7),
		'Great job!',
	])('falls back without storing cluttered copy: %s', async (text) => {
		mocks.generateText.mockResolvedValueOnce({ text });

		expect(await getWrappedSummary('org-id', 'user-id', 'UTC')).toBeNull();
		expect(mocks.saveWrappedSummary).not.toHaveBeenCalled();
	});
});

describe('summaryFacts', () => {
	it('shares the habit but keeps table and member names away from the LLM', () => {
		const facts = JSON.stringify(summaryFacts(deck()));

		expect(facts).toContain('You explored lots of tables.');
		expect(facts).not.toContain('Alex');
		expect(facts).not.toContain('fct_orders');
		expect(facts).not.toContain('Sam Rivera');
	});

	it('does not give the summary a score for a member with no typed prompts', () => {
		expect(summaryFacts({ ...deck(), nice: null }).politeness).toBeNull();
	});
});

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
