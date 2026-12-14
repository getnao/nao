import { describe, expect, it } from 'vitest';

import type { TestRunSummary } from '@/components/settings/test-run-types';
import { buildRunQueue, countRunsAhead } from '@/components/settings/test-run-types';

describe('buildRunQueue', () => {
	it('puts the running runs first, then the queued ones oldest first and by id, as the server starts them', () => {
		const sameTime = '2026-12-02T10:00:00.000Z';
		const queue = buildRunQueue(
			[
				activeRun('queued-b', 'queued', sameTime),
				activeRun('done', 'completed'),
				activeRun('queued-a', 'queued', sameTime),
				activeRun('queued-older', 'queued', '2026-12-02T09:00:00.000Z'),
				activeRun('running', 'running'),
			],
			null,
		);

		expect(queue.runs.map((run) => run.id)).toEqual(['running', 'queued-older', 'queued-a', 'queued-b']);
	});
});

describe('countRunsAhead', () => {
	it.each([
		{ case: 'nothing is active', runs: [], maxConcurrentThreads: 8, threads: 4, runsAhead: 0 },
		{
			case: 'its threads fit',
			runs: [activeRun('a', 'running', undefined, 4)],
			maxConcurrentThreads: 8,
			threads: 4,
			runsAhead: 0,
		},
		{
			case: 'its threads do not fit',
			runs: [activeRun('a', 'running', undefined, 6)],
			maxConcurrentThreads: 8,
			threads: 4,
			runsAhead: 1,
		},
		{
			case: 'runs go one at a time',
			runs: [activeRun('a', 'running', undefined, 1)],
			maxConcurrentThreads: null,
			threads: 1,
			runsAhead: 1,
		},
		{
			case: 'other runs already wait',
			runs: [activeRun('a', 'running', undefined, 1), activeRun('b', 'queued')],
			maxConcurrentThreads: 8,
			threads: 1,
			runsAhead: 2,
		},
	])('counts $runsAhead runs ahead when $case', ({ runs, maxConcurrentThreads, threads, runsAhead }) => {
		expect(countRunsAhead({ runs, maxConcurrentThreads }, threads)).toBe(runsAhead);
	});
});

function activeRun(
	id: string,
	status: TestRunSummary['status'],
	createdAt = '2026-12-02T08:00:00.000Z',
	threads = 1,
): TestRunSummary {
	return { id, status, createdAt, threads } as unknown as TestRunSummary;
}
