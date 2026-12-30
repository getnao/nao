import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { runQuery } = vi.hoisted(() => ({ runQuery: vi.fn() }));

vi.mock('../../src/db/db', () => ({ db: { run: runQuery, execute: runQuery } }));

import { checkDatabaseConnection } from '../../src/queries/health.queries';

describe('checkDatabaseConnection', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('sees the database answer again while a stalled query is still pending', async () => {
		runQuery.mockReturnValueOnce(new Promise(() => {}));
		const stalledCheck = checkDatabaseConnection();
		await vi.advanceTimersByTimeAsync(2_000);
		await expect(stalledCheck).resolves.toBe(false);

		runQuery.mockResolvedValueOnce([]);
		const nextCheck = checkDatabaseConnection();
		await vi.advanceTimersByTimeAsync(2_000);
		await expect(nextCheck).resolves.toBe(true);
	});
});
