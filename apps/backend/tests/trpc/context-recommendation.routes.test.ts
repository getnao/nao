import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as EnvModule from '../../src/env';
import { createTestCaller } from '../helpers/trpc-caller';

const mocks = vi.hoisted(() => ({
	getAgent: vi.fn(),
	applyRecommendationToChanges: vi.fn(),
	assertOrganizationCloudBillingAccess: vi.fn(),
	assertProjectCloudBillingAccess: vi.fn(),
	assertRepositoryEditable: vi.fn(),
	cancelRun: vi.fn(),
	createRecommendationPullRequest: vi.fn(),
	getConfig: vi.fn(),
	getFirstProjectAdminUserId: vi.fn(),
	getLatestRun: vi.fn(),
	getProjectAvailableModels: vi.fn(),
	getProjectByUserId: vi.fn(),
	getUserRoleInProject: vi.fn(),
	logError: vi.fn(),
	startContextRecommendations: vi.fn(),
	updateConfig: vi.fn(),
}));

vi.mock('../../src/auth', () => ({ getSession: vi.fn() }));
vi.mock('../../src/env', async (importOriginal) => {
	const actual = await importOriginal<typeof EnvModule>();
	return { ...actual, env: { ...actual.env, CONTEXT_RECOMMENDATIONS_ENABLED: true } };
});
vi.mock('../../src/handlers/context-recommendations.handler', () => ({
	ensureContextRecommendationsSchedule: vi.fn(),
}));
vi.mock('../../src/queries/context-recommendation.queries', () => ({
	cancelRun: mocks.cancelRun,
	getConfig: mocks.getConfig,
	getFirstProjectAdminUserId: mocks.getFirstProjectAdminUserId,
	getLatestRun: mocks.getLatestRun,
	updateConfig: mocks.updateConfig,
}));
vi.mock('../../src/queries/organization.queries', () => ({}));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectByUserId: mocks.getProjectByUserId,
	getUserRoleInProject: mocks.getUserRoleInProject,
}));
vi.mock('../../src/queries/user.queries', () => ({}));
vi.mock('../../src/services/agent', () => ({ agentService: { get: mocks.getAgent } }));
vi.mock('../../src/services/cloud-billing-access.service', () => ({
	resolveSeatedProjectRole: async (_project: unknown, _userId: string, role: unknown) => role,
	assertOrganizationCloudBillingAccess: mocks.assertOrganizationCloudBillingAccess,
	assertProjectCloudBillingAccess: mocks.assertProjectCloudBillingAccess,
}));
vi.mock('../../src/services/context-pr.service', () => ({
	ContextPullRequestInputError: class extends Error {},
	ProviderNotConnectedError: class extends Error {},
	createBatchRecommendationPullRequest: vi.fn(),
	createRecommendationPullRequest: mocks.createRecommendationPullRequest,
	resolveRecommendationRepo: vi.fn(),
}));
vi.mock('../../src/services/context-recommendation-apply.service', () => ({
	applyRecommendationToChanges: mocks.applyRecommendationToChanges,
}));
vi.mock('../../src/services/context-recommendation-prompt', () => ({ buildAgentPrompt: vi.fn() }));
vi.mock('../../src/services/context-recommendations.service', () => ({
	repairRecommendationTriggerRefs: vi.fn(),
	startContextRecommendations: mocks.startContextRecommendations,
}));
vi.mock('../../src/services/github', () => ({}));
vi.mock('../../src/services/gitlab', () => ({}));
vi.mock('../../src/services/managed-github-repository', () => ({
	assertRepositoryEditable: mocks.assertRepositoryEditable,
}));
vi.mock('../../src/services/shared-github-token.service', () => ({ resolveRepositoryToken: vi.fn() }));
vi.mock('../../src/services/user-group-llm-access.service', () => ({
	getAvailableModelsForUser: mocks.getProjectAvailableModels,
}));
vi.mock('../../src/services/sso-group-mapping.service', () => ({
	isOrganizationRoleMappingActive: vi.fn(),
}));
vi.mock('../../src/utils/llm', () => ({ getProjectAvailableModels: mocks.getProjectAvailableModels }));
vi.mock('../../src/utils/logger', () => ({ logger: { error: mocks.logError, warn: vi.fn() } }));
vi.mock('../../src/utils/nao-config', () => ({ extractConfiguredRepos: vi.fn() }));

import { contextRecommendationRoutes } from '../../src/trpc/context-recommendation.routes';
import { router } from '../../src/trpc/trpc';

const testRouter = router({ contextRecommendation: contextRecommendationRoutes });
const caller = createTestCaller(testRouter);

describe('context recommendation routes', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.assertOrganizationCloudBillingAccess.mockResolvedValue(undefined);
		mocks.getFirstProjectAdminUserId.mockResolvedValue('execution-user-id');
		mocks.getLatestRun.mockResolvedValue(null);
		mocks.getProjectAvailableModels.mockResolvedValue([]);
		mocks.getProjectByUserId.mockResolvedValue({ id: 'project-id', orgId: 'org-id' });
		mocks.getUserRoleInProject.mockResolvedValue('admin');
	});

	it('blocks protected mutations through the shared cloud billing gate', async () => {
		const accessError = new TRPCError({ code: 'FORBIDDEN', message: 'Cloud billing access is restricted' });
		mocks.assertOrganizationCloudBillingAccess.mockRejectedValue(accessError);

		await expect(caller.contextRecommendation.run()).rejects.toMatchObject({
			code: 'FORBIDDEN',
			message: 'Cloud billing access is restricted',
		});

		expect(mocks.startContextRecommendations).not.toHaveBeenCalled();
	});

	it('never sends the saved GitHub access token to the browser', async () => {
		mocks.getConfig.mockResolvedValue({
			projectId: 'project-id',
			frequency: 'daily',
			encryptedGithubAccessToken: 'iv.tag.ct',
		});

		const config = await caller.contextRecommendation.getConfig();

		expect(config).toEqual({ projectId: 'project-id', frequency: 'daily' });
	});

	it('removes the access token from a failed git command before returning its error', async () => {
		mocks.createRecommendationPullRequest.mockRejectedValue(
			new Error('Command failed: git clone https://x-access-token:ghp_secret@github.com/acme/context.git'),
		);

		await expect(caller.contextRecommendation.createPullRequest({ id: 'recommendation-id' })).rejects.toMatchObject(
			{
				code: 'INTERNAL_SERVER_ERROR',
				message: 'Command failed: git clone https://***@github.com/acme/context.git',
			},
		);
	});

	it('lists models for the project', async () => {
		await caller.contextRecommendation.listAvailableModels();

		expect(mocks.getProjectAvailableModels).toHaveBeenCalledWith('project-id', 'user-id');
	});

	it('attributes manual runs to the caller, returns before completion, and logs background failures', async () => {
		mocks.assertOrganizationCloudBillingAccess.mockResolvedValue(undefined);
		const { promise, reject } = Promise.withResolvers<void>();
		const execute = vi.fn(() => promise);
		mocks.startContextRecommendations.mockResolvedValue(execute);

		await expect(caller.contextRecommendation.run()).resolves.toEqual({ started: true });
		expect(mocks.startContextRecommendations).toHaveBeenCalledWith('project-id', {
			billingAccessVerifiedProjectId: 'project-id',
			trigger: 'manual',
			triggeredByUserId: 'user-id',
		});
		await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
		reject(new Error('Model unavailable'));
		await vi.waitFor(() =>
			expect(mocks.logError).toHaveBeenCalledWith(
				'Manual context recommendations run failed: Error: Model unavailable',
				{
					source: 'agent',
				},
			),
		);
	});

	it('reports an active run without attempting startup', async () => {
		mocks.getLatestRun.mockResolvedValue({ status: 'running' });
		mocks.startContextRecommendations.mockResolvedValue(null);

		await expect(caller.contextRecommendation.run()).rejects.toMatchObject({ code: 'CONFLICT' });
		expect(mocks.startContextRecommendations).not.toHaveBeenCalled();
	});

	it('reports a conflict when the run claim is already taken', async () => {
		mocks.startContextRecommendations.mockResolvedValue(null);

		await expect(caller.contextRecommendation.run()).rejects.toMatchObject({ code: 'CONFLICT' });
		expect(mocks.startContextRecommendations).toHaveBeenCalledOnce();
	});

	it('stops the agent attached to the run when cancellation took effect', async () => {
		const stop = vi.fn();
		mocks.cancelRun.mockResolvedValue({ id: 'run-id', chatId: 'attached-chat', status: 'cancelled' });
		mocks.getAgent.mockReturnValue({ stop });

		await expect(caller.contextRecommendation.cancelRun({ runId: 'run-id' })).resolves.toMatchObject({
			status: 'cancelled',
			alreadyTerminal: false,
		});
		expect(mocks.cancelRun).toHaveBeenCalledWith('project-id', 'run-id');
		expect(mocks.getAgent).toHaveBeenCalledWith('attached-chat');
		expect(stop).toHaveBeenCalledOnce();
	});

	it('applies a recommendation in the changes of the user who asked', async () => {
		mocks.getProjectByUserId.mockResolvedValue({ id: 'project-id', orgId: 'org-id', path: '/projects/shop' });

		await caller.contextRecommendation.applyToChanges({ id: 'recommendation-id' });

		expect(mocks.applyRecommendationToChanges).toHaveBeenCalledWith({
			projectId: 'project-id',
			projectFolder: '/projects/shop',
			editor: expect.objectContaining({ id: 'user-id', name: 'Test User', email: 'user-id@example.com' }),
			recommendationId: 'recommendation-id',
		});
	});

	it('keeps reads available when billing access is restricted', async () => {
		const latestRun = { id: 'run-id', status: 'completed' };
		mocks.getLatestRun.mockResolvedValue(latestRun);
		mocks.assertOrganizationCloudBillingAccess.mockRejectedValue(
			new TRPCError({ code: 'FORBIDDEN', message: 'Cloud billing access is restricted' }),
		);

		await expect(caller.contextRecommendation.latestRun()).resolves.toEqual(latestRun);

		expect(mocks.assertOrganizationCloudBillingAccess).not.toHaveBeenCalled();
	});

	it('refuses to change the repository of a nao-managed project', async () => {
		mocks.getProjectByUserId.mockResolvedValue({ id: 'project-id', orgId: 'org-id', path: '/projects/managed' });
		mocks.assertRepositoryEditable.mockRejectedValue(new TRPCError({ code: 'FORBIDDEN', message: 'Managed' }));

		await expect(
			caller.contextRecommendation.setRepo({ repoFullName: 'someone/repo', provider: 'github' }),
		).rejects.toMatchObject({ code: 'FORBIDDEN' });

		expect(mocks.assertRepositoryEditable).toHaveBeenCalledWith('/projects/managed');
		expect(mocks.updateConfig).not.toHaveBeenCalled();
	});
});
