import type { DateFormatSettings } from '@nao/shared/date';
import type { StoryImageResult } from '@nao/shared/story-image';
import type { StoryThemePair } from '@nao/shared/story-theme';
import { prepareRestrictedStoryCode } from '@nao/shared/story-viewer-restrictions';

import * as projectQueries from '../queries/project.queries';
import * as storyQueries from '../queries/story.queries';
import * as userGroupQueries from '../queries/user-group.queries';
import { getActiveThemeForProject } from '../services/custom-story';
import { getStandaloneStoryLiveQueryData, getStoryQueryData } from '../services/live-story';
import { readClassicStoryImages } from '../services/story-image';
import { hasEffectiveWarehouseRestrictions } from '../services/user-group-context-access.service';
import { assertProjectMcpEnabled, verifyEmbedToken } from './embed-token';
import { HandlerError } from './error';
import { backfillMissingQueryDataForSandbox, type StoryQueryDataMap } from './story-query-data';

export type EmbedStoryContent = {
	storyId: string;
	projectId: string;
	title: string;
	code: string;
	slug: string;
	chatId: string | null;
	queryData: StoryQueryDataMap | null;
	dateFormat: DateFormatSettings | null;
	theme: StoryThemePair | null;
};

export async function loadEmbedStoryContent(
	storyId: string,
	token: string,
	sessionViewerId?: string,
): Promise<EmbedStoryContent> {
	const { projectId, viewerId: scopedViewerId } = await authorizeEmbedStory(storyId, token, sessionViewerId);
	const version = await getLatestStoryVersion(storyId);

	const ownerId = await storyQueries.getStoryOwnerId(version.storyId);
	if (!ownerId) {
		throw new HandlerError('FORBIDDEN', 'Story has no execution owner.');
	}

	const [storyData, displaySettings, theme] = await Promise.all([
		loadEmbedStoryData(version, projectId, ownerId, scopedViewerId),
		projectQueries.getDisplaySettings(projectId),
		getActiveThemeForProject(projectId),
	]);

	return {
		storyId: version.storyId,
		projectId,
		title: version.title,
		code: storyData.code,
		slug: version.slug,
		chatId: version.chatId,
		queryData: storyData.queryData,
		dateFormat: displaySettings.dateFormat ?? null,
		theme,
	};
}

export async function readEmbedStoryImages(
	storyId: string,
	token: string,
	sources: string[],
	sessionViewerId?: string,
): Promise<Record<string, StoryImageResult>> {
	const { projectId, viewerId } = await authorizeEmbedStory(storyId, token, sessionViewerId);
	const version = await getLatestStoryVersion(storyId);
	const ownerId = await storyQueries.getStoryOwnerId(storyId);
	await assertViewerCanOpenStandaloneStory(version, projectId, ownerId, viewerId);
	return readClassicStoryImages({ id: storyId, projectId, code: version.code }, sources);
}

async function authorizeEmbedStory(
	storyId: string,
	token: string,
	sessionViewerId?: string,
): Promise<{ projectId: string; viewerId: string | undefined }> {
	const payload = verifyEmbedToken(token);
	if (!payload || payload.type !== 'story' || payload.resourceId !== storyId) {
		throw new HandlerError('UNAUTHORIZED', 'Invalid or expired embed token.');
	}
	const viewerId = payload.viewerId ?? sessionViewerId;

	const projectId = await storyQueries.getStoryProjectId(storyId);
	if (!projectId) {
		throw new HandlerError('NOT_FOUND', 'Story not found.');
	}
	if (projectId !== payload.projectId) {
		throw new HandlerError('UNAUTHORIZED', 'Embed token does not match this story.');
	}

	const hasRls = (await userGroupQueries.getProjectRowSecurity(projectId)).tables.length > 0;
	const viewerRole = viewerId ? await projectQueries.getUserRoleInProject(projectId, viewerId) : null;
	if (hasRls && !viewerId) {
		throw new HandlerError('UNAUTHORIZED', 'Sign in to view this story.');
	}
	if (hasRls && !viewerRole) {
		throw new HandlerError('FORBIDDEN', 'You do not have access to this project.');
	}
	await assertProjectMcpEnabled(projectId);
	return { projectId, viewerId: viewerRole ? viewerId : undefined };
}

async function getLatestStoryVersion(storyId: string) {
	const version = await storyQueries.getLatestVersionByStoryId(storyId);
	if (!version) {
		throw new HandlerError('NOT_FOUND', 'Story not found.');
	}
	return version;
}

/** Standalone stories cannot be rebuilt with restricted warehouse access, so only their owner opens them then. */
async function assertViewerCanOpenStandaloneStory(
	version: { chatId: string | null },
	projectId: string,
	ownerId: string | undefined,
	viewerId: string | undefined,
): Promise<void> {
	if (version.chatId || !viewerId || viewerId === ownerId) {
		return;
	}
	if (await hasEffectiveWarehouseRestrictions(projectId, viewerId)) {
		throw new HandlerError('FORBIDDEN', 'Standalone story embeds are unavailable with restricted data access.');
	}
}

async function loadEmbedStoryData(
	version: Awaited<ReturnType<typeof storyQueries.getLatestVersionByStoryId>>,
	projectId: string,
	ownerId: string,
	viewerId: string | undefined,
): Promise<{ code: string; queryData: StoryQueryDataMap | null }> {
	if (!version) {
		throw new HandlerError('NOT_FOUND', 'Story not found.');
	}
	await assertViewerCanOpenStandaloneStory(version, projectId, ownerId, viewerId);
	if (!version.chatId) {
		if (version.isLive) {
			const live = await getStandaloneStoryLiveQueryData(
				version.storyId,
				version.code,
				version.isLive,
				version.cacheSchedule,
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
		{ viewerUserId: viewerId },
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
