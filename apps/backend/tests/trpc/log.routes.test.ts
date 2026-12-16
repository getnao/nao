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
});

describe('log.exportLogs', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.isCloud = false;
	});

	it('exports every log of the filtered range, oldest first, up to the export cap', async () => {
		mocks.listLogs.mockResolvedValueOnce([{ id: 'newer' }, { id: 'older' }] as never);
		const from = new Date('2026-12-16T10:00:00.000Z');
		const to = new Date('2026-12-16T11:00:00.000Z');

		const logs = await caller.exportLogs({ level: 'error', source: 'http', from, to });

		expect(logs).toEqual([{ id: 'older' }, { id: 'newer' }]);
		expect(mocks.listLogs).toHaveBeenCalledWith(
			'project-id',
			{ level: 'error', source: 'http', from, to, limit: LOG_EXPORT_MAX_ENTRIES },
			{ includeProjectlessLogs: true },
		);
	});
});
