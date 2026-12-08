import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	deliver: vi.fn(),
	getUser: vi.fn(),
	getUserRoleInProject: vi.fn(),
	listUsersWithProjectAccess: vi.fn(),
	restoreApprovedRowSecurityBypass: vi.fn(),
}));

vi.mock('../../src/queries/user.queries', () => ({ getUser: mocks.getUser }));
vi.mock('../../src/queries/project.queries', () => ({
	getUserRoleInProject: mocks.getUserRoleInProject,
	listUsersWithProjectAccess: mocks.listUsersWithProjectAccess,
}));
vi.mock('../../src/queries/shared-chat.queries', () => ({}));
vi.mock('../../src/queries/shared-story.queries', () => ({
	restoreApprovedRowSecurityBypass: mocks.restoreApprovedRowSecurityBypass,
}));
vi.mock('../../src/services/story-recipients', () => ({}));
vi.mock('../../src/services/notification-channels', () => ({
	notificationChannels: [{ id: 'in_app', isEnabled: () => true, deliver: mocks.deliver }],
}));

import { notifyScheduledTestsFailed, settleRowSecurityResets } from '../../src/services/notification.service';

const RUN = {
	id: 'run-1',
	projectId: 'project-1',
	triggeredByUserId: 'user-1',
	status: 'completed' as const,
	errorMessage: null,
	passedAttempts: 2,
	totalAttempts: 4,
};

function result(
	testName: string,
	passed: boolean,
	details: { message?: string; errorMessage?: string; testPath?: string; reasoningEffort?: 'low' | 'high' } = {},
) {
	return {
		testPath: details.testPath ?? `${testName}.yml`,
		testName,
		llmProvider: 'openai',
		llmModelId: 'gpt-6-sol',
		reasoningEffort: details.reasoningEffort ?? null,
		passed,
		message: details.message ?? (passed ? 'match' : null),
		errorMessage: details.errorMessage ?? null,
	};
}

const PASSED_RESULTS = [result('revenue', true), result('stars', true)];

describe('notifyScheduledTestsFailed', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getUser.mockResolvedValue({ id: 'user-1', name: 'Ada', email: 'ada@example.com' });
		mocks.deliver.mockResolvedValue(undefined);
	});

	it.each([
		{
			case: 'failed tests first, with why, then the passed ones',
			results: [
				result('orders', true),
				result('revenue', false, { message: 'values differ' }),
				result('revenue', true),
				result('stars', false, { message: 'row count: 3 vs 4' }),
			],
			title: 'Scheduled tests: 2 of 3 failed',
			body: 'Failed: revenue, stars',
			table: {
				headers: ['Test', 'Model', 'Result', 'Why'],
				rows: [
					['revenue', 'gpt-6-sol', '❌ Failed (1/2)', 'Other values than the reference SQL'],
					['stars', 'gpt-6-sol', '❌ Failed', '3 rows instead of 4'],
					['orders', 'gpt-6-sol', '✅ Passed', ''],
				],
			},
		},
		{
			case: 'a test the agent could not answer, with its error on one line',
			results: [
				result('stars', false, {
					message: 'error: Warehouse SQL request denied',
					errorMessage: 'Warehouse SQL request denied:\n  • api_key is required',
				}),
			],
			title: 'Scheduled tests: 1 of 1 failed',
			body: 'Failed: stars',
			table: {
				headers: ['Test', 'Model', 'Result', 'Why'],
				rows: [
					['stars', 'gpt-6-sol', '❌ Failed', 'Error: Warehouse SQL request denied: • api_key is required'],
				],
			},
		},
		{
			case: 'tests of different folders that share a name, and a model run at two efforts',
			results: [
				result('orders', false, { testPath: 'sales/orders.yml', message: 'values differ' }),
				result('orders', true, { testPath: 'support/orders.yml' }),
				result('stars', false, { reasoningEffort: 'low', message: 'actual is empty' }),
				result('stars', true, { reasoningEffort: 'high' }),
			],
			title: 'Scheduled tests: 2 of 3 failed',
			body: 'Failed: sales/orders.yml, stars',
			table: {
				headers: ['Test', 'Model', 'Result', 'Why'],
				rows: [
					['sales/orders.yml', 'gpt-6-sol', '❌ Failed', 'Other values than the reference SQL'],
					['stars', 'gpt-6-sol (low)', '❌ Failed', 'No data returned'],
					['support/orders.yml', 'gpt-6-sol', '✅ Passed', ''],
					['stars', 'gpt-6-sol (high)', '✅ Passed', ''],
				],
			},
		},
		{
			case: 'more failed tests than the body lists',
			results: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) =>
				result(name, false, { message: 'actual is empty' }),
			),
			title: 'Scheduled tests: 7 of 7 failed',
			body: 'Failed: a, b, c, d, e and 2 more',
			table: expect.objectContaining({
				rows: expect.arrayContaining([['g', 'gpt-6-sol', '❌ Failed', 'No data returned']]),
			}),
		},
		{
			case: 'a run that broke, with its error',
			run: { ...RUN, status: 'failed' as const, errorMessage: 'The warehouse is unreachable' },
			results: [],
			title: 'Scheduled tests could not run',
			body: 'The warehouse is unreachable',
			table: undefined,
		},
	])(
		'tells who scheduled the tests about $case, with a link to the run',
		async ({ run, results, title, body, table }) => {
			await notifyScheduledTestsFailed(run ?? RUN, results);

			expect(mocks.getUser).toHaveBeenCalledWith({ id: 'user-1' });
			expect(mocks.deliver).toHaveBeenCalledTimes(1);
			expect(mocks.deliver.mock.calls[0][1]).toMatchObject({
				category: 'test_run',
				title,
				body,
				table,
				linkUrl: '/context-hub?testRun=run-1',
			});
		},
	);

	it.each([
		{ case: 'a run that passed', run: RUN },
		{ case: 'a cancelled run', run: { ...RUN, status: 'cancelled' as const } },
		{ case: 'a run whose owner was removed', run: { ...RUN, triggeredByUserId: null } },
	])('stays silent about $case', async ({ run }) => {
		const results = run === RUN ? PASSED_RESULTS : [result('revenue', false, { message: 'values differ' })];

		await notifyScheduledTestsFailed(run, results);

		expect(mocks.deliver).not.toHaveBeenCalled();
	});
});

describe('settleRowSecurityResets', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.listUsersWithProjectAccess.mockResolvedValue([]);
	});

	it.each([
		{ role: 'admin', restoresApproval: true, asksAdmins: false },
		{ role: 'user', restoresApproval: false, asksAdmins: true },
	])(
		'lets an $role keep or lose the approval their folder change reset',
		async ({ role, restoresApproval, asksAdmins }) => {
			mocks.getUserRoleInProject.mockResolvedValue(role);

			await settleRowSecurityResets({ projectId: 'project-1', actorId: 'actor-1', storyIds: ['story-1'] });

			expect(mocks.restoreApprovedRowSecurityBypass.mock.calls.length > 0).toBe(restoresApproval);
			await vi.waitFor(() => expect(mocks.listUsersWithProjectAccess.mock.calls.length > 0).toBe(asksAdmins));
		},
	);
});
