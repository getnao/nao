import { STORY_QUERY_ACCESS_DENIED_MESSAGE } from '@nao/shared/story-app';
import { hasStoryQueryInputs, storyQueryRequestKey } from '@nao/shared/story-query-inputs';
import type { StoryExportData, StoryQueryResult } from '@nao/shared/story-app';
import type { StoryQueryInputs } from '@nao/shared/story-query-inputs';

const OFFLINE_QUERY_MESSAGE =
	'This copy of the story only holds the rows it was saved with: open it in nao to filter or query them.';

export function readExportedQueryData(
	data: StoryExportData,
	queryId: string,
	inputs: StoryQueryInputs,
): Promise<StoryQueryResult> {
	if (!hasStoryQueryInputs(inputs)) {
		return readExportedQuery(data, queryId);
	}
	const requestKey = storyQueryRequestKey(queryId, inputs);
	return data.isPreview && !data.requests?.[requestKey]
		? readExportedQuery(data, queryId)
		: readExportedRequest(data, requestKey);
}

export function readExportedRequest(data: StoryExportData, requestKey: string): Promise<StoryQueryResult> {
	const result = data.requests?.[requestKey];
	return result ? Promise.resolve(result) : Promise.reject(new Error(OFFLINE_QUERY_MESSAGE));
}

function readExportedQuery(data: StoryExportData, queryId: string): Promise<StoryQueryResult> {
	const result = data.queries[queryId];
	if (!result) {
		return Promise.reject(new Error(`Query ${queryId} is not part of this export.`));
	}
	return result.accessDenied ? Promise.reject(new Error(STORY_QUERY_ACCESS_DENIED_MESSAGE)) : Promise.resolve(result);
}
