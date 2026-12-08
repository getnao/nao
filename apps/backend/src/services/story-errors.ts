import { STORY_OFFLINE_QUERY_MESSAGE, type StoryQueryResult } from '@nao/shared/story-app';

import * as activityQueries from '../queries/activity.queries';
import { describeError } from '../utils/logger';
import { themeFontStylesheets } from '../utils/story-headless-page';
import { renderStoryScreenshot } from '../utils/story-screenshot';
import { getLatestCustomStoryVersionByStoryId } from './custom-story';
import { buildCustomStoryDocumentByStoryId } from './custom-story-export';

const STORY_CHECK_VIEWPORT = { width: 1280, height: 980 };

export async function checkCustomStoryRender(
	storyId: string,
	queryData: Record<string, StoryQueryResult>,
): Promise<string[]> {
	try {
		const version = await getLatestCustomStoryVersionByStoryId(storyId);
		const html = await buildCustomStoryDocumentByStoryId(storyId, version, queryData, 'light');
		const { ready, blank, runtimeErrors, blockErrors } = await renderStoryScreenshot(
			html,
			STORY_CHECK_VIEWPORT,
			themeFontStylesheets(version.theme),
		);
		return [
			...(!ready ? ['The story did not finish loading.'] : []),
			...(blank ? ['The story rendered a blank first screen.'] : []),
			...runtimeErrors.filter(isStoryError).map((error) => `Runtime error: ${error}`),
			...blockErrors.filter(isStoryError).map((error) => `Data block error: ${error}`),
		].map(describeStoryError);
	} catch (error) {
		const message = describeError(error);
		return [
			isBrowserUnavailable(message)
				? `Story render check skipped: ${message}`
				: `Story render check failed: ${message}`,
		];
	}
}

export async function getStoryRefreshErrors(storyId: string): Promise<string[]> {
	const failure = await activityQueries.getLatestStoryRefreshFailure(storyId);
	if (!failure) {
		return [];
	}
	const failedSteps =
		failure.payload?.steps?.flatMap((step) =>
			step.status === 'failed' ? [`${step.kind} "${step.id}": ${step.error ?? 'failed'}`] : [],
		) ?? [];
	return [failure.errorMessage, ...failedSteps].map(describeStoryError).filter(unique);
}

/**
 * The check renders an offline export, which cannot run story SQL or filtered queries.
 * ponytail: those blocks go unchecked; rendering through the live data path would cover them.
 */
function isStoryError(error: string): boolean {
	return !error.includes(STORY_OFFLINE_QUERY_MESSAGE);
}

function describeStoryError(error: string): string {
	return describeError(new Error(error));
}

function isBrowserUnavailable(message: string): boolean {
	return message.includes('Chrome/Chromium not found') || message.includes('puppeteer-core is not available');
}

function unique(value: string, index: number, values: string[]): boolean {
	return values.indexOf(value) === index;
}
