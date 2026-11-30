import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import * as projectQueries from '../queries/project.queries';
import * as sharedStoryQueries from '../queries/shared-story.queries';
import * as storyQueries from '../queries/story.queries';
import { getAutomationsMonitoring } from '../services/monitoring-automations.service';
import {
	getStoriesMonitoring,
	getStoryMonitoring,
	getUnseenTabs,
	markStoryMonitoringSeen,
	setStoryDailyCostLimit,
} from '../services/story-monitoring.service';
import { MONITORING_RANGES } from '../types/monitoring';
import { STORY_MONITORING_TABS } from '../types/story-monitoring';
import { automationAdminProcedure } from './automation.routes';
import { adminProtectedProcedure, protectedProcedure } from './trpc';

const rangeInputSchema = z.object({ range: z.enum(MONITORING_RANGES) });
const storyInputSchema = z.object({ storyId: z.string() });

/** The story's owner, its editors and the project's admins. */
const storyMonitorProcedure = protectedProcedure.input(storyInputSchema).use(async ({ ctx, input, next }) => {
	const projectId = await storyQueries.getStoryProjectId(input.storyId);
	if (!projectId) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Story not found.' });
	}
	if (!(await canMonitorStory(input.storyId, projectId, ctx.user.id))) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Only the story editors can see its monitoring.' });
	}
	return next();
});

export const monitoringRoutes = {
	getAutomations: automationAdminProcedure.input(rangeInputSchema).query(async ({ ctx, input }) => {
		return getAutomationsMonitoring(ctx.project.id, input.range);
	}),

	getStories: adminProtectedProcedure.query(async ({ ctx }) => getStoriesMonitoring(ctx.project.id)),

	getStory: storyMonitorProcedure.query(async ({ ctx, input }) => getStoryMonitoring(input.storyId, ctx.user.id)),

	getStoryUnseen: storyMonitorProcedure.query(async ({ ctx, input }) => getUnseenTabs(input.storyId, ctx.user.id)),

	markStorySeen: storyMonitorProcedure
		.input(z.object({ tab: z.enum(STORY_MONITORING_TABS) }))
		.mutation(async ({ ctx, input }) => markStoryMonitoringSeen(input.storyId, ctx.user.id, input.tab)),

	setStoryCostLimit: storyMonitorProcedure
		.input(z.object({ limitUsd: z.number().positive().max(10_000).nullable() }))
		.mutation(async ({ input }) => setStoryDailyCostLimit(input.storyId, input.limitUsd)),
};

async function canMonitorStory(storyId: string, projectId: string, userId: string): Promise<boolean> {
	const [ownerId, shareRole, projectRole] = await Promise.all([
		storyQueries.getStoryOwnerId(storyId),
		sharedStoryQueries.getStoryShareRole(storyId, userId),
		projectQueries.getUserRoleInProject(projectId, userId),
	]);
	return ownerId === userId || shareRole === 'editor' || projectRole === 'admin';
}
