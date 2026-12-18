import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ compileSemanticQuery: vi.fn() }));

vi.mock('../../src/services/license.service', () => ({
	hasFeature: vi.fn(async () => false),
	LICENSE_FEATURES: { excludeColumns: 'exclude-columns' },
}));
vi.mock('../../src/queries/execute-sql.queries', () => ({
	EXECUTE_SEMANTIC_QUERY_TOOL_NAME: 'execute_semantic_query',
	getExecuteSqlPartByQueryIdInChat: vi.fn(async () => null),
	updateExecuteSqlPart: vi.fn(),
}));
vi.mock('../../src/services/semantic-layer.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/semantic-layer.service')>()),
	compileSemanticQuery: mocks.compileSemanticQuery,
}));

import { runSemanticQuery } from '../../src/agents/tools/execute-semantic-query';
import { createToolContext } from '../helpers/tool-context';

beforeEach(() => {
	vi.clearAllMocks();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('execute_semantic_query', () => {
	it.each([
		{
			reason: 'a statement injected through a where filter',
			sql: 'SELECT revenue FROM orders WHERE (1=1) ; DELETE FROM orders; SELECT 1 WHERE (1=1)',
			error: /Write SQL operations are disabled/,
		},
		{
			reason: 'a passthrough call',
			sql: "SELECT * FROM postgres_query('lake', 'SELECT rolpassword FROM pg_authid')",
			error: /passthrough/,
		},
	])('runs the SQL checks of execute_sql on the compiled SQL and refuses $reason', async ({ sql, error }) => {
		mocks.compileSemanticQuery.mockResolvedValue({ sql, database_id: 'warehouse', dialect: 'postgres' });
		const fetch = vi.fn(async () => Response.json({ data: [], row_count: 0, columns: [] }));
		vi.stubGlobal('fetch', fetch);

		await expect(
			runSemanticQuery(
				{ metrics: ['revenue'], where: ['1=1) ; DELETE FROM orders; SELECT 1 WHERE (1=1'] },
				createToolContext(),
			),
		).rejects.toThrow(error);
		expect(fetch).not.toHaveBeenCalled();
	});
});
