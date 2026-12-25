import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestCaller } from '../helpers/trpc-caller';

const mocks = vi.hoisted(() => ({
	isCloud: false,
	listLogs: vi.fn(async () => []),
}));

vi.mock('../../src/env', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/env')>()),
	get isCloud() {
		return mocks.isCloud;
	},
}));
vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectByUserId: vi.fn(async () => ({ id: 'project-id', orgId: 'org-id', name: 'Project', path: null })),
	getUserRoleInProject: vi.fn(async () => 'admin'),
}));
vi.mock('../../src/queries/log.queries', () => ({ listLogs: mocks.listLogs }));

import { logRoutes } from '../../src/trpc/log.routes';
import { router } from '../../src/trpc/trpc';
import { LOG_EXPORT_MAX_ENTRIES } from '../../src/types/log';

const testRouter = router(logRoutes);
const caller = createTestCaller(testRouter);

describe('log routes tenant scoping', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it.each(['listLogs', 'exportLogs'] as const)(
		'keeps project-less logs, which belong to no tenant, out of a cloud admin %s',
		async (procedure) => {
			mocks.isCloud = true;

			await caller[procedure]({});
			expect(mocks.listLogs).toHaveBeenCalledWith('project-id', expect.anything(), {
				includeProjectlessLogs: false,
			});
		},
	);

	it.each(['listLogs', 'exportLogs'] as const)(
		'shows project-less system logs to a self-hosted admin %s',
		async (procedure) => {
			mocks.isCloud = false;

			await caller[procedure]({});
			expect(mocks.listLogs).toHaveBeenCalledWith('project-id', expect.anything(), {
				includeProjectlessLogs: true,
			});
		},
	);

	it('forwards level and 24-hour range filters to listLogs', async () => {
		mocks.isCloud = false;
		const from = new Date(Date.now() - 24 * 60 * 60 * 1000);

		await caller.listLogs({ level: 'error', from, limit: 200 });

		expect(mocks.listLogs).toHaveBeenCalledWith(
			'project-id',
			{ level: 'error', from, limit: 200 },
			{ includeProjectlessLogs: true },
		);
	});
});

describe('log.exportLogs', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.isCloud = false;
	});

	it('exports every log of the filtered range, oldest first', async () => {
		mocks.listLogs.mockResolvedValueOnce([{ id: 'newer' }, { id: 'older' }] as never);
		const from = new Date('2026-12-16T10:00:00.000Z');
		const to = new Date('2026-12-16T11:00:00.000Z');

		const result = await caller.exportLogs({ level: 'error', source: 'http', from, to });

		expect(result).toEqual({ logs: [{ id: 'older' }, { id: 'newer' }], isTruncated: false });
		expect(mocks.listLogs).toHaveBeenCalledWith(
			'project-id',
			{ level: 'error', source: 'http', from, to, limit: LOG_EXPORT_MAX_ENTRIES + 1 },
			{ includeProjectlessLogs: true },
		);
	});

	it('keeps the newest logs and flags the export as truncated past the cap', async () => {
		const newestFirst = Array.from({ length: LOG_EXPORT_MAX_ENTRIES + 1 }, (_, index) => ({ id: `log-${index}` }));
		mocks.listLogs.mockResolvedValueOnce(newestFirst as never);

		const { logs, isTruncated } = await caller.exportLogs({});

		expect(isTruncated).toBe(true);
		expect(logs).toHaveLength(LOG_EXPORT_MAX_ENTRIES);
		expect(logs[0]).toEqual({ id: `log-${LOG_EXPORT_MAX_ENTRIES - 1}` });
		expect(logs.at(-1)).toEqual({ id: 'log-0' });
	});
});
