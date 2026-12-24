import { and, eq, lt, notExists } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import type { JobHandler } from '../services/scheduler.service';

export const MCP_QUERY_DATA_CLEANUP_JOB_NAME = 'mcp.queryData.cleanup';

export async function runMcpQueryDataCleanup(): Promise<void> {
	await db
		.delete(s.mcpQueryData)
		.where(
			and(
				lt(s.mcpQueryData.expiresAt, new Date()),
				notExists(
					db
						.select({ queryId: s.mcpChartEmbed.queryId })
						.from(s.mcpChartEmbed)
						.where(eq(s.mcpChartEmbed.queryId, s.mcpQueryData.queryId)),
				),
				notExists(
					db
						.select({ queryId: s.mcpMapEmbed.queryId })
						.from(s.mcpMapEmbed)
						.where(eq(s.mcpMapEmbed.queryId, s.mcpQueryData.queryId)),
				),
			),
		)
		.execute();
}

export const mcpQueryDataCleanupHandler: JobHandler = async () => {
	await runMcpQueryDataCleanup();
};
