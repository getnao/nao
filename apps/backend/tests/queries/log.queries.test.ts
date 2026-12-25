import '../../src/env';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { listLogs } from '../../src/queries/log.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const PROJECT_ID = 'log-project';
const OTHER_PROJECT_ID = 'other-log-project';

describe('listLogs', () => {
	beforeAll(async () => {
		await db.insert(s.project).values([
			{ id: PROJECT_ID, name: 'Log Project', type: 'local', path: '/tmp/log-project' },
			{ id: OTHER_PROJECT_ID, name: 'Other Log Project', type: 'local', path: '/tmp/other-log-project' },
		]);
	});

	beforeEach(async () => {
		await db.delete(s.log);
	});

	afterAll(() => {
		db.$client.close();
	});

	it('filters error logs over the last 24 hours in newest-first order with tenant scoping', async () => {
		const now = Date.now();
		const hoursAgo = (hours: number) => new Date(now - hours * 60 * 60 * 1000);
		const from = hoursAgo(24);

		await db.insert(s.log).values([
			{ id: 'err-project-recent', level: 'error', source: 'agent', message: 'recent error', projectId: PROJECT_ID, createdAt: hoursAgo(2) },
			{ id: 'err-project-older', level: 'error', source: 'http', message: 'older error', projectId: PROJECT_ID, createdAt: hoursAgo(12) },
			{ id: 'err-projectless', level: 'error', source: 'system', message: 'system error', projectId: null, createdAt: hoursAgo(6) },
			{ id: 'err-other-project', level: 'error', source: 'agent', message: 'other error', projectId: OTHER_PROJECT_ID, createdAt: hoursAgo(3) },
			{ id: 'err-too-old', level: 'error', source: 'http', message: 'stale error', projectId: PROJECT_ID, createdAt: hoursAgo(25) },
			{ id: 'info-recent', level: 'info', source: 'http', message: 'info', projectId: PROJECT_ID, createdAt: hoursAgo(1) },
		]);

		const cloudLogs = await listLogs(
			PROJECT_ID,
			{ level: 'error', from, limit: 200 },
			{ includeProjectlessLogs: false },
		);
		expect(cloudLogs.map((entry) => entry.id)).toEqual(['err-project-recent', 'err-project-older']);

		const selfHostedLogs = await listLogs(
			PROJECT_ID,
			{ level: 'error', from, limit: 200 },
			{ includeProjectlessLogs: true },
		);
		expect(selfHostedLogs.map((entry) => entry.id)).toEqual([
			'err-project-recent',
			'err-projectless',
			'err-project-older',
		]);
	});

	it('uses composite indexes instead of scanning all logs in the 24-hour window', async () => {
		const now = Date.now();
		const rows = Array.from({ length: 1_000 }, (_, index) => ({
			id: `bulk-${index}`,
			level: index % 200 === 0 ? ('error' as const) : ('info' as const),
			source: 'http' as const,
			message: `message ${index}`,
			projectId: index % 5 === 0 ? null : index % 2 === 0 ? PROJECT_ID : OTHER_PROJECT_ID,
			createdAt: new Date(now - index * 60_000),
		}));
		await db.insert(s.log).values(rows);
		db.$client.exec('ANALYZE');

		const fromMs = now - 24 * 60 * 60 * 1000;
		const explain = (sql: string, ...params: unknown[]) =>
			(db.$client.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>)
				.map((row) => row.detail)
				.join('\n');

		const cloudErrorPlan = explain(
			'SELECT * FROM log WHERE project_id = ? AND level = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 200',
			PROJECT_ID,
			'error',
			fromMs,
		);
		expect(cloudErrorPlan).toContain('log_projectId_level_createdAt_idx');

		const selfHostedErrorPlan = explain(
			'SELECT * FROM log WHERE (project_id = ? OR project_id IS NULL) AND level = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 200',
			PROJECT_ID,
			'error',
			fromMs,
		);
		expect(selfHostedErrorPlan).toContain('log_level_createdAt_idx');

		const cloudAllLevelsPlan = explain(
			'SELECT * FROM log WHERE project_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 200',
			PROJECT_ID,
			fromMs,
		);
		expect(cloudAllLevelsPlan).toContain('log_projectId_createdAt_idx');
	});
});
