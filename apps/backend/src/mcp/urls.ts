import type { DownloadFormat } from '@nao/shared/types';

import { env } from '../env';
import { generateEmbedToken } from '../utils/embed-token';
import { storyPath } from '../utils/story-links';

export function chatUrl(chatId: string): string {
	return appUrl(`/${chatId}`);
}

export function sharedChatUrl(shareId: string): string {
	return appUrl(`/shared-chat/${shareId}`);
}

export function chatReplayUrl(chatId: string): string {
	return appUrl(`/settings/usage/replay/${chatId}`);
}

export function storyUrl(storyId: string): string {
	return appUrl(storyPath(storyId));
}

export function storyChatUrl(story: { chatId: string | null }): string | null {
	return story.chatId ? chatUrl(story.chatId) : null;
}

/** The page where the user connects their own account to an MCP server configured in the project. */
export function mcpConnectUrl(server: string, projectId: string): string {
	const query = new URLSearchParams({ server, projectId });
	return appUrl(`/api/mcp-oauth/connect?${query.toString()}`);
}

export function automationUrl(automationId: string): string {
	return appUrl(`/automations/${automationId}`);
}

/** The code rides in the fragment, which browsers never send to the server or in a Referer header. */
export function mcpAppStoryUrl(storyId: string, entryCode: string): string {
	return appUrl(`/app-view${storyPath(storyId)}#code=${encodeURIComponent(entryCode)}`);
}

export function storyEmbedUrl(storyId: string, projectId: string, viewerId: string): string {
	const token = generateEmbedToken('story', storyId, projectId, viewerId);
	return storyEmbedUrlWithToken(storyId, token);
}

export function storyEmbedUrls(
	storyId: string,
	projectId: string,
	viewerId: string,
): { embedUrl: string; pdfUrl: string; htmlUrl: string } {
	const token = generateEmbedToken('story', storyId, projectId, viewerId);
	return {
		embedUrl: storyEmbedUrlWithToken(storyId, token),
		pdfUrl: storyEmbedDownloadUrlWithToken(storyId, token, 'pdf'),
		htmlUrl: storyEmbedDownloadUrlWithToken(storyId, token, 'html'),
	};
}

export function storyEmbedDownloadUrl(
	storyId: string,
	projectId: string,
	viewerId: string,
	format: DownloadFormat,
): string {
	const token = generateEmbedToken('story', storyId, projectId, viewerId);
	return storyEmbedDownloadUrlWithToken(storyId, token, format);
}

function storyEmbedUrlWithToken(storyId: string, token: string): string {
	return appUrl(`/embed/story/${storyId}?token=${encodeURIComponent(token)}`);
}

function storyEmbedDownloadUrlWithToken(storyId: string, token: string, format: DownloadFormat): string {
	const q = new URLSearchParams({ token, format });
	return appUrl(`/api/embed/story/${encodeURIComponent(storyId)}/download?${q.toString()}`);
}

export function chartEmbedUrl(chartEmbedId: string, projectId: string): string {
	const token = generateEmbedToken('chart', chartEmbedId, projectId);
	return appUrl(`/embed/chart/${chartEmbedId}?token=${encodeURIComponent(token)}`);
}

export function mapEmbedUrl(mapEmbedId: string, projectId: string): string {
	const token = generateEmbedToken('map', mapEmbedId, projectId);
	return appUrl(`/embed/map/${mapEmbedId}?token=${encodeURIComponent(token)}`);
}

function appUrl(path: string): string {
	const base = env.BETTER_AUTH_URL.replace(/\/+$/, '');
	const suffix = path.startsWith('/') ? path : `/${path}`;
	return `${base}${suffix}`;
}
