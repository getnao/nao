import { setBackgroundModelForCategory } from '@nao/shared';
import { MAX_TRIGGER_CHATS } from '@nao/shared/context-recommendation';
import { type LlmSelectedModel, REPO_PROVIDERS } from '@nao/shared/types';
import { TRPCError } from '@trpc/server';
import { Effect } from 'effect';
import { z } from 'zod';

import { env } from '../env';
import { ensureContextRecommendationsSchedule } from '../handlers/context-recommendations.handler';
import * as crQueries from '../queries/context-recommendation.queries';
import * as projectQueries from '../queries/project.queries';
import * as userQueries from '../queries/user.queries';
import { agentService } from '../services/agent';
import {
	ContextPullRequestInputError,
	createBatchRecommendationPullRequest,
	createRecommendationPullRequest,
	ProviderNotConnectedError,
	resolveRecommendationRepo,
} from '../services/context-pr.service';
import { applyRecommendationToChanges } from '../services/context-recommendation-apply.service';
import { buildAgentPrompt } from '../services/context-recommendation-prompt';
import {
	repairRecommendationTriggerRefs,
	startContextRecommendations,
} from '../services/context-recommendations.service';
import * as github from '../services/github';
import * as gitlabService from '../services/gitlab';
import { assertRepositoryEditable } from '../services/managed-github-repository';
import { resolveRepositoryToken } from '../services/shared-github-token.service';
import { getAvailableModelsForUser } from '../services/user-group-llm-access.service';
import {
	CONTEXT_RECOMMENDATION_FREQUENCIES,
	CONTEXT_RECOMMENDATION_STATUSES,
	MAX_AUTO_PRS_PER_RUN,
	MIN_AUTO_PRS_PER_RUN,
} from '../types/context-recommendation';
import { llmProviderSchema } from '../types/llm';
import { redactCredentialedUrls } from '../utils/credential-redaction';
import { fromPromise, runInBackground } from '../utils/effect-runtime';
import { logger } from '../utils/logger';
import { extractConfiguredRepos } from '../utils/nao-config';
import { cloudBillingContextAdminProcedure, contextAdminProtectedProcedure } from './trpc';

const MAX_CUSTOM_SYSTEM_PROMPT_INSTRUCTIONS_LENGTH = 4000;

const recommendationsProcedure = contextAdminProtectedProcedure.use(async ({ next }) => {
	assertContextRecommendationsEnabled();
	return next();
});

const recommendationMutationProcedure = cloudBillingContextAdminProcedure.use(async ({ next }) => {
	assertContextRecommendationsEnabled();
	return next();
});

function toPullRequestTrpcError(err: unknown): TRPCError {
	if (err instanceof ContextPullRequestInputError) {
		return new TRPCError({ code: 'BAD_REQUEST', message: err.message });
	}
	if (err instanceof ProviderNotConnectedError) {
		return new TRPCError({ code: 'UNAUTHORIZED', message: err.message });
	}
	return new TRPCError({
		code: 'INTERNAL_SERVER_ERROR',
		message: err instanceof Error ? redactCredentialedUrls(err.message) : 'Failed to create pull request',
	});
}

export const contextRecommendationRoutes = {
	list: recommendationsProcedure
		.input(z.object({ status: z.enum(CONTEXT_RECOMMENDATION_STATUSES).optional() }).optional())
		.query(async ({ ctx, input }) => {
			const recommendations = await crQueries.listRecommendations(ctx.project.id, input?.status);
			const repaired = await repairRecommendationTriggerRefs(ctx.project.id, recommendations);
			const feedbackLinks = await crQueries.listFeedbacksForRecommendations(
				ctx.project.id,
				repaired.map((r) => r.id),
			);
			const feedbacksByRecId = feedbackLinks.reduce<Record<string, typeof feedbackLinks>>((acc, link) => {
				(acc[link.recommendationId] ??= []).push(link);
				return acc;
			}, {});
			return repaired.map((rec) => ({ ...rec, feedbacks: feedbacksByRecId[rec.id] ?? [] }));
		}),

	latestRun: recommendationsProcedure.query(async ({ ctx }) => crQueries.getLatestRun(ctx.project.id)),

	latestSuccessfulRun: recommendationsProcedure.query(async ({ ctx }) =>
		crQueries.getLatestSuccessfulRun(ctx.project.id),
	),

	run: recommendationMutationProcedure.mutation(async ({ ctx }) => {
		const latestRun = await crQueries.getLatestRun(ctx.project.id);
		const execute =
			latestRun?.status === 'running'
				? null
				: await startContextRecommendations(ctx.project.id, {
						billingAccessVerifiedProjectId: ctx.project.id,
						trigger: 'manual',
						triggeredByUserId: ctx.user.id,
					});
		if (!execute) {
			throw new TRPCError({ code: 'CONFLICT', message: 'A recommendations run is already in progress.' });
		}
		runInBackground(
			fromPromise(execute).pipe(
				Effect.catch((err) =>
					Effect.sync(() => {
						logger.error(`Manual context recommendations run failed: ${String(err)}`, { source: 'agent' });
					}),
				),
			),
		);
		return { started: true };
	}),

	cancelRun: recommendationsProcedure.input(z.object({ runId: z.string() })).mutation(async ({ ctx, input }) => {
		const cancelled = await crQueries.cancelRun(ctx.project.id, input.runId);
		const run = cancelled ?? (await crQueries.getRunById(ctx.project.id, input.runId));
		if (!run) {
			throw new TRPCError({ code: 'NOT_FOUND', message: `Recommendations run not found: ${input.runId}` });
		}
		if (cancelled?.chatId) {
			agentService.get(cancelled.chatId)?.stop();
		}
		return { ...run, alreadyTerminal: !cancelled };
	}),

	listAvailableModels: recommendationsProcedure.query(async ({ ctx }) => {
		return getAvailableModelsForUser(ctx.project.id, ctx.user.id);
	}),

	getConfig: recommendationsProcedure.query(async ({ ctx }) => {
		const config = await crQueries.getConfig(ctx.project.id);
		if (!config) {
			return null;
		}
		const { encryptedGithubAccessToken: _encryptedGithubAccessToken, ...publicConfig } = config;
		return publicConfig;
	}),

	setConfig: recommendationMutationProcedure
		.input(
			z.object({
				modelProvider: llmProviderSchema.optional(),
				modelId: z.string().optional(),
				llmConfigId: z.string().min(1).optional(),
				frequency: z.enum(CONTEXT_RECOMMENDATION_FREQUENCIES).optional(),
				customSystemPromptInstructions: z.string().max(MAX_CUSTOM_SYSTEM_PROMPT_INSTRUCTIONS_LENGTH).optional(),
				autoCreatePrs: z.boolean().optional(),
				maxAutoPrsPerRun: z.number().int().min(MIN_AUTO_PRS_PER_RUN).max(MAX_AUTO_PRS_PER_RUN).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const customSystemPromptInstructions =
				'customSystemPromptInstructions' in input
					? input.customSystemPromptInstructions?.trim() || null
					: undefined;
			await crQueries.updateConfig(ctx.project.id, {
				frequency: input.frequency,
				customSystemPromptInstructions,
				autoCreatePrs: input.autoCreatePrs,
				maxAutoPrsPerRun: input.maxAutoPrsPerRun,
			});
			if (input.modelProvider && input.modelId) {
				await setContextRecommendationModel(ctx.project.id, {
					provider: input.modelProvider,
					modelId: input.modelId,
					...(input.llmConfigId && { llmConfigId: input.llmConfigId }),
				});
			}
			if (input.frequency) {
				await ensureContextRecommendationsSchedule(ctx.project.id, input.frequency, { reset: true });
			}
		}),

	getRepo: recommendationsProcedure.query(async ({ ctx }) => resolveRecommendationRepo(ctx.project.id)),

	listLinkedRepos: recommendationsProcedure.query(async ({ ctx }) => {
		if (!ctx.project.path) {
			return [];
		}
		return extractConfiguredRepos(ctx.project.path);
	}),

	setRepo: recommendationMutationProcedure
		.input(
			z.object({
				repoFullName: z
					.string()
					.regex(/^[\w./-]+\/[\w.-]+$/, 'Expected a repository in "owner/name" format')
					.nullable(),
				provider: z.enum(REPO_PROVIDERS).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await assertRepositoryEditable(ctx.project.path);
			await crQueries.updateConfig(ctx.project.id, {
				repoFullName: input.repoFullName,
				repoProvider: input.repoFullName ? (input.provider ?? 'github') : null,
			});
		}),

	setStatus: recommendationMutationProcedure
		.input(
			z.object({
				id: z.string(),
				status: z.enum(CONTEXT_RECOMMENDATION_STATUSES),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await crQueries.setRecommendationStatus({
				id: input.id,
				projectId: ctx.project.id,
				status: input.status,
				userId: ctx.user.id,
			});
		}),

	applyToChanges: recommendationMutationProcedure
		.input(z.object({ id: z.string() }))
		.mutation(async ({ ctx, input }) =>
			applyRecommendationToChanges({
				projectId: ctx.project.id,
				projectFolder: ctx.project.path,
				editor: ctx.user,
				recommendationId: input.id,
			}),
		),

	getPrStatus: recommendationsProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
		const rec = await crQueries.getRecommendationById(ctx.project.id, input.id);
		if (!rec?.prUrl) {
			return null;
		}

		const githubParsed = github.parsePullRequestUrl(rec.prUrl);
		if (githubParsed) {
			const token = await resolveRepositoryToken(ctx.project.id, 'github', ctx.user.id);
			if (!token) {
				return null;
			}
			try {
				const pr = await github.getPullRequest(token, githubParsed.repo, githubParsed.number);
				return { state: pr.state, mergedAt: pr.merged_at, htmlUrl: pr.html_url };
			} catch (err) {
				logger.warn(`Failed to fetch PR status for recommendation ${input.id}: ${String(err)}`, {
					source: 'agent',
				});
				return null;
			}
		}

		const gitlabParsed = gitlabService.parseMergeRequestUrl(rec.prUrl);
		if (gitlabParsed) {
			const token = await userQueries.getGitlabToken(ctx.user.id);
			if (!token) {
				return null;
			}
			try {
				const mr = await gitlabService.getMergeRequest(token, gitlabParsed.repo, gitlabParsed.iid);
				const state =
					mr.state === 'merged'
						? ('closed' as const)
						: mr.state === 'opened'
							? ('open' as const)
							: ('closed' as const);
				return { state, mergedAt: mr.merged_at, htmlUrl: mr.web_url };
			} catch (err) {
				logger.warn(`Failed to fetch MR status for recommendation ${input.id}: ${String(err)}`, {
					source: 'agent',
				});
				return null;
			}
		}

		return null;
	}),

	createPullRequest: recommendationMutationProcedure
		.input(z.object({ id: z.string() }))
		.mutation(async ({ ctx, input }) => {
			try {
				return await createRecommendationPullRequest(ctx.project.id, input.id, ctx.user.id);
			} catch (err) {
				throw toPullRequestTrpcError(err);
			}
		}),

	createBatchPullRequest: recommendationMutationProcedure
		.input(z.object({ ids: z.array(z.string()).min(1).max(20) }))
		.mutation(async ({ ctx, input }) => {
			try {
				return await createBatchRecommendationPullRequest(ctx.project.id, input.ids, ctx.user.id);
			} catch (err) {
				throw toPullRequestTrpcError(err);
			}
		}),

	getAgentPrompt: recommendationsProcedure
		.input(z.object({ ids: z.array(z.string()).min(1).max(20) }))
		.query(async ({ ctx, input }) => {
			const results = await Promise.all(
				input.ids.map((id) => crQueries.getRecommendationById(ctx.project.id, id)),
			);
			const recs = results.filter((r): r is NonNullable<typeof r> => r !== null);
			if (recs.length < input.ids.length) {
				throw new TRPCError({
					code: 'NOT_FOUND',
					message: `Only ${recs.length} of ${input.ids.length} selected recommendations could be found. Some may have been deleted or changed since you selected them; refresh and try again.`,
				});
			}
			const repo = await resolveRecommendationRepo(ctx.project.id, ctx.user.id);
			return buildAgentPrompt(recs, repo?.subPath ?? '');
		}),

	listRecoTriggerChatMetadata: recommendationsProcedure
		.input(z.object({ chatIds: z.array(z.string()).max(MAX_TRIGGER_CHATS) }))
		.query(async ({ ctx, input }) => crQueries.getRecommendationChatMetadata(ctx.project.id, input.chatIds)),
};

function assertContextRecommendationsEnabled(): void {
	if (!env.CONTEXT_RECOMMENDATIONS_ENABLED) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Context recommendations are disabled on this instance.' });
	}
}

async function setContextRecommendationModel(projectId: string, selection: LlmSelectedModel): Promise<void> {
	const settings = await projectQueries.getDefaultModelSettings(projectId);
	await projectQueries.updateDefaultModelSettings(
		projectId,
		setBackgroundModelForCategory(settings, 'context_recommendation', selection),
	);
}
