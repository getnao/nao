import { TRPCError } from '@trpc/server';

import * as favoriteQueries from '../queries/favorite.queries';
import * as projectQueries from '../queries/project.queries';
import * as storyQueries from '../queries/story.queries';
import * as storyFolderQueries from '../queries/story-folder.queries';
import { logAnalyticsEvent } from '../utils/analytics-event';
import { assertInMcpAppProject, projectProtectedProcedure } from './trpc';

export const favoriteRoutes = {
	toggle: projectProtectedProcedure
		.meta({ savesInMcpApp: true })
		.input(favoriteQueries.favoriteTargetSchema)
		.mutation(async ({ input, ctx }) => {
			if (input.type === 'story') {
				assertInMcpAppProject(ctx, await storyQueries.getStoryProjectId(input.id), 'Story');
				const canAccess = await storyQueries.canUserAccessStory(input.id, ctx.user.id);
				if (!canAccess) {
					throw new TRPCError({ code: 'FORBIDDEN', message: 'You do not have access to this story.' });
				}
			} else {
				const folder = await storyFolderQueries.getFolderById(input.id);
				if (!folder || (folder.visibility === 'private' && folder.ownerId !== ctx.user.id)) {
					throw new TRPCError({ code: 'NOT_FOUND', message: 'Folder not found.' });
				}
				assertInMcpAppProject(ctx, folder.projectId, 'Folder');
				const userRole = await projectQueries.getUserRoleInProject(folder.projectId, ctx.user.id);
				if (!userRole) {
					throw new TRPCError({ code: 'NOT_FOUND', message: 'Folder not found.' });
				}
			}

			const isFavorited = await favoriteQueries.toggleFavorite(ctx.user.id, { type: input.type, id: input.id });

			if (input.type === 'story') {
				logAnalyticsEvent({
					projectId: ctx.project.id,
					type: 'favorite',
					assetType: 'story',
					actorUserId: ctx.user.id,
					storyId: input.id,
					metadata: { type: 'favorite', favorited: isFavorited },
				});
			}

			return { isFavorited };
		}),

	list: projectProtectedProcedure.meta({ readsInMcpApp: true }).query(async ({ ctx }) => {
		return favoriteQueries.listFavorites(ctx.user.id, ctx.project.id);
	}),
};
