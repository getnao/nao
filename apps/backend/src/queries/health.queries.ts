import { sql } from 'drizzle-orm';

import { db } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';

const HEALTH_CHECK_TIMEOUT_MS = 2_000;

let pendingHealthCheck: Promise<boolean> | undefined;

/** Shares the running check so probes cannot pile up. The timeout ends the shared check itself, so a stalled query never decides later ones. */
export function checkDatabaseConnection(): Promise<boolean> {
	pendingHealthCheck ??= Promise.race([isDatabaseAnswering(), resolveFalseAfter(HEALTH_CHECK_TIMEOUT_MS)]).finally(
		() => {
			pendingHealthCheck = undefined;
		},
	);
	return pendingHealthCheck;
}

async function isDatabaseAnswering(): Promise<boolean> {
	try {
		await runHealthQuery();
		return true;
	} catch {
		return false;
	}
}

async function runHealthQuery(): Promise<unknown> {
	if (dbConfig.dialect === Dialect.Postgres) {
		return (db as unknown as { execute(query: ReturnType<typeof sql>): Promise<unknown> }).execute(sql`select 1`);
	}
	return db.run(sql`select 1`);
}

function resolveFalseAfter(timeoutMs: number): Promise<boolean> {
	return new Promise((resolve) => {
		setTimeout(() => resolve(false), timeoutMs).unref();
	});
}
