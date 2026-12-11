import { REPO_PROVIDERS } from '@nao/shared/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { env } from '../env';
import * as activityQueries from '../queries/activity.queries';
import * as chatQueries from '../queries/chat.queries';
import { generateContextCommitMessage } from '../services/context-commit-message.service';
import { startContextEditChat } from '../services/context-editor.service';
import {
	createDraftFile,
	getFileTree,
	MAX_CONTEXT_FILE_SIZE,
	readFileContent,
	searchFileContents,
	writeFileContent,
} from '../services/context-explorer.service';
import {
	createGitContext,
	createSafeFileAccess,
	createStrictFileAccess,
} from '../services/context-explorer-access.service';
import {
	commitContextChanges,
	connectContextRepository,
	type ContextExplorerGitContext,
	createContextBranch,
	createContextBranchAndCommit,
	discardAllContextChanges,
	discardContextFileChange,
	disconnectContextRepository,
	getChangedContextFiles,
	getContextFileDiff,
	getContextRepositoryStatus,
	getHistoricalContextDiffActions,
	listContextRepositoryBranches,
	pullContextBranch,
	pullLiveContext,
	resolveContextExplorerGitSafely,
	sanitizeLiveContextError,
	suggestContextBranchName,
	switchContextBranch,
	undoLastContextCommit,
	updateContextWorktree,
} from '../services/context-explorer-git.service';
import { pushContextExplorerBranch } from '../services/context-explorer-pr.service';
import {
	applyOwnerToTableFiles,
	listContextFileHeaderProblems,
	listContextFileOwners,
	listContextFileSummaries,
	listTableFileOwners,
} from '../services/context-file-header.service';
import { getMostReadContextFiles } from '../services/context-file-reads.service';
import { getContextGraph } from '../services/context-graph.service';
import { listRecentContextChanges } from '../services/context-recent-changes.service';
import { tryApplyProjectGroupsFile } from '../services/groups-config-apply.service';
import { assertRepositoryEditable, readManagedGithubRepositoryFullName } from '../services/managed-github-repository';
import {
	discardAllNaoDraftFiles,
	discardNaoDraftFile,
	getNaoDraftFileDiff,
	getNaoDraftFileTree,
	hasContextRepository,
	listNaoDraftChanges,
	moveNaoDraftToWorktree,
	searchNaoDraftContents,
} from '../services/nao-draft.service';
import { assertNoProjectSyncWritingFiles, withProjectSyncIdleWorktree } from '../services/project-sync.service';
import { getRepoProviderDisplayName } from '../services/review-request-provider';
import { resolveRepositoryProvider } from '../services/shared-github-token.service';
import { listActiveUserGroups } from '../services/user-group-availability.service';
import { skillNameSchema } from '../types/user-skill';
import { ContextProjectResolutionError } from '../utils/context-repo';
import { logger, serializeError } from '../utils/logger';
import { draftOwnerOf, requireProjectPath } from './route-context';
import { cloudBillingAdminProcedure, cloudBillingContextAdminProcedure, contextAdminProtectedProcedure } from './trpc';

const branchSchema = z.string().trim().min(1).max(200);
const pathsSchema = z.array(z.string()).min(1).max(100);
const commitPathsSchema = z.union([pathsSchema, z.literal('all')]);
const commitSchema = z.string().regex(/^[a-f0-9]{40,64}$/i);
const fileOwnerSchema = z.string().trim().min(1).max(320).nullable();
const MAX_PULL_HISTORY_FILES = 1_000;
const fileDiffInputSchema = z
	.object({
		path: z.string(),
		from: commitSchema.optional(),
		to: commitSchema.optional(),
	})
	.refine((input) => Boolean(input.from) === Boolean(input.to), {
		message: 'Both historical commits are required.',
	});
const pullFileSchema = z.object({
	path: z.string().max(2_000),
	additions: z.number().int().nonnegative().nullable(),
	deletions: z.number().int().nonnegative().nullable(),
});
const pullPayloadSchema = z.object({
	configuredBranch: z.string().max(200),
	changed: z.boolean(),
	oldCommit: z
		.string()
		.regex(/^[a-f0-9]{40,64}$/)
		.nullable(),
	newCommit: z.string().regex(/^[a-f0-9]{40,64}$/),
	fileCount: z.number().int().nonnegative().optional(),
	files: z.array(pullFileSchema).max(MAX_PULL_HISTORY_FILES),
});

export const contextExplorerRoutes = {
	getRepositoryStatus: contextAdminProtectedProcedure.query(async ({ ctx }) => {
		const context = await createGitContext(ctx.project.id, ctx.project.path, ctx.user);
		const status = await getContextRepositoryStatus(context);
		const isManagedRepository =
			status.gitUnavailableReason === 'no-repo' &&
			(await readManagedGithubRepositoryFullName(context.projectFolder)) !== null;
		return { ...status, isManagedRepository };
	}),

	getLiveContextPullHistory: contextAdminProtectedProcedure.query(async ({ ctx }) => {
		const activities = await activityQueries.listContextPullActivities(ctx.project.id);
		const entries = activities.map(toContextPullHistoryEntry);
		const actions = await getHistoricalContextDiffActions(
			await createGitContext(ctx.project.id, ctx.project.path, ctx.user),
			entries.map((entry) => ({ fromCommit: entry.oldCommit, toCommit: entry.newCommit })),
		);
		return entries.map((entry, index) => ({ ...entry, fileExplorerAction: actions[index] ?? 'update' }));
	}),

	pullLiveContext: cloudBillingAdminProcedure.mutation(async ({ ctx }) => {
		const activity = await activityQueries.startContextPullActivity(ctx.project.id, ctx.user.id);
		let token: string | null | undefined;
		try {
			const gitContext = await createGitContext(ctx.project.id, ctx.project.path, ctx.user);
			token = gitContext.token;
			const result = await pullLiveContext(gitContext, () =>
				tryApplyProjectGroupsFile(ctx.project.id, requireProjectPath(ctx.project.path), ctx.user.id),
			);
			try {
				await activityQueries.completeActivity(activity.id, {
					configuredBranch: result.configuredBranch,
					changed: result.changed,
					oldCommit: result.oldCommit,
					newCommit: result.newCommit,
					fileCount: result.files.length,
					files: result.files.slice(0, MAX_PULL_HISTORY_FILES),
				});
			} catch (persistenceError) {
				logPullHistoryFailure(
					'Context pull completed, but its history could not be saved.',
					ctx.project.id,
					activity.id,
					persistenceError,
				);
			}
			return result;
		} catch (error) {
			const sanitizedError = sanitizeLiveContextError(error, token);
			try {
				await activityQueries.failActivity(activity.id, sanitizedError.message);
			} catch (persistenceError) {
				logPullHistoryFailure(
					'Context pull failed, but its history could not be updated.',
					ctx.project.id,
					activity.id,
					persistenceError,
				);
			}
			throw new TRPCError({
				code:
					error instanceof TRPCError
						? error.code
						: error instanceof ContextProjectResolutionError
							? 'BAD_REQUEST'
							: 'INTERNAL_SERVER_ERROR',
				message: sanitizedError.message,
			});
		}
	}),

	connectRepository: cloudBillingContextAdminProcedure
		.input(
			z.object({
				provider: z.enum(REPO_PROVIDERS),
				repoFullName: z
					.string()
					.trim()
					.regex(/^[\w./-]+\/[\w.-]+$/, 'Expected a repository in "owner/name" format'),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await assertRepositoryEditable(ctx.project.path);
			const projectFolder = requireProjectPath(ctx.project.path);
			const provider = await resolveRepositoryProvider(ctx.project.id, input.provider);
			const context: ContextExplorerGitContext = {
				projectId: ctx.project.id,
				projectFolder,
				userId: ctx.user.id,
				user: { name: ctx.user.name, email: ctx.user.email },
				token: await provider.getToken(ctx.user.id),
				providerOverride: provider,
			};
			if (!context.token) {
				throw new TRPCError({
					code: 'FORBIDDEN',
					message: `Connect your ${getRepoProviderDisplayName(input.provider)} account first.`,
				});
			}
			const connection = await connectContextRepository({ ...context, token: context.token, ...input });
			const git = await resolveContextExplorerGitSafely(context);
			if (git.status === 'available') {
				await moveNaoDraftToWorktree(draftOwnerOf(ctx), git.repo);
			}
			return connection;
		}),

	disconnectRepository: cloudBillingContextAdminProcedure.mutation(async ({ ctx }) => {
		await assertRepositoryEditable(ctx.project.path);
		return disconnectContextRepository({
			projectId: ctx.project.id,
			projectFolder: requireProjectPath(ctx.project.path),
			userId: ctx.user.id,
		});
	}),

	getFileTree: contextAdminProtectedProcedure.query(async ({ ctx }) => {
		const projectFolder = requireProjectPath(ctx.project.path);
		const hasRepository = await hasContextRepository(ctx.project.id);
		const managedRepository = hasRepository ? null : await readManagedGithubRepositoryFullName(projectFolder);
		const entries = hasRepository
			? await getFileTree(await createSafeFileAccess(ctx.project.id, ctx.project.path, ctx.user))
			: managedRepository
				? await getFileTree(projectFolder)
				: await getNaoDraftFileTree(draftOwnerOf(ctx), projectFolder);
		return { entries, isManagedRepository: managedRepository !== null };
	}),

	getRulesPreviewGroups: contextAdminProtectedProcedure.query(async ({ ctx }) => {
		const groups = await listActiveUserGroups(ctx.project.id);
		return {
			enforced: true as const,
			groups: groups.map(({ id, name, isDefault }) => ({ id, name, isDefault })),
		};
	}),

	listFileOwners: contextAdminProtectedProcedure.query(async ({ ctx }) => listContextFileOwners(ctx.project.id)),

	getFileHeaderProblems: contextAdminProtectedProcedure.query(async ({ ctx }) => {
		const access = await createSafeFileAccess(ctx.project.id, ctx.project.path, ctx.user);
		return listContextFileHeaderProblems(ctx.project.id, access);
	}),

	listTableFileOwners: contextAdminProtectedProcedure
		.input(z.object({ path: z.string() }))
		.query(async ({ ctx, input }) => {
			const access = await createSafeFileAccess(ctx.project.id, ctx.project.path, ctx.user);
			return listTableFileOwners(ctx.project.id, input.path, access);
		}),

	applyOwnerToTableFiles: cloudBillingContextAdminProcedure
		.input(z.object({ path: z.string(), owner: fileOwnerSchema, onlyPaths: pathsSchema.optional() }))
		.mutation(async ({ ctx, input }) => {
			const access = await createStrictFileAccess(ctx.project.id, ctx.project.path, ctx.user);
			await assertNoProjectSyncWritingFiles(ctx.project.id, ctx.user.id, Boolean(access.managedRepository));
			return applyOwnerToTableFiles(ctx.project.id, input.path, input.owner, access, input.onlyPaths);
		}),

	readFile: contextAdminProtectedProcedure.input(z.object({ path: z.string() })).query(async ({ ctx, input }) => {
		const access = await createSafeFileAccess(ctx.project.id, ctx.project.path, ctx.user);
		return readFileContent(input.path, access);
	}),

	writeFile: cloudBillingContextAdminProcedure
		.input(
			z.object({
				path: z.string(),
				content: z.string().max(MAX_CONTEXT_FILE_SIZE),
				expectedHash: z.string().regex(/^[a-f0-9]{64}$/),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const access = await createStrictFileAccess(ctx.project.id, ctx.project.path, ctx.user);
			await assertNoProjectSyncWritingFiles(ctx.project.id, ctx.user.id, Boolean(access.managedRepository));
			return writeFileContent(input.path, input.content, input.expectedHash, access);
		}),

	createSkill: cloudBillingContextAdminProcedure
		.input(
			z.object({
				name: skillNameSchema,
				description: z.string().trim().max(1_000),
				body: z.string().trim().max(50_000).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const access = await createStrictFileAccess(ctx.project.id, ctx.project.path, ctx.user);
			await assertNoProjectSyncWritingFiles(ctx.project.id, ctx.user.id, Boolean(access.managedRepository));
			const path = `/agent/skills/${input.name}.md`;
			const content = buildSkillTemplate(input.name, input.description, ctx.user.email, input.body);
			await createDraftFile(path, content, access);
			return { path };
		}),

	startEditChat: cloudBillingContextAdminProcedure.mutation(async ({ ctx }) =>
		startContextEditChat({ userId: ctx.user.id, projectId: ctx.project.id }),
	),

	getMostReadFiles: contextAdminProtectedProcedure.query(async ({ ctx }) => getMostReadContextFiles(ctx.project.id)),

	getGraph: contextAdminProtectedProcedure.query(({ ctx }) => {
		if (!env.BETA_CONTEXT_GRAPH_ENABLED) {
			throw new TRPCError({ code: 'NOT_FOUND', message: 'The context graph is not enabled.' });
		}
		return getContextGraph(ctx.project.id, requireProjectPath(ctx.project.path));
	}),

	getFileSummaries: contextAdminProtectedProcedure.query(async ({ ctx }) => {
		const access = await createSafeFileAccess(ctx.project.id, ctx.project.path, ctx.user);
		return listContextFileSummaries(ctx.project.id, access);
	}),

	getRecentChanges: contextAdminProtectedProcedure.query(async ({ ctx }) => {
		const access = await createSafeFileAccess(ctx.project.id, ctx.project.path, ctx.user);
		return { changes: listRecentContextChanges(access) };
	}),

	latestEditChat: contextAdminProtectedProcedure.query(async ({ ctx }): Promise<{ chatId: string | null }> => {
		return { chatId: await chatQueries.getLatestContextEditChatId(ctx.user.id, ctx.project.id) };
	}),

	searchContent: contextAdminProtectedProcedure
		.input(z.object({ query: z.string().min(2).max(200) }))
		.query(async ({ ctx, input }) => {
			const projectFolder = requireProjectPath(ctx.project.path);
			if (await hasContextRepository(ctx.project.id)) {
				return searchFileContents(
					input.query,
					await createSafeFileAccess(ctx.project.id, ctx.project.path, ctx.user),
				);
			}
			return (await readManagedGithubRepositoryFullName(projectFolder))
				? searchFileContents(input.query, projectFolder)
				: searchNaoDraftContents(draftOwnerOf(ctx), projectFolder, input.query);
		}),

	getChangedFiles: contextAdminProtectedProcedure.query(async ({ ctx }) => {
		if (!(await hasContextRepository(ctx.project.id))) {
			return listNaoDraftChanges(draftOwnerOf(ctx));
		}
		return getChangedContextFiles(await createGitContext(ctx.project.id, ctx.project.path, ctx.user));
	}),

	getFileDiff: contextAdminProtectedProcedure.input(fileDiffInputSchema).query(async ({ ctx, input }) => {
		if (!input.from && !(await hasContextRepository(ctx.project.id))) {
			return getNaoDraftFileDiff(draftOwnerOf(ctx), requireProjectPath(ctx.project.path), input.path);
		}
		return getContextFileDiff(
			await createGitContext(ctx.project.id, ctx.project.path, ctx.user),
			input.path,
			input.from && input.to ? { fromCommit: input.from, toCommit: input.to } : undefined,
		);
	}),

	getHistoricalDiffAction: contextAdminProtectedProcedure
		.input(z.object({ from: commitSchema, to: commitSchema }))
		.query(async ({ ctx, input }) => {
			const actions = await getHistoricalContextDiffActions(
				await createGitContext(ctx.project.id, ctx.project.path, ctx.user),
				[{ fromCommit: input.from, toCommit: input.to }],
			);
			return actions[0] ?? 'update';
		}),

	updateWorktree: cloudBillingContextAdminProcedure
		.input(z.object({ requiredCommits: z.array(commitSchema).max(2).default([]) }))
		.mutation(async ({ ctx, input }) => {
			return runIdleGitAction(ctx.project.id, ctx.project.path, ctx.user, (gitContext) =>
				updateContextWorktree(gitContext, input.requiredCommits),
			);
		}),

	listBranches: contextAdminProtectedProcedure.query(async ({ ctx }) => {
		return listContextRepositoryBranches(await createGitContext(ctx.project.id, ctx.project.path, ctx.user));
	}),

	switchBranch: cloudBillingContextAdminProcedure
		.input(z.object({ branch: branchSchema }))
		.mutation(async ({ ctx, input }) => {
			return runIdleGitAction(ctx.project.id, ctx.project.path, ctx.user, (gitContext) =>
				switchContextBranch(gitContext, input.branch),
			);
		}),

	pullBranch: cloudBillingContextAdminProcedure.mutation(async ({ ctx }) => {
		await pullContextBranch(await createGitContext(ctx.project.id, ctx.project.path, ctx.user));
	}),

	createBranch: cloudBillingContextAdminProcedure
		.input(z.object({ branch: branchSchema }))
		.mutation(async ({ ctx, input }) => {
			return runIdleGitAction(ctx.project.id, ctx.project.path, ctx.user, (gitContext) =>
				createContextBranch(gitContext, input.branch),
			);
		}),

	suggestBranchName: contextAdminProtectedProcedure.query(async ({ ctx }) => {
		return suggestContextBranchName(await createGitContext(ctx.project.id, ctx.project.path, ctx.user));
	}),

	createBranchAndCommit: cloudBillingContextAdminProcedure
		.input(
			z.object({
				branch: branchSchema.optional(),
				paths: commitPathsSchema,
				message: z.string().trim().min(1).max(500),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			return runIdleGitAction(ctx.project.id, ctx.project.path, ctx.user, (gitContext) =>
				createContextBranchAndCommit(gitContext, input),
			);
		}),

	commitChanges: cloudBillingContextAdminProcedure
		.input(z.object({ paths: commitPathsSchema, message: z.string().trim().min(1).max(500) }))
		.mutation(async ({ ctx, input }) => {
			return runIdleGitAction(ctx.project.id, ctx.project.path, ctx.user, (gitContext) =>
				commitContextChanges(gitContext, input),
			);
		}),

	discardLocalChange: cloudBillingContextAdminProcedure
		.input(z.object({ path: z.string() }))
		.mutation(async ({ ctx, input }) => {
			if (!(await hasContextRepository(ctx.project.id))) {
				return discardNaoDraftFile(draftOwnerOf(ctx), requireProjectPath(ctx.project.path), input.path);
			}
			return runIdleGitAction(ctx.project.id, ctx.project.path, ctx.user, (gitContext) =>
				discardContextFileChange(gitContext, input.path),
			);
		}),

	discardAllChanges: cloudBillingContextAdminProcedure.mutation(async ({ ctx }) => {
		if (!(await hasContextRepository(ctx.project.id))) {
			return discardAllNaoDraftFiles(draftOwnerOf(ctx));
		}
		return runIdleGitAction(ctx.project.id, ctx.project.path, ctx.user, discardAllContextChanges);
	}),

	undoLastCommit: cloudBillingContextAdminProcedure.mutation(async ({ ctx }) => {
		await runIdleGitAction(ctx.project.id, ctx.project.path, ctx.user, undoLastContextCommit);
	}),

	generateCommitMessage: cloudBillingContextAdminProcedure
		.input(z.object({ paths: pathsSchema }))
		.mutation(async ({ ctx, input }) => {
			return generateContextCommitMessage(
				await createGitContext(ctx.project.id, ctx.project.path, ctx.user),
				input.paths,
			);
		}),

	pushBranch: cloudBillingContextAdminProcedure.mutation(async ({ ctx }) => {
		return runIdleGitAction(ctx.project.id, ctx.project.path, ctx.user, pushContextExplorerBranch);
	}),
};

function runIdleGitAction<T>(
	projectId: string,
	projectPath: string | null,
	user: { id: string; name: string; email: string },
	action: (context: ContextExplorerGitContext) => Promise<T>,
): Promise<T> {
	return withProjectSyncIdleWorktree(projectId, user.id, async () => {
		const context = await createGitContext(projectId, projectPath, user);
		return action(context);
	});
}

function toContextPullHistoryEntry(activity: activityQueries.ContextPullActivityRow) {
	const payload = parsePullPayload(activity.payload);
	return {
		id: activity.id,
		status: activity.status,
		startedAt: activity.startedAt,
		completedAt: activity.completedAt,
		configuredBranch: payload.success ? payload.data.configuredBranch : null,
		changed: payload.success ? payload.data.changed : null,
		oldCommit: payload.success ? payload.data.oldCommit : null,
		newCommit: payload.success ? payload.data.newCommit : null,
		fileCount: payload.success ? (payload.data.fileCount ?? payload.data.files.length) : 0,
		files: payload.success ? payload.data.files : [],
		errorMessage: activity.status === 'failed' ? (activity.errorMessage ?? 'Context pull failed.') : null,
	};
}

function parsePullPayload(payload: Record<string, unknown> | null) {
	if (!payload || !Array.isArray(payload.files)) {
		return pullPayloadSchema.safeParse(payload);
	}
	return pullPayloadSchema.safeParse({
		...payload,
		fileCount: payload.fileCount ?? payload.files.length,
		files: payload.files.slice(0, MAX_PULL_HISTORY_FILES),
	});
}

function logPullHistoryFailure(message: string, projectId: string, activityId: string, error: unknown): void {
	logger.warn(message, {
		source: 'system',
		context: { projectId, activityId, error: serializeError(error) },
	});
}

function buildSkillTemplate(name: string, description: string, ownerEmail: string, body?: string): string {
	return [
		'---',
		`name: ${name}`,
		`description: ${JSON.stringify(description || `When to use the ${name} skill.`)}`,
		`owner: ${ownerEmail}`,
		'---',
		'',
		body || `# ${name}\n\nDescribe the steps the agent should follow.`,
		'',
	].join('\n');
}
