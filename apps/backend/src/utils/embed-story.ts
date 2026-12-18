import type { DateFormatSettings } from '@nao/shared/date';
import type { StoryThemePair } from '@nao/shared/story-theme';

import * as projectQueries from '../queries/project.queries';
import * as storyQueries from '../queries/story.queries';
import * as userGroupQueries from '../queries/user-group.queries';
import { getActiveThemeForProject } from '../services/custom-story';
import { assertProjectMcpEnabled, verifyEmbedToken } from './embed-token';
import { HandlerError } from './error';
import type { StoryQueryDataMap } from './story-query-data';
import { loadStoryVersionData } from './story-version-data';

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
	const scopedViewerId = viewerRole ? viewerId : undefined;

	await assertProjectMcpEnabled(projectId);

	const version = await storyQueries.getLatestVersionByStoryId(storyId);
	if (!version) {
		throw new HandlerError('NOT_FOUND', 'Story not found.');
	}

	const ownerId = await storyQueries.getStoryOwnerId(version.storyId);
	if (!ownerId) {
		throw new HandlerError('FORBIDDEN', 'Story has no execution owner.');
	}

	const [storyData, displaySettings, theme] = await Promise.all([
		loadStoryVersionData(version, projectId, ownerId, { viewerId: scopedViewerId }),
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
