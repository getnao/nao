import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	listEventTriggeredAutomations: vi.fn(),
	startAutomationRun: vi.fn(),
	getRunById: vi.fn(),
	listRunRecommendations: vi.fn(),
	roles: {} as Record<string, 'admin' | 'context_admin' | 'user' | 'viewer' | null>,
}));

vi.mock('../../src/env', () => ({ env: { BETA_AUTOMATIONS_ENABLED: true, BETTER_AUTH_URL: 'https://nao.test/' } }));
vi.mock('../../src/handlers/automation.handler', () => ({ startAutomationRun: mocks.startAutomationRun }));
vi.mock('../../src/queries/automation.queries', () => ({
	listEventTriggeredAutomations: mocks.listEventTriggeredAutomations,
}));
vi.mock('../../src/queries/context-recommendation.queries', () => ({
	getRunById: mocks.getRunById,
	listRunRecommendations: mocks.listRunRecommendations,
}));
vi.mock('../../src/queries/project.queries', () => ({
	getUserRoleInProject: vi.fn(async (_projectId: string, userId: string) => mocks.roles[userId] ?? null),
}));
vi.mock('../../src/services/cloud-billing-access.service', () => ({
	assertProjectCloudBillingAccess: vi.fn(),
	isProjectUserReadOnly: vi.fn(async () => false),
}));

import {
	triggerRecommendationRunAutomations,
	triggerTestRunAutomations,
} from '../../src/services/automation-event-triggers.service';

function buildAutomation(id: string, eventType: string, outcomes: string[], userId = 'admin-id') {
	return {
		id,
		userId,
		scheduledJob: null,
		enabled: false,
		eventTriggers: { [eventType]: { enabled: true, outcomes } },
	};
}

function buildTestRun(overrides: Record<string, unknown>) {
	return {
		id: 'test-run-id',
		projectId: 'project-id',
		status: 'completed' as const,
		errorMessage: null,
		passedAttempts: 2,
		totalAttempts: 2,
		...overrides,
	};
}

function startedAutomationIds(): string[] {
	return mocks.startAutomationRun.mock.calls.map(([automationId]) => automationId);
}

describe('run outcome automation triggers', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.roles = { 'admin-id': 'admin', 'user-id': 'user' };
		mocks.startAutomationRun.mockResolvedValue({ id: 'automation-run-id' });
		mocks.listEventTriggeredAutomations.mockResolvedValue([
			buildAutomation('on-success', 'test_run', ['succeeded']),
			buildAutomation('on-failure', 'test_run', ['failed']),
			buildAutomation('on-any', 'test_run', ['succeeded', 'failed']),
		]);
	});

	it.each([
		{ name: 'every test passed', run: {}, started: ['on-success', 'on-any'] },
		{ name: 'a test failed', run: { passedAttempts: 1 }, started: ['on-failure', 'on-any'] },
		{ name: 'the run broke', run: { status: 'failed', passedAttempts: 0 }, started: ['on-failure', 'on-any'] },
		{ name: 'the run was cancelled', run: { status: 'cancelled' }, started: [] },
	])('starts the test run automations matching the outcome when $name', async ({ run, started }) => {
		await triggerTestRunAutomations(buildTestRun(run), []);

		expect(startedAutomationIds()).toEqual(started);
	});

	it('passes the failed tests and a link to the run', async () => {
		await triggerTestRunAutomations(buildTestRun({ passedAttempts: 1 }), [
			{ testPath: 'sales/revenue.yml', passed: false },
			{ testPath: 'sales/revenue.yml', passed: false },
			{ testPath: 'finance/revenue.yml', passed: false },
			{ testPath: 'sales/churn.yml', passed: true },
		]);

		expect(mocks.listEventTriggeredAutomations).toHaveBeenCalledWith('project-id', 'test_run');
		expect(mocks.startAutomationRun).toHaveBeenCalledWith('on-failure', {
			billingAccessVerifiedProjectId: 'project-id',
			requireEnabled: false,
			trigger: 'test_run',
			triggerEvent: {
				kind: 'test_run',
				outcome: 'failed',
				errorMessage: null,
				passedAttempts: 1,
				totalAttempts: 2,
				failedTests: ['sales/revenue.yml', 'finance/revenue.yml'],
				url: 'https://nao.test/context-hub?testRun=test-run-id',
			},
		});
	});

	it('only starts recommendation run automations owned by admins or context admins', async () => {
		const startedAt = new Date('2026-12-01T10:00:00Z');
		mocks.getRunById.mockResolvedValue({ status: 'completed', errorMessage: null, startedAt });
		mocks.listRunRecommendations.mockResolvedValue([
			{
				id: 'rec-1',
				status: 'open',
				title: 'Document churn',
				summary: 'Churn is unclear',
				impactScore: 40,
				firstSeenAt: startedAt,
			},
			{
				id: 'rec-2',
				status: 'applied',
				title: 'Define ARR',
				summary: 'ARR is missing',
				impactScore: 30,
				firstSeenAt: startedAt,
			},
			{
				id: 'rec-3',
				status: 'open',
				title: 'Older one',
				summary: 'Seen before',
				impactScore: 10,
				firstSeenAt: new Date('2026-11-01'),
			},
		]);
		mocks.listEventTriggeredAutomations.mockResolvedValue([
			buildAutomation('admin-owned', 'recommendation_run', ['succeeded']),
			buildAutomation('user-owned', 'recommendation_run', ['succeeded'], 'user-id'),
		]);

		await triggerRecommendationRunAutomations('project-id', 'recommendation-run-id', 1);

		expect(startedAutomationIds()).toEqual(['admin-owned']);
		expect(mocks.startAutomationRun).toHaveBeenCalledWith(
			'admin-owned',
			expect.objectContaining({
				trigger: 'recommendation_run',
				triggerEvent: {
					kind: 'recommendation_run',
					outcome: 'succeeded',
					errorMessage: null,
					newRecommendations: [
						{
							title: 'Document churn',
							summary: 'Churn is unclear',
							impactScore: 40,
							url: 'https://nao.test/settings/recommendations?tab=recommendations&openChats=rec-1',
						},
						{
							title: 'Define ARR',
							summary: 'ARR is missing',
							impactScore: 30,
							url: 'https://nao.test/settings/recommendations?tab=applied&openChats=rec-2',
						},
					],
					updatedCount: 1,
					resolvedCount: 1,
					url: 'https://nao.test/settings/recommendations',
				},
			}),
		);
	});

	it.each([
		{ status: 'failed', started: ['on-failure'] },
		{ status: 'cancelled', started: [] },
	])('reads the outcome of a $status recommendation run back', async ({ status, started }) => {
		mocks.getRunById.mockResolvedValue({ status, errorMessage: 'boom', startedAt: new Date() });
		mocks.listEventTriggeredAutomations.mockResolvedValue([
			buildAutomation('on-success', 'recommendation_run', ['succeeded']),
			buildAutomation('on-failure', 'recommendation_run', ['failed']),
		]);

		await triggerRecommendationRunAutomations('project-id', 'recommendation-run-id', 0);

		expect(startedAutomationIds()).toEqual(started);
	});
});
