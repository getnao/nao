import { extractQueryIds } from '@nao/shared/story-segments';
import { prepareRestrictedStoryCode } from '@nao/shared/story-viewer-restrictions';

import * as storyQueries from '../queries/story.queries';
import { getStandaloneStoryLiveQueryData, getStoryQueryData } from '../services/live-story';
import { hasEffectiveWarehouseRestrictions } from '../services/user-group-context-access.service';
import { HandlerError } from './error';
import { backfillMissingQueryDataForSandbox, pickQueryData, type StoryQueryDataMap } from './story-query-data';

type StoryVersion = NonNullable<Awaited<ReturnType<typeof storyQueries.getLatestVersionByStoryId>>>;

type StoryVersionDataOptions = {
	viewerId?: string;
	/** Serve the stored rows of a live story and never refresh it inline, for viewers outside nao. */
	deferRefresh?: boolean;
};

/** The saved cache can still hold rows of charts removed from the story, so only the queries its code uses are sent. */
export async function loadStoryVersionData(
	version: StoryVersion,
	projectId: string,
	ownerId: string,
	options: StoryVersionDataOptions = {},
): Promise<{ code: string; queryData: StoryQueryDataMap | null }> {
	const { code, queryData } = await readStoryVersionData(version, projectId, ownerId, options);
	return { code, queryData: queryData && pickQueryData(queryData, extractQueryIds(code)) };
}

async function readStoryVersionData(
	version: StoryVersion,
	projectId: string,
	ownerId: string,
	{ viewerId, deferRefresh }: StoryVersionDataOptions,
): Promise<{ code: string; queryData: StoryQueryDataMap | null }> {
	if (!version.chatId) {
		if (viewerId && viewerId !== ownerId && (await hasEffectiveWarehouseRestrictions(projectId, viewerId))) {
			throw new HandlerError('FORBIDDEN', 'Standalone story embeds are unavailable with restricted data access.');
		}
		if (version.isLive) {
			const live = await getStandaloneStoryLiveQueryData(
				version.storyId,
				version.code,
				version.isLive,
				version.cacheSchedule,
				{ deferRefresh },
			);
			return { code: live.code, queryData: live.queryData };
		}
		return {
			code: version.code,
			queryData: await backfillMissingQueryDataForSandbox(version.code, {
				storyId: version.storyId,
				chatId: version.chatId,
				projectId,
				userId: ownerId,
			}),
		};
	}
	const result = await getStoryQueryData(
		version.chatId,
		version.slug,
		version.code,
		version.isLive,
		version.cacheSchedule,
		{ viewerUserId: viewerId, deferRefresh },
	);
	const queryData = result.allowsPersistedFallback
		? await backfillMissingQueryDataForSandbox(version.code, {
				storyId: version.storyId,
				chatId: version.chatId,
				projectId,
				userId: ownerId,
			})
		: result.queryData;
	return { code: prepareRestrictedStoryCode(result.code).code, queryData };
}
