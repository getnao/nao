import { BULK_ITEMS_LIMIT } from '@nao/shared';
import type { UserRole } from '@nao/shared/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import * as projectQueries from '../queries/project.queries';
import * as sharedStoryQueries from '../queries/shared-story.queries';
import * as storyQueries from '../queries/story.queries';
import { getAssetAudience } from '../services/asset-audience.service';
import { getAutomationsMonitoring } from '../services/monitoring-automations.service';
import {
	applyStoryAdminAction,
	getStoriesMonitoring,
	getStoryMonitoring,
	getUnseenTabs,
	markStoryMonitoringSeen,
	setStoryDailyCostLimit,
} from '../services/story-monitoring.service';
import { updateStoryLiveSettings } from '../services/story-refresh.service';
import { MONITORING_RANGES } from '../types/monitoring';
import { STORY_MONITORING_TABS, storyAdminActionSchema, storyLiveSettingsSchema } from '../types/story-monitoring';
import { automationAdminProcedure } from './automation.routes';
import { adminProtectedProcedure, assertInMcpAppProject, storyViewMemberProcedure } from './trpc';

const rangeInputSchema = z.object({ range: z.enum(MONITORING_RANGES) });
const storyInputSchema = z.object({ storyId: z.string() });

/** The story's owner, its editors and the project's admins. */
const storyMonitorProcedure = storyProcedureFor(['admin']);

/** Audience was open to context admins before it joined the story's Monitoring, so they keep it. */
const storyAudienceProcedure = storyProcedureFor(['admin', 'context_admin']);

/** A project admin acting on any story of the project, private ones included. */
const storyAdminProcedure = adminProtectedProcedure.input(storyInputSchema).use(async ({ ctx, input, next }) => {
	if ((await storyQueries.getStoryProjectId(input.storyId)) !== ctx.project.id) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Story not found.' });
	}
	return next();
});

export const monitoringRoutes = {
	getAutomations: automationAdminProcedure.input(rangeInputSchema).query(async ({ ctx, input }) => {
		return getAutomationsMonitoring(ctx.project.id, ctx.user.id, input.range);
	}),

	getStories: adminProtectedProcedure.query(async ({ ctx }) => getStoriesMonitoring(ctx.project.id)),

	getStory: storyMonitorProcedure.query(async ({ ctx, input }) => getStoryMonitoring(input.storyId, ctx.user.id)),

	getStoryAudience: storyAudienceProcedure.query(async ({ input }) =>
		getAssetAudience({ assetType: 'story', storyId: input.storyId }),
	),

	getStoryUnseen: storyMonitorProcedure.query(async ({ ctx, input }) => getUnseenTabs(input.storyId, ctx.user.id)),

	markStorySeen: storyMonitorProcedure
		.meta({ viewsInMcpApp: true })
		.input(z.object({ tab: z.enum(STORY_MONITORING_TABS) }))
		.mutation(async ({ ctx, input }) => markStoryMonitoringSeen(input.storyId, ctx.user.id, input.tab)),

	setStoryCostLimit: storyMonitorProcedure
		.meta({ savesInMcpApp: true })
		.input(z.object({ limitUsd: z.number().positive().max(10_000).nullable() }))
		.mutation(async ({ input }) => setStoryDailyCostLimit(input.storyId, input.limitUsd)),

	getStoryLiveSettings: storyAdminProcedure.query(async ({ input }) => getStoryLiveSettings(input.storyId)),

	updateStoryLiveSettings: storyAdminProcedure
		.input(storyLiveSettingsSchema)
		.mutation(async ({ input: { storyId, ...settings } }) => updateStoryLiveSettings(storyId, settings)),

	updateStories: adminProtectedProcedure
		.input(
			z.object({
				storyIds: z.array(z.string()).min(1).max(BULK_ITEMS_LIMIT),
				action: storyAdminActionSchema,
			}),
		)
		.mutation(async ({ ctx, input }) =>
			applyStoryAdminAction(ctx.project.id, input.storyIds, input.action, {
				id: ctx.user.id,
				role: ctx.userRole,
				projectId: ctx.project.id,
				canEnablePublicLinks: true,
			}),
		),
};

function storyProcedureFor(projectRoles: UserRole[]) {
	return storyViewMemberProcedure.input(storyInputSchema).use(async ({ ctx, input, next }) => {
		const projectId = await storyQueries.getStoryProjectId(input.storyId);
		if (!projectId) {
			throw new TRPCError({ code: 'NOT_FOUND', message: 'Story not found.' });
		}
		assertInMcpAppProject(ctx, projectId, 'Story');
		if (!(await canMonitorStory(input.storyId, projectId, ctx.user.id, projectRoles))) {
			throw new TRPCError({ code: 'FORBIDDEN', message: 'Only the story editors can see its monitoring.' });
		}
		return next();
	});
}

async function canMonitorStory(
	storyId: string,
	projectId: string,
	userId: string,
	projectRoles: UserRole[],
): Promise<boolean> {
	const [ownerId, shareRole, projectRole] = await Promise.all([
		storyQueries.getStoryOwnerId(storyId),
		sharedStoryQueries.getStoryShareRole(storyId, userId),
		projectQueries.getUserRoleInProject(projectId, userId),
	]);
	return ownerId === userId || shareRole === 'editor' || (!!projectRole && projectRoles.includes(projectRole));
}

async function getStoryLiveSettings(storyId: string) {
	const story = await storyQueries.getStoryById(storyId);
	if (!story) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Story not found.' });
	}
	const { isLive, isLiveTextDynamic, cacheSchedule, cacheScheduleDescription } = story;
	return { isLive, isLiveTextDynamic, cacheSchedule, cacheScheduleDescription };
}
