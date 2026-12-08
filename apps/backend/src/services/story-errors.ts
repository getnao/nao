import { STORY_OFFLINE_QUERY_MESSAGE, type StoryQueryResult } from '@nao/shared/story-app';
import { type Segment, splitCodeIntoSegments } from '@nao/shared/story-segments';

import type { DBStory } from '../db/abstractSchema';
import * as activityQueries from '../queries/activity.queries';
import * as storyQueries from '../queries/story.queries';
import { describeError } from '../utils/logger';
import { themeFontStylesheets } from '../utils/story-headless-page';
import { backfillMissingQueryData } from '../utils/story-query-data';
import { renderStoryScreenshot } from '../utils/story-screenshot';
import { getLatestCustomStoryVersionByStoryId } from './custom-story';
import { buildCustomStoryDocumentByStoryId } from './custom-story-export';
import { getStandaloneStoryLiveQueryData, getStoryQueryData, type StoryQueryData } from './live-story';

export type ClassicStoryDataSource = Pick<DBStory, 'id' | 'chatId' | 'slug' | 'isLive' | 'cacheSchedule'>;

type DataBlock = { label: string; queryId: string; columns: string[] };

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

/**
 * Checks each chart and map of a classic story against the rows its readers get, without refreshing them.
 * A query without rows is left to the template warnings and the next refresh, so only errors that are sure to show
 * are reported.
 */
export async function checkClassicStoryData(
	story: ClassicStoryDataSource,
	code: string,
	sameTurnQueryData: StoryQueryData = {},
): Promise<string[]> {
	try {
		const stored = await loadStoredStoryQueryData(story, code);
		return findStoryDataErrors(code, { ...stored, ...sameTurnQueryData })
			.map(describeStoryError)
			.filter(unique);
	} catch (error) {
		return [`Story data check failed: ${describeError(error)}`];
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

async function loadStoredStoryQueryData(story: ClassicStoryDataSource, code: string): Promise<StoryQueryData> {
	const options = { deferRefresh: true };
	if (!story.chatId) {
		const { queryData } = await getStandaloneStoryLiveQueryData(
			story.id,
			code,
			story.isLive,
			story.cacheSchedule,
			options,
		);
		return queryData ?? {};
	}
	const result = await getStoryQueryData(story.chatId, story.slug, code, story.isLive, story.cacheSchedule, options);
	if (!result.allowsPersistedFallback) {
		return result.queryData ?? {};
	}
	const cache = await storyQueries.getStoryDataCacheByStoryId(story.id);
	return (await backfillMissingQueryData(code, cache?.queryData ?? null, { chatId: story.chatId })) ?? {};
}

function findStoryDataErrors(code: string, queryData: StoryQueryData): string[] {
	return collectDataBlocks(splitCodeIntoSegments(code)).flatMap(({ label, queryId, columns }) => {
		const result = queryData[queryId];
		if (!result || result.accessDenied) {
			return [];
		}
		if (result.error) {
			return [`${label} query "${queryId}" failed: ${result.error}`];
		}
		const missing = columns.filter((column) => !result.columns.includes(column));
		if (missing.length === 0) {
			return [];
		}
		return [
			`${label} uses ${missing.map((column) => `"${column}"`).join(', ')}, which query "${queryId}" does not return. Its columns: ${result.columns.join(', ')}.`,
		];
	});
}

function collectDataBlocks(segments: Segment[]): DataBlock[] {
	return segments.flatMap((segment): DataBlock[] => {
		switch (segment.type) {
			case 'grid':
				return collectDataBlocks(segment.children);
			case 'chart': {
				const { chart } = segment;
				return [
					dataBlock('Chart', chart.title, chart.queryId, [
						chart.xAxisKey,
						chart.breakdownKey,
						...chart.series.map((series) => series.data_key),
					]),
				];
			}
			case 'map': {
				const { map } = segment;
				return [
					dataBlock('Map', map.title, map.queryId, [
						map.latitudeKey,
						map.longitudeKey,
						map.labelKey,
						...(map.tooltipKeys ?? []),
						map.sizeKey,
						map.valueKey,
						map.regionKey,
						map.geometryKey,
					]),
				];
			}
			default:
				return [];
		}
	});
}

function dataBlock(kind: string, title: string, queryId: string, columns: (string | undefined)[]): DataBlock {
	return {
		label: title ? `${kind} "${title}"` : kind,
		queryId,
		columns: columns.filter((column): column is string => Boolean(column)),
	};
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
