import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	CONTEXT_RECOMMENDATIONS_JOB_NAME,
	contextRecommendationsHandler,
	contextRecommendationsJobUniqueKey,
	ensureContextRecommendationsSchedule,
	ensureContextRecommendationsSchedules,
	resolveContextRecommendationsScope,
} from '../../src/handlers/context-recommendations.handler';

const mocks = vi.hoisted(() => ({
	deleteJobByUniqueKey: vi.fn(),
	ensureRecurring: vi.fn(),
	execute: vi.fn(),
	getAnalysisPeriod: vi.fn(),
	getFirstProjectAdminUserId: vi.fn(),
	getLatestRun: vi.fn(),
	hasActiveDays: vi.fn(),
	hasNewUserTurn: vi.fn(),
	listProjectRecommendationScheduleConfigs: vi.fn(),
	startContextRecommendations: vi.fn(),
}));

vi.mock('../../src/queries/context-recommendation.queries', () => ({
	getAnalysisPeriod: mocks.getAnalysisPeriod,
	getFirstProjectAdminUserId: mocks.getFirstProjectAdminUserId,
	getLatestRun: mocks.getLatestRun,
	hasActiveDays: mocks.hasActiveDays,
	hasNewUserTurn: mocks.hasNewUserTurn,
	listProjectRecommendationScheduleConfigs: mocks.listProjectRecommendationScheduleConfigs,
}));

vi.mock('../../src/utils/logger', () => ({
	logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../src/queries/scheduled-job.queries', () => ({
	deleteJobByUniqueKey: mocks.deleteJobByUniqueKey,
}));

vi.mock('../../src/services/context-recommendations.service', () => ({
	startContextRecommendations: mocks.startContextRecommendations,
}));

vi.mock('../../src/services/scheduler.service', () => ({
	ensureRecurring: mocks.ensureRecurring,
}));

describe('context recommendations scheduling', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getLatestRun.mockResolvedValue(null);
		mocks.execute.mockResolvedValue(undefined);
		mocks.startContextRecommendations.mockResolvedValue(mocks.execute);
	});

	it('uses one recurring job key per project', async () => {
		await ensureContextRecommendationsSchedule('project-daily', 'daily', { reset: true });
		await ensureContextRecommendationsSchedule('project-monthly', 'monthly');

		expect(mocks.ensureRecurring).toHaveBeenCalledTimes(2);
		expect(mocks.ensureRecurring).toHaveBeenNthCalledWith(1, {
			name: CONTEXT_RECOMMENDATIONS_JOB_NAME,
			cron: '0 3 * * *',
			uniqueKey: contextRecommendationsJobUniqueKey('project-daily'),
			payload: { projectId: 'project-daily' },
			resetRunAtOnConflict: true,
		});
		expect(mocks.ensureRecurring).toHaveBeenNthCalledWith(2, {
			name: CONTEXT_RECOMMENDATIONS_JOB_NAME,
			cron: '0 3 1 * *',
			uniqueKey: contextRecommendationsJobUniqueKey('project-monthly'),
			payload: { projectId: 'project-monthly' },
			resetRunAtOnConflict: undefined,
		});
	});

	it('registers every project schedule on startup and removes the legacy global job', async () => {
		mocks.listProjectRecommendationScheduleConfigs.mockResolvedValue([
			{ projectId: 'project-default', frequency: null },
			{ projectId: 'project-monthly', frequency: 'monthly' },
		]);

		await ensureContextRecommendationsSchedules();

		expect(mocks.deleteJobByUniqueKey).toHaveBeenCalledWith(CONTEXT_RECOMMENDATIONS_JOB_NAME);
		expect(mocks.ensureRecurring).toHaveBeenCalledTimes(2);
		expect(mocks.ensureRecurring).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				cron: '0 3 * * 1',
				uniqueKey: contextRecommendationsJobUniqueKey('project-default'),
				payload: { projectId: 'project-default' },
			}),
		);
		expect(mocks.ensureRecurring).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				cron: '0 3 1 * *',
				uniqueKey: contextRecommendationsJobUniqueKey('project-monthly'),
				payload: { projectId: 'project-monthly' },
			}),
		);
	});

	it.each([
		{ isFirstRun: true, eligible: false },
		{ isFirstRun: true, eligible: true },
		{ isFirstRun: false, eligible: false },
		{ isFirstRun: false, eligible: true },
	])('runs only when eligible (first run: $isFirstRun, eligible: $eligible)', async ({ isFirstRun, eligible }) => {
		const start = new Date('2026-12-01T03:00:00Z');
		const end = new Date('2026-12-22T03:00:00Z');
		mocks.getAnalysisPeriod.mockResolvedValue({ start, end, isFirstRun });
		mocks.hasActiveDays.mockResolvedValue(eligible);
		mocks.hasNewUserTurn.mockResolvedValue(eligible);

		await contextRecommendationsHandler({ projectId: 'project-1' }, {} as never);

		if (isFirstRun) {
			expect(mocks.hasActiveDays).toHaveBeenCalledWith('project-1', start, end, 3);
			expect(mocks.hasNewUserTurn).not.toHaveBeenCalled();
		} else {
			expect(mocks.hasNewUserTurn).toHaveBeenCalledWith('project-1', start, end);
			expect(mocks.hasActiveDays).not.toHaveBeenCalled();
		}
		if (eligible) {
			expect(mocks.startContextRecommendations).toHaveBeenCalledWith('project-1', {
				billingAccessVerifiedProjectId: 'project-1',
				period: { start, end },
			});
			expect(mocks.execute).toHaveBeenCalledOnce();
		} else {
			expect(mocks.startContextRecommendations).not.toHaveBeenCalled();
		}
	});

	it('propagates analysis failures so the scheduler can retry', async () => {
		const failure = new Error('Model unavailable');
		mocks.getAnalysisPeriod.mockResolvedValue({ start: new Date(), end: new Date(), isFirstRun: false });
		mocks.hasNewUserTurn.mockResolvedValue(true);
		mocks.execute.mockRejectedValueOnce(failure);

		await expect(contextRecommendationsHandler({ projectId: 'project-1' }, {} as never)).rejects.toBe(failure);
	});

	it('scopes the scheduled run to the admin it runs as, so it pauses while they have no seat', async () => {
		mocks.getFirstProjectAdminUserId.mockResolvedValue('admin-1');

		await expect(resolveContextRecommendationsScope({ projectId: 'project-1' })).resolves.toEqual({
			projectId: 'project-1',
			ownerId: 'admin-1',
		});
	});

	it('rejects legacy global jobs without a project payload', async () => {
		await expect(contextRecommendationsHandler({}, {} as never)).rejects.toThrow(
			'Context recommendations job is missing a projectId payload.',
		);
		expect(mocks.startContextRecommendations).not.toHaveBeenCalled();
	});

	it('skips the scheduled run when one is already in progress', async () => {
		mocks.getLatestRun.mockResolvedValue({ status: 'running' });

		await contextRecommendationsHandler({ projectId: 'project-1' }, {} as never);

		expect(mocks.startContextRecommendations).not.toHaveBeenCalled();
	});

	it('treats a run claimed by another caller before insertion as a normal skip', async () => {
		mocks.getAnalysisPeriod.mockResolvedValue({ start: new Date(), end: new Date(), isFirstRun: false });
		mocks.hasNewUserTurn.mockResolvedValue(true);
		mocks.startContextRecommendations.mockResolvedValue(null);

		await expect(contextRecommendationsHandler({ projectId: 'project-1' }, {} as never)).resolves.toBeUndefined();
		expect(mocks.startContextRecommendations).toHaveBeenCalledOnce();
	});
});
