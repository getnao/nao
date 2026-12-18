import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RunSqlQueryTag } from '../../src/services/sql-query-tag.service';
import { executeWarehouseSql } from '../../src/services/warehouse-sql.service';

const QUERY_TAG: RunSqlQueryTag = {
	config: { template: 'nao {{ user_email }} {{ database_id }}', position: 'end' },
	variables: {
		user_id: 'user-1',
		user_email: 'ada@example.com',
		user_groups: '',
		project_id: 'project-1',
		chat_id: 'chat-1',
		source: 'web',
	},
	defaultDatabaseId: '',
};

afterEach(() => {
	vi.unstubAllGlobals();
});

const SECURITY_OFF = {
	enforceExcludedColumns: false,
	tableAccess: { enforced: false },
	columnSecurity: { enforced: false },
	rowSecurity: { enforced: false },
} as const;

describe('executeWarehouseSql', () => {
	describe('with a query that never returns', () => {
		const hangingFetch = vi.fn(
			(_url: string, init: RequestInit & { timeout?: boolean }) =>
				new Promise<Response>((_resolve, reject) => {
					init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
				}),
		);

		beforeEach(() => {
			vi.useFakeTimers();
			vi.stubGlobal('fetch', hangingFetch);
			vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
				const deadline = new AbortController();
				setTimeout(
					() => deadline.abort(new DOMException('The operation timed out.', 'TimeoutError')),
					milliseconds,
				);
				return deadline.signal;
			});
		});

		afterEach(() => {
			vi.useRealTimers();
			vi.restoreAllMocks();
			hangingFetch.mockClear();
		});

		it("turns off Bun's idle timeout and stops when the run is aborted", async () => {
			const run = new AbortController();
			const query = executeWarehouseSql('SELECT 1', {
				projectFolder: '/project',
				...SECURITY_OFF,
				signal: run.signal,
			});

			run.abort();

			await expect(query).rejects.toMatchObject({ name: 'AbortError' });
			expect(hangingFetch.mock.calls[0][1]).toMatchObject({ timeout: false });
		});

		it('stops after 30 minutes when nobody aborts the run', async () => {
			const query = executeWarehouseSql('SELECT 1', { projectFolder: '/project', ...SECURITY_OFF });
			const outcome = expect(query).rejects.toThrow('stopped after running for 30 minutes');

			await vi.advanceTimersByTimeAsync(29 * 60_000);
			expect(hangingFetch.mock.calls[0][1].signal?.aborted).toBe(false);
			await vi.advanceTimersByTimeAsync(60_000);

			await outcome;
		});
	});

	it.each([
		{
			name: 'sends the rendered tag of the run',
			queryTag: QUERY_TAG,
			expected: { comment: 'nao ada@example.com lake', position: 'end' },
		},
		{ name: 'sends no tag for a project that tags nothing', queryTag: null, expected: undefined },
	])('$name', async ({ queryTag, expected }) => {
		const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
			Response.json({ data: [], row_count: 0, columns: [] }),
		);
		vi.stubGlobal('fetch', fetchMock);

		await executeWarehouseSql('SELECT 1', {
			projectFolder: '/project',
			databaseId: 'lake',
			...SECURITY_OFF,
			queryTag,
		});

		const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
		expect(body.sql).toBe('SELECT 1');
		expect(body.query_tag).toEqual(expected);
	});
});
