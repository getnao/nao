import type { CustomBoundarySet } from '@nao/shared';
import type { StoryMapBoundary } from '@nao/shared/story-app';
import { collectMapBlocks, splitCodeIntoSegments } from '@nao/shared/story-segments';

import * as projectQueries from '../queries/project.queries';
import * as storyQueries from '../queries/story.queries';
import { fetchBoundary, loadBoundarySet } from '../utils/map-boundary-resolve';

/** A story draws with its own project's boundary sets, whichever project its viewer has selected. */
export async function readStoryMapBoundary(storyId: string, key: string): Promise<StoryMapBoundary | null> {
	const customSets = await findStoryBoundarySets(storyId);
	return customSets ? toStoryMapBoundary(key, customSets) : null;
}

export async function readCustomStoryMapBoundary(
	chatId: string,
	storySlug: string,
	key: string,
): Promise<StoryMapBoundary | null> {
	const story = await storyQueries.getStoryByChatAndSlug(chatId, storySlug);
	return story ? readStoryMapBoundary(story.id, key) : null;
}

/** The sets a server-rendered story loads, so its maps draw without a live connection. */
export async function readStoryMapBoundaries(
	storyId: string,
	keys: string[],
): Promise<Record<string, StoryMapBoundary>> {
	const customSets = keys.length > 0 ? await findStoryBoundarySets(storyId) : null;
	if (!customSets) {
		return {};
	}
	const entries = await Promise.all(
		keys.map(async (key) => [key, await toStoryMapBoundary(key, customSets)] as const),
	);
	return Object.fromEntries(entries.filter((entry): entry is [string, StoryMapBoundary] => entry[1] !== null));
}

/**
 * The region shapes a classic story's choropleths need that a signed-out viewer cannot fetch: the project's own sets
 * and `boundaries_url` files, keyed by set key or URL. Built-in sets keep loading from their public URLs.
 */
export async function readClassicStoryMapBoundaries(
	storyId: string,
	code: string,
): Promise<Record<string, StoryMapBoundary>> {
	const maps = collectMapBlocks(splitCodeIntoSegments(code)).filter((map) => map.mapType === 'choropleth');
	if (maps.length === 0) {
		return {};
	}
	const customSets = (await findStoryBoundarySets(storyId)) ?? [];
	const keys = new Set(
		maps.flatMap((map) => map.regionBoundaries ?? []).filter((key) => customSets.some((set) => set.key === key)),
	);
	const urls = new Set(maps.flatMap((map) => map.boundariesUrl ?? []));
	const entries = await Promise.all([
		...[...keys].map(async (key) => [key, await toStoryMapBoundary(key, customSets)] as const),
		...[...urls].map(async (url) => [url, await readUrlMapBoundary(url)] as const),
	]);
	return Object.fromEntries(entries.filter((entry): entry is [string, StoryMapBoundary] => entry[1] !== null));
}

async function readUrlMapBoundary(url: string): Promise<StoryMapBoundary | null> {
	const geojson = await fetchBoundary(url);
	return geojson && { geojson, joinProperties: [] };
}

async function findStoryBoundarySets(storyId: string): Promise<CustomBoundarySet[] | null> {
	const projectId = await storyQueries.getStoryProjectId(storyId);
	return projectId ? projectQueries.getCustomBoundaries(projectId) : null;
}

async function toStoryMapBoundary(key: string, customSets: CustomBoundarySet[]): Promise<StoryMapBoundary | null> {
	const boundary = await loadBoundarySet(key, customSets);
	return boundary && { geojson: boundary.geojson, joinProperties: boundary.joinProps ?? [] };
}
