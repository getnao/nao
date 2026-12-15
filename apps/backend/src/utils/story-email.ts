import * as projectQueries from '../queries/project.queries';
import { getActiveThemeForProject } from '../services/custom-story';
import { readClassicStoryImagesForExport } from '../services/story-image';
import type { EmailAttachment } from '../types/email';
import { logger } from './logger';
import { buildStoryDownloadFile, type QueryDataMap } from './story-download';
import { generateStoryEmailHtml, type StoryEmailHtml } from './story-html';

export async function buildStoryPdfAttachment(
	title: string,
	code: string,
	queryData: QueryDataMap,
	projectId: string,
	storyId: string,
): Promise<EmailAttachment[]> {
	try {
		const [displaySettings, theme] = await Promise.all([
			projectQueries.getDisplaySettings(projectId),
			getActiveThemeForProject(projectId),
		]);
		const file = await buildStoryDownloadFile(
			'pdf',
			title,
			code,
			queryData,
			displaySettings?.dateFormat,
			theme,
			storyId,
		);
		return [{ filename: file.filename, content: file.buffer, contentType: file.mimeType }];
	} catch (error) {
		logger.error(`Failed to build story PDF attachment: ${String(error)}`, { source: 'system', projectId });
		return [];
	}
}

export async function buildStoryEmailHtml(
	title: string,
	code: string,
	queryData: QueryDataMap,
	projectId: string,
	storyId: string,
): Promise<StoryEmailHtml | undefined> {
	try {
		const [displaySettings, theme, images] = await Promise.all([
			projectQueries.getDisplaySettings(projectId),
			getActiveThemeForProject(projectId),
			readClassicStoryImagesForExport(storyId, code),
		]);
		return await generateStoryEmailHtml(
			{ title, code, images },
			queryData,
			displaySettings?.dateFormat,
			undefined,
			theme,
		);
	} catch (error) {
		logger.error(`Failed to build story email HTML: ${String(error)}`, { source: 'system', projectId });
		return undefined;
	}
}
