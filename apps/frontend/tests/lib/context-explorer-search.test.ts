import { describe, expect, it } from 'vitest';

import {
	consumeHistoricalContextDiffSearch,
	consumeOpenTestsSearch,
	getDocViewTestsPage,
	getHistoricalContextDiffTarget,
	parseContextExplorerCommit,
	parseContextExplorerPath,
	requiresFileTree,
	validateContextExplorerSearch,
} from '@/lib/context-explorer-search';

describe('context explorer search', () => {
	it('keeps a safe file path for initial selection', () => {
		expect(validateContextExplorerSearch({ path: '/models/revenue.sql' })).toEqual({
			path: '/models/revenue.sql',
		});
		expect(parseContextExplorerPath('/RULES.md')).toBe('/RULES.md');
	});

	it.each([undefined, '', 'RULES.md', '/../RULES.md', '/folder/../RULES.md', '/folder\\RULES.md'])(
		'ignores unsafe or invalid path %s',
		(path) => {
			expect(validateContextExplorerSearch({ path })).toEqual({});
		},
	);

	it('keeps the personal skill a link opens, and ignores a malformed name', () => {
		expect(validateContextExplorerSearch({ skill: 'weekly-orders' })).toEqual({ skill: 'weekly-orders' });
		expect(validateContextExplorerSearch({ skill: '../weekly orders' })).toEqual({});
	});

	it('keeps the warehouse connection whose credentials are open', () => {
		expect(validateContextExplorerSearch({ connection: 'sales warehouse' })).toEqual({
			connection: 'sales warehouse',
		});
		expect(validateContextExplorerSearch({ connection: '' })).toEqual({});
	});

	it('keeps a complete historical diff target and consumes its transient commits', () => {
		const search = validateContextExplorerSearch({
			path: '/models/revenue.sql',
			from: 'a'.repeat(40),
			to: 'B'.repeat(64),
		});

		expect(getHistoricalContextDiffTarget(search)).toEqual({
			path: '/models/revenue.sql',
			from: 'a'.repeat(40),
			to: 'B'.repeat(64),
		});
		expect(consumeHistoricalContextDiffSearch(search)).toEqual({ path: '/models/revenue.sql' });
	});

	it.each(['abc1234', 'g'.repeat(40), 'a'.repeat(39), 'a'.repeat(65), undefined])(
		'ignores invalid historical commit %s',
		(commit) => {
			expect(parseContextExplorerCommit(commit)).toBeUndefined();
			expect(
				validateContextExplorerSearch({
					path: '/RULES.md',
					from: commit,
					to: 'b'.repeat(40),
				}),
			).toEqual({ path: '/RULES.md' });
		},
	);

	it('keeps where the Tests drawer is, with or without an open file', () => {
		expect(validateContextExplorerSearch({ testRun: 'run-1' })).toEqual({ testRun: 'run-1' });
		expect(
			validateContextExplorerSearch({ path: '/RULES.md', test: '/tests/revenue.yml', testRun: 'run-2' }),
		).toEqual({
			path: '/RULES.md',
			test: '/tests/revenue.yml',
			testRun: 'run-2',
		});
	});

	it.each([
		[{ test: '/tests/../RULES.md' }, {}],
		[{ test: 'tests/revenue.yml', testRun: 'run-1' }, { testRun: 'run-1' }],
		[{ test: '/tests/revenue.yml', testRun: '../run' }, { test: '/tests/revenue.yml' }],
	])('ignores an invalid Tests drawer location %o', (search, expected) => {
		expect(validateContextExplorerSearch(search)).toEqual(expected);
	});

	it('keeps the Tests drawer location when consuming a historical diff', () => {
		const search = validateContextExplorerSearch({
			path: '/RULES.md',
			from: 'a'.repeat(40),
			to: 'b'.repeat(40),
			test: '/tests/revenue.yml',
		});

		expect(consumeHistoricalContextDiffSearch(search)).toEqual({ path: '/RULES.md', test: '/tests/revenue.yml' });
	});

	it('keeps a request to open the Tests drawer until it is consumed', () => {
		const search = validateContextExplorerSearch({ path: '/RULES.md', tests: 'open' });

		expect(search).toEqual({ path: '/RULES.md', tests: 'open' });
		expect(consumeOpenTestsSearch(search)).toEqual({ path: '/RULES.md' });
		expect(validateContextExplorerSearch({ tests: 'closed' })).toEqual({});
	});

	it.each([
		{ search: { path: '/RULES.md' }, expected: null },
		{ search: { path: '/RULES.md', tests: 'open' as const }, expected: { type: 'suite' } },
		{ search: { testRun: 'run-1' }, expected: { type: 'suite' } },
		{
			search: { tests: 'open' as const, test: '/tests/revenue.yml' },
			expected: { type: 'test', path: '/tests/revenue.yml' },
		},
		{ search: { test: '/RULES.md' }, expected: null },
	])('shows the tests page of $search in the doc view', ({ search, expected }) => {
		expect(getDocViewTestsPage(search)).toEqual(expected);
	});

	it('does not activate a partial historical range', () => {
		const search = validateContextExplorerSearch({
			path: '/RULES.md',
			from: 'a'.repeat(40),
		});

		expect(search).toEqual({ path: '/RULES.md' });
		expect(getHistoricalContextDiffTarget(search)).toBeNull();
	});

	it.each([
		{
			search: { path: '/RULES.md', recommendation: 'rec-1' },
			expected: { path: '/RULES.md', recommendation: 'rec-1' },
		},
		{ search: { recommendation: 'rec-1' }, expected: {} },
		{ search: { path: '../RULES.md', recommendation: 'rec-1' }, expected: {} },
		{ search: { path: '/RULES.md', recommendation: 'rec 1' }, expected: { path: '/RULES.md' } },
	])('keeps the recommendation to show over the file opened in $search', ({ search, expected }) => {
		expect(validateContextExplorerSearch(search)).toEqual(expected);
	});

	it.each([
		{ search: { path: '/RULES.md' }, expected: false },
		{ search: { path: '/RULES.md', from: 'a'.repeat(40) }, expected: false },
		{ search: { path: '/RULES.md', from: 'a'.repeat(40), to: 'b'.repeat(40) }, expected: true },
		{ search: { test: '/tests/revenue.yml' }, expected: false },
		{ search: { testRun: 'run-1' }, expected: false },
		{ search: { tests: 'open' as const }, expected: false },
	])('needs the file tree for $search: $expected', ({ search, expected }) => {
		expect(requiresFileTree(search)).toBe(expected);
	});
});
