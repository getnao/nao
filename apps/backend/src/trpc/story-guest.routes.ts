import type { StoryModel } from '@nao/shared/story-models';
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import {
	getGuestCustomStoryChartPlugins,
	getGuestCustomStoryImages,
	getGuestCustomStoryMapBoundary,
	getGuestCustomStoryNarratives,
	getGuestCustomStoryQueryData,
	getGuestCustomStoryState,
	getGuestCustomVersion,
	getPublicStoryView,
	getStoryGuestView,
	requestStoryGuestCode,
	requirePublicStoryViewer,
	requireVerifiedStoryGuest,
	verifyStoryGuestCode,
} from '../services/story-guest.service';
import {
	mapBoundaryKey,
	requestedStoryImages,
	toCustomStoryQueryTrpcError,
	toCustomStoryTrpcError,
} from '../utils/custom-story-trpc';
import { publicProcedure, router } from './trpc';

const guestIdInput = z.object({ guestId: z.string().uuid() });
const storyLinkInput = z.union([guestIdInput, z.object({ publicToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })]);
const versionNumber = z.number().int().positive().optional();

const guestProcedure = publicProcedure.input(storyLinkInput).use(async ({ ctx, input, next }) => {
	const guest =
		'publicToken' in input
			? await requirePublicStoryViewer(input.publicToken)
			: await requireVerifiedStoryGuest(input.guestId, ctx.cookies);
	return next({ ctx: { guest } });
});

export const storyGuestRoutes = router({
	get: publicProcedure.input(storyLinkInput).query(async ({ input, ctx }) => {
		return 'publicToken' in input
			? getPublicStoryView(input.publicToken)
			: getStoryGuestView(input.guestId, ctx.cookies);
	}),

	requestCode: publicProcedure.input(guestIdInput).mutation(async ({ input, ctx }) => {
		await requestStoryGuestCode(input.guestId, ctx.clientIp ?? 'unknown');
		return { ok: true as const };
	}),

	verifyCode: publicProcedure
		.input(guestIdInput.extend({ code: z.string().regex(/^\d{6}$/) }))
		.mutation(async ({ input, ctx }) => {
			const { cookie } = await verifyStoryGuestCode(input.guestId, input.code, ctx.clientIp ?? 'unknown');
			ctx.setCookie(cookie);
			return { ok: true as const };
		}),

	getCustomVersion: guestProcedure.input(z.object({ versionNumber })).query(async ({ ctx, input }) => {
		try {
			return await getGuestCustomVersion(ctx.guest, input.versionNumber);
		} catch (error) {
			throw toCustomStoryTrpcError(error);
		}
	}),

	getCustomStoryQueryData: guestProcedure
		.input(z.object({ queryId: z.string(), versionNumber }))
		.query(async ({ ctx, input }) => {
			try {
				return await getGuestCustomStoryQueryData(ctx.guest, input.queryId, input.versionNumber);
			} catch (error) {
				throw toCustomStoryQueryTrpcError(error);
			}
		}),

	listCustomStoryModels: guestProcedure.query((): StoryModel[] => []),

	getCustomStoryQuerySql: guestProcedure
		.input(z.object({ queryId: z.string(), versionNumber }))
		.query((): { sqlQuery: string } => {
			throw new TRPCError({
				code: 'FORBIDDEN',
				message: 'Query SQL is not available from this link.',
			});
		}),

	getCustomStoryNarratives: guestProcedure.query(async ({ ctx }) => {
		try {
			return await getGuestCustomStoryNarratives(ctx.guest);
		} catch (error) {
			throw toCustomStoryTrpcError(error);
		}
	}),

	getCustomStoryChartPlugins: guestProcedure.query(({ ctx }) => getGuestCustomStoryChartPlugins(ctx.guest)),

	getCustomStoryImages: guestProcedure
		.input(z.object({ sources: requestedStoryImages }))
		.query(({ ctx, input }) => getGuestCustomStoryImages(ctx.guest, input.sources)),

	getCustomStoryMapBoundary: guestProcedure
		.input(z.object({ key: mapBoundaryKey }))
		.query(({ ctx, input }) => getGuestCustomStoryMapBoundary(ctx.guest, input.key)),

	getCustomStoryState: guestProcedure.query(async ({ ctx }) => {
		try {
			return await getGuestCustomStoryState(ctx.guest);
		} catch (error) {
			throw toCustomStoryTrpcError(error);
		}
	}),
});
