import { DOWNLOAD_FORMATS } from '@nao/shared/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import * as projectQueries from '../queries/project.queries';
import * as storyQueries from '../queries/story.queries';
import { readStoryChartPluginSources } from '../services/chart-plugin';
import {
	getActiveThemeForStory,
	getStandaloneCustomStoryFile,
	getStandaloneCustomStoryNarratives,
	getStandaloneCustomStoryQueryData,
	getStandaloneCustomStoryQuerySql,
	getStandaloneCustomStoryVersion,
} from '../services/custom-story';
import { listCustomStoryModels, runCustomStoryModel } from '../services/custom-story-model';
import { getCustomStoryStateByStoryId, setCustomStoryStateByStoryId } from '../services/custom-story-state';
import { editCustomStoryBlock } from '../services/story-block-edit';
import { assertStoryEditable, StoryEditLockedError } from '../services/story-edit-lock.service';
import { readStoryImages } from '../services/story-image';
import { readStoryMapBoundary } from '../services/story-map-boundary';
import { listStoryVersionChanges } from '../services/story-version-history';
import { logAnalyticsEvent } from '../utils/analytics-event';
import {
	mapBoundaryKey,
	requestedStoryImages,
	storyKitBlockChange,
	storyKitBlockRef,
	storyModelRequest,
	storyQueryInputs,
	storySnapshotHtml,
	storyStateChange,
	toCustomStoryQueryTrpcError,
	toCustomStoryTrpcError,
	toStoryBlockEditTrpcError,
} from '../utils/custom-story-trpc';
import { themeFontStylesheets } from '../utils/story-headless-page';
import { buildStorySnapshotDownload } from '../utils/story-snapshot';
import { assertInMcpAppProject, storyViewMemberProcedure } from './trpc';

const versionNumber = z.number().int().positive().optional();

/** A custom story outside any chat, opened by its owner. */
const standaloneOwnerProcedure = storyViewMemberProcedure
	.input(z.object({ storyId: z.string() }))
	.use(async ({ ctx, input, next }) => {
		const story = await storyQueries.getStoryById(input.storyId);
		const isOwnedStandalone =
			story !== null &&
			story.chatId === null &&
			story.format === 'custom' &&
			story.userId === ctx.user.id &&
			story.projectId !== null &&
			Boolean(await projectQueries.getUserRoleInProject(story.projectId, ctx.user.id));
		if (!isOwnedStandalone) {
			throw new TRPCError({ code: 'NOT_FOUND', message: 'Story not found.' });
		}
		assertInMcpAppProject(ctx, story.projectId, 'Story');
		return next({ ctx: { story: { ...story, projectId: story.projectId! } } });
	});

export const standaloneCustomStoryRoutes = {
	listVersions: standaloneOwnerProcedure.query(async ({ ctx }) => {
		const [versions, changes] = await Promise.all([
			storyQueries.listStoryVersionsByStoryId(ctx.story.id),
			listStoryVersionChanges(ctx.story, ctx.user.id),
		]);
		return {
			id: ctx.story.id,
			title: ctx.story.title,
			slug: ctx.story.slug,
			archivedAt: ctx.story.archivedAt,
			versions: versions.map(({ version, createdAt }) => ({
				version,
				createdAt,
				change: changes.get(version) ?? null,
			})),
		};
	}),

	getVersion: standaloneOwnerProcedure.input(z.object({ versionNumber })).query(async ({ ctx, input }) => {
		try {
			return await getStandaloneCustomStoryVersion(ctx.story.id, input.versionNumber);
		} catch (error) {
			throw toCustomStoryTrpcError(error);
		}
	}),

	getFile: standaloneOwnerProcedure
		.input(z.object({ path: z.string(), versionNumber }))
		.query(async ({ ctx, input }) => {
			try {
				return await getStandaloneCustomStoryFile(ctx.story.id, input.path, input.versionNumber);
			} catch (error) {
				throw toCustomStoryTrpcError(error);
			}
		}),

	getQueryData: standaloneOwnerProcedure
		.input(z.object({ queryId: z.string(), versionNumber, inputs: storyQueryInputs }))
		.query(async ({ ctx, input }) => {
			try {
				return await getStandaloneCustomStoryQueryData(ctx.story.id, input.queryId, input.versionNumber, {
					deferRefresh: true,
					rerun: { inputs: input.inputs, viewerId: ctx.user.id },
				});
			} catch (error) {
				throw toCustomStoryQueryTrpcError(error);
			}
		}),

	listModels: standaloneOwnerProcedure.query(({ ctx }) => listCustomStoryModels(ctx.story.projectId, ctx.user.id)),

	runModel: standaloneOwnerProcedure
		.meta({ viewsInMcpApp: true })
		.input(z.object({ request: storyModelRequest }))
		.mutation(async ({ ctx, input }) => {
			try {
				return await runCustomStoryModel(
					{ projectId: ctx.story.projectId, storyId: ctx.story.id, viewerId: ctx.user.id },
					input.request,
				);
			} catch (error) {
				throw toCustomStoryQueryTrpcError(error);
			}
		}),

	getQuerySql: standaloneOwnerProcedure
		.input(z.object({ queryId: z.string(), versionNumber }))
		.query(async ({ ctx, input }) => {
			try {
				return {
					sqlQuery: await getStandaloneCustomStoryQuerySql(ctx.story.id, input.queryId, input.versionNumber),
				};
			} catch (error) {
				throw toCustomStoryTrpcError(error);
			}
		}),

	getNarratives: standaloneOwnerProcedure.query(async ({ ctx }) => {
		try {
			return await getStandaloneCustomStoryNarratives(ctx.story.id, { deferRefresh: true });
		} catch (error) {
			throw toCustomStoryTrpcError(error);
		}
	}),

	getChartPlugins: standaloneOwnerProcedure.query(({ ctx }) => readStoryChartPluginSources(ctx.story.id)),

	getMapBoundary: standaloneOwnerProcedure
		.input(z.object({ key: mapBoundaryKey }))
		.query(({ ctx, input }) => readStoryMapBoundary(ctx.story.id, input.key)),

	getImages: standaloneOwnerProcedure
		.input(z.object({ sources: requestedStoryImages }))
		.query(({ ctx, input }) => readStoryImages(ctx.story.projectId, input.sources)),

	getState: standaloneOwnerProcedure.query(({ ctx }) => getCustomStoryStateByStoryId(ctx.story.id, ctx.user.id)),

	setState: standaloneOwnerProcedure
		.meta({ viewsInMcpApp: true })
		.input(z.object({ change: storyStateChange }))
		.mutation(async ({ ctx, input }) => {
			try {
				await setCustomStoryStateByStoryId(ctx.story.id, ctx.user.id, input.change);
			} catch (error) {
				throw toCustomStoryTrpcError(error);
			}
		}),

	editBlock: standaloneOwnerProcedure
		.meta({ savesInMcpApp: true })
		.input(
			z.object({
				versionNumber: z.number().int().positive(),
				block: storyKitBlockRef,
				change: storyKitBlockChange,
			}),
		)
		.mutation(async ({ ctx, input }) => {
			try {
				await assertStoryEditable(ctx.story.id, { userId: ctx.user.id, chatId: null, sessionId: null });
				return await editCustomStoryBlock({
					storyId: ctx.story.id,
					authorId: ctx.user.id,
					versionNumber: input.versionNumber,
					block: input.block,
					change: input.change,
				});
			} catch (error) {
				if (error instanceof StoryEditLockedError) {
					throw new TRPCError({ code: 'CONFLICT', message: error.message });
				}
				throw toStoryBlockEditTrpcError(error);
			}
		}),

	download: standaloneOwnerProcedure
		.meta({ viewsInMcpApp: true })
		.input(z.object({ format: z.enum(DOWNLOAD_FORMATS), html: storySnapshotHtml, versionNumber }))
		.mutation(async ({ ctx, input }) => {
			const version = input.versionNumber
				? await storyQueries.getVersionByStoryIdAndNumber(ctx.story.id, input.versionNumber)
				: await storyQueries.getLatestVersionByStoryId(ctx.story.id);
			if (!version) {
				throw new TRPCError({ code: 'NOT_FOUND', message: 'Story not found.' });
			}

			logAnalyticsEvent({
				projectId: ctx.story.projectId,
				type: 'download',
				assetType: 'story',
				actorUserId: ctx.user.id,
				storyId: ctx.story.id,
				metadata: {
					type: 'download',
					format: input.format,
					versionNumber: version.version,
					title: version.title,
				},
			});

			const fontStylesheets = themeFontStylesheets(await getActiveThemeForStory(ctx.story.id));
			return buildStorySnapshotDownload(input.format, version.title, input.html, fontStylesheets);
		}),
};
