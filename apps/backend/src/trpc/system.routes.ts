import { z } from 'zod/v4';

import { env, isCloudBillingEnabled } from '../env';
import * as userQueries from '../queries/user.queries';
import { createAppIssue, isAppIssueReporterEnabled } from '../services/app-issue.service';
import { emailService } from '../services/email';
import { isSelfHostedMultiProjectEnabled } from '../services/multi-project.service';
import { checkForUpdate } from '../services/version-check.service';
import { adminProtectedProcedure, protectedProcedure, publicProcedure } from './trpc';

export const systemRoutes = {
	getPublicConfig: publicProcedure.query(async () => ({
		naoMode: env.NAO_MODE,
		cloudBillingEnabled: isCloudBillingEnabled(),
		selfHostedMultiProjectEnabled: await isSelfHostedMultiProjectEnabled(),
		enableUserLogin: env.ENABLE_USER_LOGIN,
		enableUserSignup: await isUserSignupAvailable(),
		enableConversationFeedbackPrompt: env.ENABLE_CONVERSATION_FEEDBACK_PROMPT,
		emailVerificationEnabled: env.NAO_MODE === 'cloud' && emailService.isEnabled(),
		betaAutomationsEnabled: env.BETA_AUTOMATIONS_ENABLED,
		betaContextRecommendationsEnabled: env.BETA_CONTEXT_RECOMMENDATIONS_ENABLED,
		betaStoryFiltersEnabled: env.BETA_STORY_FILTERS_ENABLED,
		betaSubagentsEnabled: env.BETA_SUBAGENTS_ENABLED,
		betaCustomStoriesEnabled: env.BETA_CUSTOM_STORIES_ENABLED,
		betaContextGraphEnabled: env.BETA_CONTEXT_GRAPH_ENABLED,
		betaSqlEditorEnabled: env.BETA_SQL_EDITOR_ENABLED,
		appIssueReporterEnabled: isAppIssueReporterEnabled(),
	})),

	reportAppIssue: protectedProcedure
		.input(
			z.object({
				title: z.string().trim().min(1).max(200),
				description: z.string().max(10_000),
				fixAuto: z.boolean(),
				needsPreview: z.boolean().optional(),
				context: z.object({
					route: z
						.string()
						.min(1)
						.max(200)
						.regex(/^[\w$/.-]*$/),
					viewport: z.string().regex(/^\d{1,5}x\d{1,5}$/),
					theme: z.enum(['light', 'dark']),
				}),
				screenshot: z.base64().max(10_000_000).optional(),
			}),
		)
		.mutation(({ ctx, input }) => createAppIssue(ctx.user.id, input)),

	version: adminProtectedProcedure.query(() => ({
		version: env.APP_VERSION,
		commit: env.APP_COMMIT,
		buildDate: env.APP_BUILD_DATE,
	})),

	checkUpdate: adminProtectedProcedure.query(async () => {
		const result = await checkForUpdate();
		return {
			currentVersion: result.currentVersion,
			latestVersion: result.latestVersion,
			updateAvailable: result.updateAvailable,
		};
	}),
};

async function isUserSignupAvailable(): Promise<boolean> {
	if (env.ENABLE_USER_SIGNUP) {
		return true;
	}

	return (await userQueries.countUsers()) === 0;
}
