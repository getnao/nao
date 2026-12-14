import { DOCUMENT_EXTENSIONS } from '@nao/shared/attachments';
import { CHAT_DOWNLOAD_FORMATS } from '@nao/shared/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import * as analyticsEventQueries from '../queries/analytics-event.queries';
import * as chatQueries from '../queries/chat.queries';
import { getAssetAudience } from '../services/asset-audience.service';
import { logAnalyticsEvent } from '../utils/analytics-event';
import { projectProtectedProcedure } from './trpc';

async function assertChatOwnerOrAdmin(
	chatId: string,
	projectId: string,
	userId: string,
	userRole: string | null,
): Promise<void> {
	const chatProjectId = await chatQueries.getChatProjectId(chatId);
	if (chatProjectId !== projectId) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Chat not found.' });
	}
	if (userRole === 'admin' || userRole === 'context_admin') {
		return;
	}
	const ownerId = await chatQueries.getChatOwnerId(chatId);
	if (ownerId !== userId) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'You are not authorized to view these analytics.' });
	}
}

export const analyticsEventRoutes = {
	/** Stories have theirs in `monitoring.getStoryAudience`, open to their editors too. */
	getChatAudience: projectProtectedProcedure.input(z.object({ chatId: z.string() })).query(async ({ input, ctx }) => {
		await assertChatOwnerOrAdmin(input.chatId, ctx.project.id, ctx.user.id, ctx.userRole);
		return getAssetAudience({ assetType: 'chat', chatId: input.chatId });
	}),

	/** Page view counts of the stories the user can see, without viewer identities, for the stories library. */
	storyViewCounts: projectProtectedProcedure.query(async ({ ctx }) => {
		return analyticsEventQueries.countStoryViewsForUser(ctx.project.id, ctx.user.id);
	}),

	/** Exports made in the browser, which the server never sees: table exports and saved files. */
	logChatDownload: projectProtectedProcedure
		.input(
			z.object({
				chatId: z.string(),
				format: z.enum([...CHAT_DOWNLOAD_FORMATS, ...DOCUMENT_EXTENSIONS]),
				queryId: z.string().optional(),
				title: z.string().optional(),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			const projectId = await chatQueries.getChatProjectId(input.chatId);
			if (projectId !== ctx.project.id) {
				throw new TRPCError({ code: 'NOT_FOUND', message: 'Chat not found.' });
			}

			const canAccess = await chatQueries.canUserAccessChat(input.chatId, ctx.user.id);
			if (!canAccess) {
				throw new TRPCError({ code: 'FORBIDDEN', message: 'You are not authorized to access this chat.' });
			}

			void logAnalyticsEvent({
				projectId: ctx.project.id,
				type: 'download',
				assetType: 'chat',
				actorUserId: ctx.user.id,
				chatId: input.chatId,
				metadata: { type: 'download', format: input.format, queryId: input.queryId, title: input.title },
			});

			return { ok: true as const };
		}),
};
