import '../../src/env';

import { beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { runMcpQueryDataCleanup } from '../../src/handlers/mcp-query-data-cleanup.handler';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

describe('mcp query data cleanup', () => {
	beforeAll(async () => {
		await db.insert(s.user).values({ id: 'user-1', name: 'User', email: 'user@example.com' });
		await db.insert(s.project).values({ id: 'project-1', name: 'Project', type: 'local', path: '/tmp/project' });
		await db.insert(s.mcpCallLog).values({
			id: 'log-1',
			projectId: 'project-1',
			userId: 'user-1',
			toolName: 'execute_sql',
			success: true,
		});
		const expired = new Date(Date.now() - 60_000);
		await db.insert(s.mcpQueryData).values(
			['query-stale', 'query-chart', 'query-map'].map((queryId) => ({
				queryId,
				callLogId: 'log-1',
				projectId: 'project-1',
				columns: ['n'],
				data: [{ n: 1 }],
				expiresAt: expired,
			})),
		);
		await db.insert(s.mcpChartEmbed).values({
			chartEmbedId: 'chart-1',
			queryId: 'query-chart',
			chartConfig: {
				chartType: 'bar',
				xAxisKey: 'n',
				xAxisType: 'category',
				series: [{ data_key: 'n' }],
				title: 'Chart',
			},
		});
		await db.insert(s.mcpMapEmbed).values({
			mapEmbedId: 'map-1',
			queryId: 'query-map',
			mapConfig: { query_id: 'query-map', map_type: 'points', title: 'Map' },
		});
	});

	it('deletes expired query rows that no chart or map embed still needs', async () => {
		await runMcpQueryDataCleanup();

		const remaining = await db.select({ queryId: s.mcpQueryData.queryId }).from(s.mcpQueryData);
		expect(remaining.map((row) => row.queryId).sort()).toEqual(['query-chart', 'query-map']);
	});
});
