import { chartTypeSupportsBreakdown } from '@nao/shared/chart-series';
import { chartTypeSupportsComboSeries, isBuiltinChartType } from '@nao/shared/chart-types';
import { resolveColumnName } from '@nao/shared/map';
import { redactSecrets } from '@nao/shared/secret-redaction';
import { STORY_OFFLINE_QUERY_MESSAGE, STORY_SLIDE_SIZE, type StoryQueryResult } from '@nao/shared/story-app';
import {
	type ParsedChartBlock,
	type ParsedMapBlock,
	type Segment,
	splitCodeIntoSegments,
} from '@nao/shared/story-segments';

import * as activityQueries from '../queries/activity.queries';
import { describeError } from '../utils/logger';
import { themeFontStylesheets } from '../utils/story-headless-page';
import { type DeckSlide, renderStoryScreenshot, type SlideFrame } from '../utils/story-screenshot';
import { getLatestCustomStoryVersionByStoryId } from './custom-story';
import { buildCustomStoryDocumentByStoryId } from './custom-story-export';
import { getStoryReaderQueryData, type StoryDataSource, type StoryQueryData } from './live-story';

type DataBlock = { label: string; queryId: string; columns: string[]; configErrors: string[] };

const STORY_CHECK_VIEWPORT = { width: 1280, height: 980 };
const MAX_BLOCK_ERROR_LENGTH = 200;
const MAX_DECK_ERRORS = 10;
const MAX_CUT_OFF_TEXT_LENGTH = 80;

export async function checkCustomStoryRender(
	storyId: string,
	queryData: Record<string, StoryQueryResult>,
): Promise<string[]> {
	try {
		const version = await getLatestCustomStoryVersionByStoryId(storyId);
		const html = await buildCustomStoryDocumentByStoryId(storyId, version, queryData, 'light');
		const { ready, blank, runtimeErrors, blockErrors, deck } = await renderStoryScreenshot(
			html,
			STORY_CHECK_VIEWPORT,
			themeFontStylesheets(version.theme),
			{ inspectDeck: true },
		);
		return [
			...(!ready ? ['The story did not finish loading.'] : []),
			...(blank ? ['The story rendered a blank first screen.'] : []),
			...runtimeErrors.filter(isStoryError).map((error) => `Runtime error: ${error}`),
			...blockErrors
				.filter(isStoryError)
				.map((error) => `Data block error: ${redactSecrets(error).slice(0, MAX_BLOCK_ERROR_LENGTH)}`),
			...findDeckErrors(deck).slice(0, MAX_DECK_ERRORS),
		].map(redactSecrets);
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
 * are reported. Chart settings that render nothing, like a right axis outside a mixed chart, need no rows.
 */
export async function checkClassicStoryData(
	story: StoryDataSource,
	code: string,
	sameTurnQueryData: StoryQueryData = {},
): Promise<string[]> {
	try {
		const { queryData } = await getStoryReaderQueryData(story, code, { deferRefresh: true });
		return findStoryDataErrors(code, { ...queryData, ...sameTurnQueryData })
			.map(redactSecrets)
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
	return [failure.errorMessage, ...failedSteps].map(redactSecrets).filter(unique);
}

function findDeckErrors(deck: DeckSlide[]): string[] {
	return deck.flatMap(({ frames }, index) => {
		const position = `Slide ${index + 1} of the deck`;
		if (frames.length === 0) {
			return [
				`${position} is not a <Slide>: make each direct child of <Slides> a <Slide>, or a component that renders exactly one.`,
			];
		}
		return [
			...(frames.length > 1
				? [
						`${position} holds ${frames.length} <Slide> elements, so they show as one slide and the deck cannot page through them: put each <Slide> directly inside <Slides>, one component per slide.`,
					]
				: []),
			...frames.flatMap((frame) => (frame.cutOffPx > 0 ? [describeCutOffSlide(position, frame)] : [])),
		];
	});
}

function describeCutOffSlide(position: string, { title, cutOffPx, cutOffText }: SlideFrame): string {
	const slide = title ? `${position} ("${title}")` : position;
	const example = cutOffText ? ` such as "${redactSecrets(cutOffText).slice(0, MAX_CUT_OFF_TEXT_LENGTH)}"` : '';
	return `${slide} has content that does not fit${example}: it reaches ${cutOffPx}px past the slide or past its block's card, where it is cut off or spills over what follows. A slide is ${STORY_SLIDE_SIZE.width}×${STORY_SLIDE_SIZE.height} and never scrolls: put fewer blocks on it, cap its tables with maxRows, shorten its text or split it into more slides.`;
}

function findStoryDataErrors(code: string, queryData: StoryQueryData): string[] {
	return collectDataBlocks(splitCodeIntoSegments(code)).flatMap((block) => [
		...block.configErrors,
		...findColumnErrors(block, queryData[block.queryId]),
	]);
}

function findColumnErrors(
	{ label, queryId, columns }: DataBlock,
	result: StoryQueryData[string] | undefined,
): string[] {
	if (!result || result.accessDenied) {
		return [];
	}
	if (result.error) {
		return [`${label} query "${queryId}" failed: ${result.error}`];
	}
	const missing = columns.filter((column) => !result.columns.includes(resolveColumnName(result.columns, column)));
	if (missing.length === 0) {
		return [];
	}
	return [
		`${label} uses ${missing.map((column) => `"${column}"`).join(', ')}, which query "${queryId}" does not return. Its columns: ${result.columns.join(', ')}.`,
	];
}

function collectDataBlocks(segments: Segment[]): DataBlock[] {
	return segments.flatMap((segment): DataBlock[] => {
		switch (segment.type) {
			case 'grid':
				return collectDataBlocks(segment.children);
			case 'chart': {
				const { chart } = segment;
				const block = dataBlock('Chart', chart.title, chart.queryId, [
					chart.xAxisKey,
					chartTypeSupportsBreakdown(chart.chartType) ? chart.breakdownKey : undefined,
					...chart.series.map((series) => series.data_key),
				]);
				return [{ ...block, configErrors: findRightAxisErrors(block.label, chart) }];
			}
			case 'map': {
				const { map } = segment;
				return [dataBlock('Map', map.title, map.queryId, mapColumns(map))];
			}
			default:
				return [];
		}
	});
}

/** Only the columns the map type draws: a points map ignores line endpoints, inline geometry replaces regions and endpoints. */
function mapColumns(map: ParsedMapBlock): (string | undefined)[] {
	const shared = [map.labelKey, ...(map.tooltipKeys ?? [])];
	switch (map.mapType) {
		case 'lines':
			return [
				...shared,
				map.widthKey,
				...(map.geometryKey
					? [map.geometryKey]
					: [
							map.originLatitudeKey,
							map.originLongitudeKey,
							map.destinationLatitudeKey,
							map.destinationLongitudeKey,
						]),
			];
		case 'choropleth':
			return [...shared, map.valueKey, map.geometryKey ?? map.regionKey];
		case 'scatter_bubble':
			return [...shared, map.latitudeKey, map.longitudeKey, map.sizeKey];
		default:
			return [...shared, map.latitudeKey, map.longitudeKey];
	}
}

function dataBlock(kind: string, title: string, queryId: string, columns: (string | undefined)[]): DataBlock {
	return {
		label: title ? `${kind} "${title}"` : kind,
		queryId,
		columns: columns.filter((column): column is string => Boolean(column)),
		configErrors: [],
	};
}

/** Only a mixed chart draws a right Y-axis: elsewhere `y_axis: "right"` and the right axis settings are ignored. */
function findRightAxisErrors(label: string, chart: ParsedChartBlock): string[] {
	if (!isBuiltinChartType(chart.chartType)) {
		return [];
	}
	const hasRightSeries = chart.series.some((series) => series.y_axis === 'right');
	const hasRightAxisSettings =
		chart.yAxisRightLabel !== undefined || chart.yAxisRightMin !== undefined || chart.yAxisRightMax !== undefined;
	if ((hasRightSeries || hasRightAxisSettings) && !chartTypeSupportsComboSeries(chart.chartType)) {
		return [
			`${label} asks for a right Y-axis, which only chart_type="mixed" draws: set chart_type="mixed" with y_axis:"right" on the series that use it.`,
		];
	}
	if (hasRightAxisSettings && !hasRightSeries) {
		return [`${label} sets a right Y-axis, but no series uses it: set y_axis:"right" on the series that should.`];
	}
	return [];
}

/**
 * The check renders an offline export, which cannot run story SQL or filtered queries.
 * ponytail: those blocks go unchecked; rendering through the live data path would cover them.
 */
function isStoryError(error: string): boolean {
	return !error.includes(STORY_OFFLINE_QUERY_MESSAGE);
}

function isBrowserUnavailable(message: string): boolean {
	return message.includes('Chrome/Chromium not found') || message.includes('puppeteer-core is not available');
}

function unique(value: string, index: number, values: string[]): boolean {
	return values.indexOf(value) === index;
}
