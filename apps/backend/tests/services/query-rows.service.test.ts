import { pageRender } from '@nao/shared/tools';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getLatestSqlQueryDataByIds, getQueryToolOutputInChat } from '../../src/queries/execute-sql.queries';
import { agentService } from '../../src/services/agent';
import { getChatQueryResult, getQueryRowsPage } from '../../src/services/query-rows.service';

vi.mock('../../src/queries/execute-sql.queries', () => ({
	getLatestSqlQueryDataByIds: vi.fn(),
	getQueryToolOutputInChat: vi.fn(),
}));
vi.mock('../../src/services/agent', () => ({ agentService: { get: vi.fn() } }));

const ROWS = [{ amount: 30 }, { amount: 10 }, { amount: 50 }, { amount: 20 }, { amount: 40 }];
const REQUEST = { chatId: 'chat-1', toolCallId: 'call-1', queryId: 'query_abc', offset: 0 };

describe('getQueryRowsPage', () => {
	beforeEach(() => {
		vi.mocked(getQueryToolOutputInChat).mockReset();
		vi.mocked(agentService.get).mockReset();
	});

	it('returns a page of the persisted result', async () => {
		mockPersistedRows(ROWS);

		const page = await getQueryRowsPage({ ...REQUEST, offset: 2, limit: 2 });

		expect(page).toEqual({ columns: ['amount'], rows: [{ amount: 50 }, { amount: 20 }], totalRows: 5 });
		expect(getQueryToolOutputInChat).toHaveBeenCalledWith('chat-1', 'call-1');
	});

	it.each([undefined, '542b8232-c313-4cb0-97ce-ccf2f5007707'])(
		'refuses to load rows of a newer persisted result for revision %s',
		async (revision) => {
			vi.mocked(getQueryToolOutputInChat).mockResolvedValue({
				id: 'query_abc',
				columns: ['amount'],
				data: ROWS,
				row_count: ROWS.length,
				revision: '04800a19-b2e1-46c5-ad58-8abcbedb1cfc',
			});

			expect(await getQueryRowsPage({ ...REQUEST, revision })).toBeNull();
		},
	);

	it('sorts every row before slicing the page', async () => {
		mockPersistedRows(ROWS);

		const page = await getQueryRowsPage({ ...REQUEST, limit: 2, sort: { column: 'amount', direction: 'desc' } });

		expect(page?.rows).toEqual([{ amount: 50 }, { amount: 40 }]);
	});

	it('returns every row from the offset when no limit is given', async () => {
		mockPersistedRows(ROWS);

		const page = await getQueryRowsPage({ ...REQUEST, offset: 1 });

		expect(page?.rows).toEqual(ROWS.slice(1));
	});

	it('returns unreadable cell positions only with the full result in its original order', async () => {
		const rows = [{ amount: null }, { amount: 10 }, { amount: null }];
		mockPersistedRows(rows, [['amount', [0]]]);

		expect(await getQueryRowsPage(REQUEST)).toEqual({
			columns: ['amount'],
			rows,
			totalRows: 3,
			non_finite_row_indexes: [['amount', [0]]],
		});
		expect(await getQueryRowsPage({ ...REQUEST, offset: 1 })).not.toHaveProperty('non_finite_row_indexes');
		expect(await getQueryRowsPage({ ...REQUEST, limit: 1 })).not.toHaveProperty('non_finite_row_indexes');
		expect(await getQueryRowsPage({ ...REQUEST, sort: { column: 'amount', direction: 'asc' } })).not.toHaveProperty(
			'non_finite_row_indexes',
		);
	});

	it('falls back to the running agent for a query of the current turn', async () => {
		vi.mocked(getQueryToolOutputInChat).mockResolvedValue(null);
		const revision = '04800a19-b2e1-46c5-ad58-8abcbedb1cfc';
		const getQueryResult = vi.fn().mockReturnValue({ columns: ['amount'], data: ROWS, revision });
		vi.mocked(agentService.get).mockReturnValue({ getQueryResult } as never);

		const page = await getQueryRowsPage({ ...REQUEST, limit: 1, revision });

		expect(getQueryResult).toHaveBeenCalledWith('query_abc');
		expect(page).toEqual({ columns: ['amount'], rows: [{ amount: 30 }], totalRows: 5 });
		expect(await getQueryRowsPage(REQUEST)).toBeNull();
	});

	it('ignores a persisted part holding another query', async () => {
		mockPersistedRows(ROWS);
		vi.mocked(agentService.get).mockReturnValue(undefined);

		expect(await getQueryRowsPage({ ...REQUEST, queryId: 'query_other' })).toBeNull();
	});

	it('returns null when the query is nowhere to be found', async () => {
		vi.mocked(getQueryToolOutputInChat).mockResolvedValue(null);
		vi.mocked(agentService.get).mockReturnValue(undefined);

		expect(await getQueryRowsPage(REQUEST)).toBeNull();
	});
});

describe('getChatQueryResult', () => {
	const SAVED = { columns: ['amount'], data: ROWS };

	beforeEach(() => {
		vi.mocked(getLatestSqlQueryDataByIds).mockReset().mockResolvedValue({ query_abc: SAVED });
		vi.mocked(agentService.get).mockReset();
	});

	it('reads the result the running turn holds, without its SQL', async () => {
		const running = { columns: ['amount'], data: [{ amount: 1 }], sqlQuery: 'select 1 as amount' };
		vi.mocked(agentService.get).mockReturnValue({ getQueryResult: () => running } as never);

		expect(await getChatQueryResult('chat-1', 'query_abc')).toEqual({ columns: ['amount'], data: [{ amount: 1 }] });
	});

	it('falls back to the result saved in the chat', async () => {
		expect(await getChatQueryResult('chat-1', 'query_abc')).toEqual(SAVED);
		expect(getLatestSqlQueryDataByIds).toHaveBeenCalledWith('chat-1', new Set(['query_abc']));
	});

	it('caps the rows an inline page reads', async () => {
		const data = Array.from({ length: pageRender.MAX_INLINE_PAGE_ROWS + 1 }, (_, amount) => ({ amount }));
		vi.mocked(getLatestSqlQueryDataByIds).mockResolvedValue({ query_abc: { columns: ['amount'], data } });

		const result = await getChatQueryResult('chat-1', 'query_abc');

		expect(result?.data).toHaveLength(pageRender.MAX_INLINE_PAGE_ROWS);
	});

	it('returns null for a query the chat never ran', async () => {
		expect(await getChatQueryResult('chat-1', 'query_other')).toBeNull();
	});
});

function mockPersistedRows(rows: Record<string, unknown>[], nonFiniteRowIndexes?: [string, number[]][]) {
	vi.mocked(getQueryToolOutputInChat).mockResolvedValue({
		_version: '1',
		data: rows,
		row_count: rows.length,
		columns: ['amount'],
		id: 'query_abc',
		non_finite_row_indexes: nonFiniteRowIndexes,
	});
}
