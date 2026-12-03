import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { buildStoryExportDocument } from '@nao/shared/story-document';
import { fitMapBoundariesInExport, STORY_RUNTIME_PATH, STORY_STANDALONE_RUNTIME_FILE } from '@nao/shared/story-app';
import { findStoryImageSources, readEmbeddableStoryImages, storyAppCode } from '@nao/shared/story-image';
import { readRequestAnswers } from './story-request-answers';
import type { QueryClient } from '@tanstack/react-query';
import type { DownloadFormat } from '@nao/shared/types';
import type { StoryApp, StoryExportData, StoryMapBoundary, StoryQueryResult } from '@nao/shared/story-app';

import type { CustomStoryContent } from '@/components/custom-story/custom-story-body';
import type { CustomStoryDataSource } from '@/components/custom-story/story-data-options';
import type { StoryDownloadFile } from '@/components/story-download';
import { useActiveStoryTheme } from '@/components/custom-story/custom-story-body';
import {
	fetchChartPluginSources,
	fetchMapBoundary,
	fetchStoryImageBatch,
	narrativesOptions,
	queryDataOptions,
	stateOptions,
} from '@/components/custom-story/story-data-options';
import { useNumberLocale } from '@/hooks/use-number-locale';
import { useSession } from '@/lib/auth-client';
import { isForbiddenError, isNotFoundError } from '@/lib/trpc-error';

type RenderExport = (format: DownloadFormat, html: string) => Promise<StoryDownloadFile>;

let standaloneRuntime: Promise<string> | null = null;

/** A custom story downloads as a self-contained page running its own code; the server turns it into the file. */
export function useCustomStoryDownload(
	content: CustomStoryContent | undefined,
	dataSource: CustomStoryDataSource,
	render: RenderExport,
) {
	const queryClient = useQueryClient();
	const viewerId = useSession().data?.user.id ?? '';
	const theme = useActiveStoryTheme(content?.theme);
	const numberLocale = useNumberLocale();
	return useCallback(
		async (format: DownloadFormat) => {
			if (!content?.app) {
				throw new Error('The story has not finished loading.');
			}
			const [runtime, data] = await Promise.all([
				loadStandaloneRuntime(),
				fetchExportData(
					queryClient,
					dataSource,
					content.app,
					content.queryIds,
					content.mapBoundaryKeys,
					viewerId,
				),
			]);
			const html = buildStoryExportDocument({
				title: content.title,
				app: content.app,
				styles: content.styles.map((style) => style.content),
				theme,
				numberLocale,
				runtime,
				data,
			});
			return render(format, html);
		},
		[content, dataSource, numberLocale, queryClient, render, theme, viewerId],
	);
}

function loadStandaloneRuntime(): Promise<string> {
	standaloneRuntime ??= fetch(`${STORY_RUNTIME_PATH}/${STORY_STANDALONE_RUNTIME_FILE}`).then((response) => {
		if (!response.ok) {
			throw new Error('The story runtime could not be loaded for the download.');
		}
		return response.text();
	});
	standaloneRuntime.catch(() => {
		standaloneRuntime = null;
	});
	return standaloneRuntime;
}

/** Ids come from a scan of the sources, so some match no query: those are left out and fail in the export as they would live. */
async function fetchExportData(
	queryClient: QueryClient,
	dataSource: CustomStoryDataSource,
	app: StoryApp,
	queryIds: string[],
	mapBoundaryKeys: string[],
	viewerId: string,
): Promise<StoryExportData> {
	const [results, narratives, state, chartPlugins, mapBoundaries] = await Promise.all([
		Promise.all(
			queryIds.map((queryId) =>
				queryClient.fetchQuery(queryDataOptions(dataSource, queryId)).then(
					(result): [string, StoryQueryResult] => [queryId, result],
					(error: unknown) => {
						if (isUnknownQueryError(error)) {
							return null;
						}
						throw error;
					},
				),
			),
		),
		queryClient.fetchQuery(narrativesOptions(dataSource)).catch(() => ({})),
		queryClient.fetchQuery(stateOptions(dataSource)).catch(() => undefined),
		fetchChartPluginSources(queryClient, dataSource).catch(() => undefined),
		fetchMapBoundaries(queryClient, dataSource, mapBoundaryKeys),
	]);
	const queries = Object.fromEntries(results.filter((entry) => entry !== null));
	const requests = readRequestAnswers(viewerId, dataSource);
	return {
		queries,
		requests,
		narratives,
		state,
		chartPlugins,
		mapBoundaries,
		images: await fetchExportImages(queryClient, dataSource, app, { ...queries, ...requests }),
	};
}

/** A set that fails to load or does not fit the download is left out: its map then shows an error offline. */
async function fetchMapBoundaries(
	queryClient: QueryClient,
	dataSource: CustomStoryDataSource,
	keys: string[],
): Promise<Record<string, StoryMapBoundary>> {
	const entries = await Promise.all(
		keys.map((key) =>
			fetchMapBoundary(queryClient, dataSource, key).then(
				(boundary): [string, StoryMapBoundary] => [key, boundary],
				() => null,
			),
		),
	);
	return fitMapBoundariesInExport(entries.filter((entry) => entry !== null));
}

/** The downloaded page cannot ask nao for images, so they are embedded. */
function fetchExportImages(
	queryClient: QueryClient,
	dataSource: CustomStoryDataSource,
	app: StoryApp,
	queries: Record<string, StoryQueryResult>,
): Promise<Record<string, string>> {
	return readEmbeddableStoryImages(findStoryImageSources(storyAppCode(app), queries), (batch) =>
		fetchStoryImageBatch(queryClient, dataSource, batch),
	);
}

function isUnknownQueryError(error: unknown): boolean {
	return isNotFoundError(error) || isForbiddenError(error);
}
