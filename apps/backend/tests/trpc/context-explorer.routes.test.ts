import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestCaller } from '../helpers/trpc-caller';

const mocks = vi.hoisted(() => ({
	ContextProjectResolutionError: class ContextProjectResolutionError extends Error {},
	tryApplyProjectGroupsFile: vi.fn(),
	assertRepositoryEditable: vi.fn(),
	completeActivity: vi.fn(),
	connectContextRepository: vi.fn(),
	disconnectContextRepository: vi.fn(),
	createDraftFile: vi.fn(),
	failActivity: vi.fn(),
	getContextFileDiff: vi.fn(),
	getContextRecommendationConfig: vi.fn(),
	getFileTree: vi.fn(),
	getGithubToken: vi.fn(),
	getGitlabToken: vi.fn(),
	hasContextRepository: vi.fn(),
	listUserGroups: vi.fn(),
	getHistoricalContextDiffActions: vi.fn(),
	getContextRepositoryStatus: vi.fn(),
	getUserRoleInProject: vi.fn(),
	listContextPullActivities: vi.fn(),
	loggerWarn: vi.fn(),
	moveNaoDraftToWorktree: vi.fn(),
	pullLiveContext: vi.fn(),
	readFileContent: vi.fn(),
	readManagedGithubRepositoryFullName: vi.fn(),
	resolveContextExplorerGit: vi.fn(),
	resolveContextExplorerGitSafely: vi.fn(),
	resolveContextRepository: vi.fn(),
	sanitizeLiveContextError: vi.fn((error: unknown) =>
		error instanceof Error ? error : new Error('Context pull failed.'),
	),
	startContextPullActivity: vi.fn(),
	updateContextWorktree: vi.fn(),
	writeFileContent: vi.fn(),
}));

vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/utils/logger', () => ({
	logger: { warn: mocks.loggerWarn },
	serializeError: (error: unknown) => ({ message: error instanceof Error ? error.message : String(error) }),
}));
vi.mock('../../src/queries/activity.queries', () => ({
	completeActivity: mocks.completeActivity,
	failActivity: mocks.failActivity,
	listContextPullActivities: mocks.listContextPullActivities,
	startContextPullActivity: mocks.startContextPullActivity,
	failInterruptedProjectSyncActivities: vi.fn(),
	getLatestUserProjectSync: vi.fn(async () => null),
	getRunningProjectSync: vi.fn(async () => null),
}));

vi.mock('../../src/queries/project.queries', () => ({
	getProjectByUserId: vi.fn(async () => ({
		id: 'project-id',
		name: 'Test project',
		path: '/tmp/nao-project',
		envVars: {},
		orgId: 'org-id',
	})),
	getUserRoleInProject: mocks.getUserRoleInProject,
}));

vi.mock('../../src/queries/context-recommendation.queries', () => ({
	getConfig: mocks.getContextRecommendationConfig,
}));
vi.mock('../../src/queries/user.queries', () => ({
	getGithubToken: mocks.getGithubToken,
	getGitlabToken: mocks.getGitlabToken,
}));

vi.mock('../../src/services/user-group-availability.service', () => ({
	listActiveUserGroups: mocks.listUserGroups,
}));

vi.mock('../../src/services/cloud-billing-access.service', () => ({
	resolveSeatedProjectRole: async (_project: unknown, _userId: string, role: unknown) => role,
	assertOrganizationCloudBillingAccess: vi.fn(),
	assertProjectCloudBillingAccess: vi.fn(),
}));

vi.mock('../../src/services/groups-config-apply.service', () => ({
	tryApplyProjectGroupsFile: mocks.tryApplyProjectGroupsFile,
}));

vi.mock('../../src/services/sso-group-mapping.service', () => ({
	isOrganizationRoleMappingActive: vi.fn(async () => false),
}));

vi.mock('../../src/services/context-explorer.service', () => ({
	createDraftFile: mocks.createDraftFile,
	getFileTree: mocks.getFileTree,
	MAX_CONTEXT_FILE_SIZE: 1024 * 1024,
	readFileContent: mocks.readFileContent,
	searchFileContents: vi.fn(),
	writeFileContent: mocks.writeFileContent,
}));

vi.mock('../../src/services/context-explorer-git.service', () => ({
	commitContextChanges: vi.fn(),
	connectContextRepository: mocks.connectContextRepository,
	createContextBranch: vi.fn(),
	createContextBranchAndCommit: vi.fn(),
	discardAllContextChanges: vi.fn(),
	discardContextFileChange: vi.fn(),
	disconnectContextRepository: mocks.disconnectContextRepository,
	getChangedContextFiles: vi.fn(),
	getContextFileDiff: mocks.getContextFileDiff,
	getContextRepositoryStatus: mocks.getContextRepositoryStatus,
	getHistoricalContextDiffActions: mocks.getHistoricalContextDiffActions,
	pullLiveContext: mocks.pullLiveContext,
	resolveContextExplorerGit: mocks.resolveContextExplorerGit,
	resolveContextExplorerGitSafely: mocks.resolveContextExplorerGitSafely,
	sanitizeLiveContextError: mocks.sanitizeLiveContextError,
	suggestContextBranchName: vi.fn(),
	switchContextBranch: vi.fn(),
	updateContextWorktree: mocks.updateContextWorktree,
}));

vi.mock('../../src/services/context-explorer-pr.service', () => ({
	pushContextExplorerBranch: vi.fn(),
}));

vi.mock('../../src/services/managed-github-repository', () => ({
	assertRepositoryEditable: mocks.assertRepositoryEditable,
	readManagedGithubRepositoryFullName: mocks.readManagedGithubRepositoryFullName,
}));

vi.mock('../../src/services/nao-draft.service', () => ({
	discardAllNaoDraftFiles: vi.fn(),
	discardNaoDraftFile: vi.fn(),
	getNaoDraftFileDiff: vi.fn(),
	getNaoDraftFileTree: vi.fn(),
	hasContextRepository: mocks.hasContextRepository,
	listNaoDraftChanges: vi.fn(),
	moveNaoDraftToWorktree: mocks.moveNaoDraftToWorktree,
	searchNaoDraftContents: vi.fn(),
}));

vi.mock('../../src/utils/context-repo', () => ({
	ContextProjectResolutionError: mocks.ContextProjectResolutionError,
	resolveContextRepository: mocks.resolveContextRepository,
	resolveContextSourceGitToken: vi.fn(() => null),
	sanitizeContextSourceRepositoryUrl: vi.fn((url: string) => url),
}));

import { contextExplorerRoutes } from '../../src/trpc/context-explorer.routes';
import { router } from '../../src/trpc/trpc';
import { encryptSecret } from '../../src/utils/encryption';

const testRouter = router(contextExplorerRoutes);
const caller = createTestCaller(testRouter);
const OLD_COMMIT = 'a'.repeat(40);
const NEW_COMMIT = 'b'.repeat(40);
const CONTEXT_FILE_CHANGE = { path: '/context.md', additions: 1, deletions: 0 };

beforeEach(() => {
	vi.resetAllMocks();
	mocks.getUserRoleInProject.mockResolvedValue('admin');
	mocks.getGithubToken.mockResolvedValue('github-token');
	mocks.getContextRecommendationConfig.mockResolvedValue(null);
	mocks.hasContextRepository.mockResolvedValue(true);
	mocks.readManagedGithubRepositoryFullName.mockResolvedValue(null);
	mocks.resolveContextRepository.mockResolvedValue({ provider: 'github' });
});

describe('context explorer repository connection', () => {
	beforeEach(() => {
		mocks.getGitlabToken.mockResolvedValue('gitlab-token');
		mocks.connectContextRepository.mockResolvedValue({
			provider: 'gitlab',
			repoFullName: 'nao/context',
			defaultBranch: 'main',
			branch: 'main',
			connectionType: 'linked-existing-commit',
		});
		mocks.resolveContextExplorerGitSafely.mockResolvedValue({
			status: 'available',
			repo: { worktreeRoot: '/worktrees/user-id' },
		});
	});

	it('carries the edits the user saved in nao into their worktree of the connected repository', async () => {
		await caller.connectRepository({ provider: 'github', repoFullName: 'nao/context' });

		expect(mocks.moveNaoDraftToWorktree).toHaveBeenCalledWith(
			{ projectId: 'project-id', userId: 'user-id' },
			{ worktreeRoot: '/worktrees/user-id' },
		);
	});

	it('connects a GitHub repository with the GitHub token', async () => {
		await caller.connectRepository({ provider: 'github', repoFullName: 'nao/context' });

		expect(mocks.getGithubToken).toHaveBeenCalledWith('user-id');
		expect(mocks.getGitlabToken).not.toHaveBeenCalled();
		expect(mocks.connectContextRepository).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: 'github',
				repoFullName: 'nao/context',
				token: 'github-token',
			}),
		);
	});

	it("connects a GitHub repository with the project's shared token instead of the user's", async () => {
		mocks.getContextRecommendationConfig.mockResolvedValue({
			encryptedGithubAccessToken: encryptSecret('shared-token'),
		});

		await caller.connectRepository({ provider: 'github', repoFullName: 'nao/context' });

		expect(mocks.getGithubToken).not.toHaveBeenCalled();
		expect(mocks.connectContextRepository).toHaveBeenCalledWith(
			expect.objectContaining({ provider: 'github', token: 'shared-token' }),
		);
	});

	it('connects a GitLab repository with the GitLab token', async () => {
		await expect(
			caller.connectRepository({ provider: 'gitlab', repoFullName: 'nao/context' }),
		).resolves.toMatchObject({
			provider: 'gitlab',
			repoFullName: 'nao/context',
		});

		expect(mocks.getGitlabToken).toHaveBeenCalledWith('user-id');
		expect(mocks.getGithubToken).not.toHaveBeenCalled();
		expect(mocks.connectContextRepository).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: 'gitlab',
				repoFullName: 'nao/context',
				token: 'gitlab-token',
			}),
		);
	});

	it('names GitLab when its token is missing', async () => {
		mocks.getGitlabToken.mockResolvedValue(null);

		await expect(
			caller.connectRepository({ provider: 'gitlab', repoFullName: 'nao/context' }),
		).rejects.toMatchObject({
			code: 'FORBIDDEN',
			message: 'Connect your GitLab account first.',
		});
		expect(mocks.connectContextRepository).not.toHaveBeenCalled();
	});

	it('refuses to change the repository of a nao-managed project', async () => {
		mocks.assertRepositoryEditable.mockRejectedValue(new TRPCError({ code: 'FORBIDDEN', message: 'Managed' }));

		await expect(
			caller.connectRepository({ provider: 'github', repoFullName: 'someone/repo' }),
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(caller.disconnectRepository()).rejects.toMatchObject({ code: 'FORBIDDEN' });

		expect(mocks.assertRepositoryEditable).toHaveBeenCalledWith('/tmp/nao-project');
		expect(mocks.connectContextRepository).not.toHaveBeenCalled();
		expect(mocks.disconnectContextRepository).not.toHaveBeenCalled();
	});

	it('reports nao-managed projects only when no repository is connected', async () => {
		mocks.readManagedGithubRepositoryFullName.mockResolvedValue('nao-org/nao-project');
		mocks.getContextRepositoryStatus.mockResolvedValueOnce({ gitUnavailableReason: 'no-repo' });
		mocks.getContextRepositoryStatus.mockResolvedValueOnce({ gitUnavailableReason: null });

		await expect(caller.getRepositoryStatus()).resolves.toMatchObject({ isManagedRepository: true });
		await expect(caller.getRepositoryStatus()).resolves.toMatchObject({ isManagedRepository: false });
	});
});

describe('context explorer file access', () => {
	it("builds the file tree from the user's context access", async () => {
		const entries = [
			{ name: 'folder', path: '/folder', type: 'directory', children: [] },
			{ name: 'nao_config.yaml', path: '/nao_config.yaml', type: 'file' },
		];
		const git = { status: 'unavailable', reason: 'git-unavailable', message: 'Unavailable', repo: null };
		mocks.getFileTree.mockResolvedValue(entries);
		mocks.resolveContextExplorerGitSafely.mockResolvedValue(git);

		await expect(caller.getFileTree()).resolves.toEqual({ entries, isManagedRepository: false });

		expect(mocks.getFileTree).toHaveBeenCalledWith(
			expect.objectContaining({
				projectFolder: '/tmp/nao-project',
				git,
				managedRepository: null,
			}),
		);
		expect(mocks.resolveContextExplorerGit).not.toHaveBeenCalled();
	});

	it('uses safe Git resolution for reads and strict resolution for writes', async () => {
		const unavailableGit = {
			status: 'unavailable',
			reason: 'git-unavailable',
			message: 'Repository status is temporarily unavailable.',
			repo: null,
		};
		const availableGit = {
			status: 'available',
			repo: {},
			context: {},
		};
		mocks.resolveContextExplorerGitSafely.mockResolvedValue(unavailableGit);
		mocks.resolveContextExplorerGit.mockResolvedValue(availableGit);
		mocks.readFileContent.mockResolvedValue({
			content: 'source\n',
			hash: 'hash',
			isEditable: false,
			reason: 'git-unavailable',
		});
		mocks.writeFileContent.mockResolvedValue({ hash: 'updated-hash' });

		await caller.readFile({ path: '/context.md' });
		expect(mocks.resolveContextExplorerGitSafely).toHaveBeenCalledOnce();
		expect(mocks.readFileContent).toHaveBeenCalledWith(
			'/context.md',
			expect.objectContaining({ git: unavailableGit }),
		);

		await caller.writeFile({
			path: '/context.md',
			content: 'updated\n',
			expectedHash: '0'.repeat(64),
		});
		expect(mocks.resolveContextExplorerGit).toHaveBeenCalledOnce();
		expect(mocks.writeFileContent).toHaveBeenCalledWith(
			'/context.md',
			'updated\n',
			'0'.repeat(64),
			expect.objectContaining({ git: availableGit }),
		);
	});

	it('creates a skill owned by its author in the user changes', async () => {
		const availableGit = { status: 'available', repo: {}, context: {} };
		mocks.resolveContextExplorerGit.mockResolvedValue(availableGit);
		mocks.createDraftFile.mockResolvedValue({ hash: 'hash' });

		await expect(caller.createSkill({ name: 'weekly-sales', description: 'Weekly: sales' })).resolves.toEqual({
			path: '/agent/skills/weekly-sales.md',
		});

		expect(mocks.createDraftFile).toHaveBeenCalledWith(
			'/agent/skills/weekly-sales.md',
			expect.stringMatching(
				/^---\nname: weekly-sales\ndescription: "Weekly: sales"\nowner: user-id@example\.com\n---\n/,
			),
			expect.objectContaining({ git: availableGit }),
		);
	});

	it('writes the instructions given in the dialog as the body of the skill', async () => {
		mocks.resolveContextExplorerGit.mockResolvedValue({ status: 'available', repo: {}, context: {} });
		mocks.createDraftFile.mockResolvedValue({ hash: 'hash' });

		await caller.createSkill({
			name: 'weekly-sales',
			description: 'Weekly sales.',
			body: 'Sum net sales by week.',
		});

		expect(mocks.createDraftFile).toHaveBeenCalledWith(
			'/agent/skills/weekly-sales.md',
			expect.stringMatching(/---\n\nSum net sales by week\.\n$/),
			expect.anything(),
		);
	});

	it.each(['../RULES', 'Weekly Sales', 'skills/nested', '-leading'])('rejects the skill name %s', async (name) => {
		await expect(caller.createSkill({ name, description: '' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		expect(mocks.createDraftFile).not.toHaveBeenCalled();
	});

	it('passes validated historical commit ranges to the file diff service', async () => {
		const from = OLD_COMMIT;
		const to = 'B'.repeat(64);
		mocks.resolveContextExplorerGit.mockResolvedValue({ status: 'available', repo: {}, context: {} });
		mocks.getContextFileDiff.mockResolvedValue({
			path: '/context.md',
			kind: 'modified',
			additions: 1,
			deletions: 1,
			oldContent: 'old\n',
			newContent: 'new\n',
		});

		await caller.getFileDiff({ path: '/context.md', from, to });

		expect(mocks.getContextFileDiff).toHaveBeenCalledWith(
			expect.objectContaining({ projectId: 'project-id', projectFolder: '/tmp/nao-project' }),
			'/context.md',
			{ fromCommit: from, toCommit: to },
		);
	});

	it('checks only the selected historical range action', async () => {
		const from = OLD_COMMIT;
		const to = NEW_COMMIT;
		mocks.getHistoricalContextDiffActions.mockResolvedValue(['switch']);

		await expect(caller.getHistoricalDiffAction({ from, to })).resolves.toBe('switch');

		expect(mocks.getHistoricalContextDiffActions).toHaveBeenCalledWith(
			expect.objectContaining({ projectId: 'project-id', projectFolder: '/tmp/nao-project' }),
			[{ fromCommit: from, toCommit: to }],
		);
		expect(mocks.listContextPullActivities).not.toHaveBeenCalled();
	});

	it('updates the current user worktree with required historical commits', async () => {
		const from = OLD_COMMIT;
		const to = NEW_COMMIT;
		mocks.updateContextWorktree.mockResolvedValue({ branch: 'main', commit: to });

		await caller.updateWorktree({ requiredCommits: [from, to] });

		expect(mocks.updateContextWorktree).toHaveBeenCalledWith(
			expect.objectContaining({ projectId: 'project-id', projectFolder: '/tmp/nao-project' }),
			[from, to],
		);
	});

	it.each([
		{ path: '/context.md', from: 'abc1234', to: NEW_COMMIT },
		{ path: '/context.md', from: OLD_COMMIT },
		{ path: '/context.md', to: NEW_COMMIT },
	])('rejects invalid or partial historical commit ranges', async (input) => {
		await expect(caller.getFileDiff(input)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		expect(mocks.getContextFileDiff).not.toHaveBeenCalled();
	});

	it.each(['', '   ', `${'a'.repeat(310)}@example.com`])('rejects %j as the owner of a table', async (owner) => {
		await expect(
			caller.applyOwnerToTableFiles({ path: '/databases/table=orders/columns.md', owner }),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		expect(mocks.resolveContextExplorerGit).not.toHaveBeenCalled();
	});
});

describe('live context update access', () => {
	beforeEach(() => {
		mocks.getHistoricalContextDiffActions.mockImplementation(async (_context, ranges: unknown[]) =>
			ranges.map(() => 'update'),
		);
		mocks.getContextRepositoryStatus.mockResolvedValue({
			liveContextUpdate: { enabled: true, available: true, configuredBranch: 'main' },
		});
		mocks.startContextPullActivity.mockResolvedValue({ id: 'activity-id' });
		mocks.pullLiveContext.mockReturnValue(pullResult({ changed: false, newCommit: OLD_COMMIT, files: [] }));
	});

	it('records a successful no-change pull for project admins', async () => {
		await expect(caller.pullLiveContext()).resolves.toMatchObject({ changed: false, files: [] });

		expect(mocks.startContextPullActivity).toHaveBeenCalledWith('project-id', 'user-id');
		expect(mocks.pullLiveContext).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId: 'project-id',
				projectFolder: '/tmp/nao-project',
				userId: 'user-id',
				token: 'github-token',
			}),
			expect.any(Function),
		);
		expect(mocks.tryApplyProjectGroupsFile).not.toHaveBeenCalled();
		await mocks.pullLiveContext.mock.calls[0][1]();
		expect(mocks.tryApplyProjectGroupsFile).toHaveBeenCalledWith('project-id', '/tmp/nao-project', 'user-id');
		expect(mocks.completeActivity).toHaveBeenCalledWith('activity-id', {
			configuredBranch: 'main',
			changed: false,
			oldCommit: OLD_COMMIT,
			newCommit: OLD_COMMIT,
			fileCount: 0,
			files: [],
		});
	});

	it('records changed file details for a successful pull', async () => {
		const files = [{ path: '/context.md', additions: 2, deletions: 1 }];
		mocks.pullLiveContext.mockReturnValue(pullResult({ files }));

		await caller.pullLiveContext();

		expect(mocks.completeActivity).toHaveBeenCalledWith(
			'activity-id',
			expect.objectContaining({ configuredBranch: 'main', changed: true, files }),
		);
	});

	it('limits persisted file details without truncating the pull result', async () => {
		const files = Array.from({ length: 1_001 }, (_, index) => ({
			path: `/context-${index}.md`,
			additions: 1,
			deletions: 0,
		}));
		mocks.pullLiveContext.mockReturnValue(pullResult({ files }));

		const result = await caller.pullLiveContext();

		expect(result.files).toEqual(files);
		expect(result.files).toHaveLength(1_001);
		expect(mocks.completeActivity).toHaveBeenCalledWith(
			'activity-id',
			expect.objectContaining({
				newCommit: NEW_COMMIT,
				fileCount: 1_001,
				files: files.slice(0, 1_000),
			}),
		);
		mocks.listContextPullActivities.mockResolvedValue([
			{
				id: 'large-pull',
				status: 'completed',
				payload: mocks.completeActivity.mock.calls[0][1],
				errorMessage: null,
				startedAt: new Date('2026-08-27T10:00:00.000Z'),
				completedAt: new Date('2026-08-27T10:00:01.000Z'),
				actorName: 'Admin User',
			},
		]);

		await expect(caller.getLiveContextPullHistory()).resolves.toEqual([
			expect.objectContaining({
				newCommit: NEW_COMMIT,
				fileCount: 1_001,
				files: files.slice(0, 1_000),
			}),
		]);
		mocks.listContextPullActivities.mockResolvedValue([
			{
				id: 'legacy-large-pull',
				status: 'completed',
				payload: {
					configuredBranch: 'main',
					changed: true,
					oldCommit: OLD_COMMIT,
					newCommit: NEW_COMMIT,
					files,
				},
				errorMessage: null,
				startedAt: new Date('2026-08-26T10:00:00.000Z'),
				completedAt: new Date('2026-08-26T10:00:01.000Z'),
				actorName: 'Admin User',
			},
		]);

		await expect(caller.getLiveContextPullHistory()).resolves.toEqual([
			expect.objectContaining({
				newCommit: NEW_COMMIT,
				fileCount: 1_001,
				files: files.slice(0, 1_000),
			}),
		]);
	});

	it('records and parses a first repository clone without an old commit', async () => {
		mocks.pullLiveContext.mockReturnValue(pullResult({ oldCommit: null, files: [CONTEXT_FILE_CHANGE] }));

		await caller.pullLiveContext();

		expect(mocks.completeActivity).toHaveBeenCalledWith(
			'activity-id',
			expect.objectContaining({ oldCommit: null, newCommit: NEW_COMMIT }),
		);
		mocks.listContextPullActivities.mockResolvedValue([
			{
				id: 'initial-clone',
				status: 'completed',
				payload: {
					configuredBranch: 'main',
					changed: true,
					oldCommit: null,
					newCommit: NEW_COMMIT,
					files: [CONTEXT_FILE_CHANGE],
				},
				errorMessage: null,
				startedAt: new Date('2026-08-27T10:00:00.000Z'),
				completedAt: new Date('2026-08-27T10:00:01.000Z'),
				actorName: 'Admin User',
			},
		]);

		await expect(caller.getLiveContextPullHistory()).resolves.toEqual([
			expect.objectContaining({ oldCommit: null, newCommit: NEW_COMMIT }),
		]);
	});

	it('returns a successful pull when completing its history fails', async () => {
		mocks.completeActivity.mockRejectedValue(new Error('database unavailable'));

		await expect(caller.pullLiveContext()).resolves.toMatchObject({ changed: false });

		expect(mocks.failActivity).not.toHaveBeenCalled();
		expect(mocks.loggerWarn).toHaveBeenCalledWith('Context pull completed, but its history could not be saved.', {
			source: 'system',
			context: {
				projectId: 'project-id',
				activityId: 'activity-id',
				error: { message: 'database unavailable' },
			},
		});
	});

	it('records sanitized pull failures', async () => {
		mocks.pullLiveContext.mockImplementation(() => {
			throw new Error('safe pull failure');
		});

		await expect(caller.pullLiveContext()).rejects.toThrow('safe pull failure');

		expect(mocks.failActivity).toHaveBeenCalledWith('activity-id', 'safe pull failure');
	});

	it('maps context project resolution failures to bad requests', async () => {
		mocks.pullLiveContext.mockImplementation(() => {
			throw new mocks.ContextProjectResolutionError('Configured context subfolder was not found.');
		});

		await expect(caller.pullLiveContext()).rejects.toMatchObject({
			code: 'BAD_REQUEST',
			message: 'Configured context subfolder was not found.',
		});
		expect(mocks.failActivity).toHaveBeenCalledWith('activity-id', 'Configured context subfolder was not found.');
	});

	it('records failures while creating the Git context', async () => {
		const setupError = new Error('repository setup failed');
		mocks.resolveContextRepository.mockRejectedValue(setupError);

		await expect(caller.pullLiveContext()).rejects.toMatchObject({
			code: 'INTERNAL_SERVER_ERROR',
			message: 'repository setup failed',
		});
		expect(mocks.sanitizeLiveContextError).toHaveBeenCalledWith(setupError, undefined);
		expect(mocks.failActivity).toHaveBeenCalledWith('activity-id', 'repository setup failed');
		expect(mocks.pullLiveContext).not.toHaveBeenCalled();
	});

	it('lets context admins read status but not pull the live context', async () => {
		mocks.getUserRoleInProject.mockResolvedValue('context_admin');

		await expect(caller.getRepositoryStatus()).resolves.toMatchObject({
			liveContextUpdate: { enabled: true, available: true },
		});
		await expect(caller.pullLiveContext()).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.pullLiveContext).not.toHaveBeenCalled();
	});

	it('returns safely parsed history newest first to context admins', async () => {
		mocks.getUserRoleInProject.mockResolvedValue('context_admin');
		mocks.getHistoricalContextDiffActions.mockResolvedValue(['open', 'switch', 'blocked']);
		mocks.listContextPullActivities.mockResolvedValue([
			{
				id: 'newest',
				status: 'completed',
				payload: {
					configuredBranch: 'main',
					changed: true,
					oldCommit: OLD_COMMIT,
					newCommit: NEW_COMMIT,
					files: [CONTEXT_FILE_CHANGE],
				},
				errorMessage: null,
				startedAt: new Date('2026-08-27T11:00:00.000Z'),
				completedAt: new Date('2026-08-27T11:00:01.000Z'),
				actorName: 'Admin User',
			},
			{
				id: 'legacy',
				status: 'completed',
				payload: {
					configuredBranch: 'main',
					changed: false,
					oldCommit: OLD_COMMIT,
					newCommit: OLD_COMMIT,
					files: [],
				},
				errorMessage: null,
				startedAt: new Date('2026-08-27T10:30:00.000Z'),
				completedAt: new Date('2026-08-27T10:30:01.000Z'),
				actorName: 'Legacy Admin',
			},
			{
				id: 'older',
				status: 'failed',
				payload: { untrusted: true },
				errorMessage: 'Safe failure',
				startedAt: new Date('2026-08-27T10:00:00.000Z'),
				completedAt: new Date('2026-08-27T10:00:01.000Z'),
				actorName: null,
			},
		]);

		const history = await caller.getLiveContextPullHistory();

		expect(history).toEqual([
			expect.objectContaining({
				id: 'newest',
				changed: true,
				fileCount: 1,
				fileExplorerAction: 'open',
				files: [CONTEXT_FILE_CHANGE],
			}),
			expect.objectContaining({
				id: 'legacy',
				changed: false,
				newCommit: OLD_COMMIT,
				fileCount: 0,
			}),
			expect.objectContaining({
				id: 'older',
				changed: null,
				fileCount: 0,
				files: [],
				errorMessage: 'Safe failure',
			}),
		]);
		expect(history[0]).not.toHaveProperty('actorName');
	});
});

describe('context explorer RULES preview groups', () => {
	it('returns only minimal groups from the selected project to a context admin', async () => {
		mocks.getUserRoleInProject.mockResolvedValue('context_admin');
		mocks.listUserGroups.mockResolvedValue([
			{
				id: 'default-id',
				name: 'All Users',
				isDefault: true,
				featureGrants: ['storyCreation'],
				contextGrants: { mode: 'all' },
			},
			{
				id: 'finance-id',
				name: 'Finance',
				isDefault: false,
				featureGrants: [],
				contextGrants: { mode: 'restricted' },
			},
		]);

		await expect(caller.getRulesPreviewGroups()).resolves.toEqual({
			enforced: true,
			groups: [
				{ id: 'default-id', name: 'All Users', isDefault: true },
				{ id: 'finance-id', name: 'Finance', isDefault: false },
			],
		});
		expect(mocks.listUserGroups).toHaveBeenCalledWith('project-id');
	});

	it('rejects users without context administration access', async () => {
		mocks.getUserRoleInProject.mockResolvedValue('user');

		await expect(caller.getRulesPreviewGroups()).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.listUserGroups).not.toHaveBeenCalled();
	});
});

function pullResult(overrides: Record<string, unknown>) {
	return {
		changed: true,
		checkedAt: '2026-08-27T10:00:00.000Z',
		configuredBranch: 'main',
		oldCommit: OLD_COMMIT,
		newCommit: NEW_COMMIT,
		...overrides,
	};
}
