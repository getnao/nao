import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

import { capitalizeWords, type ChartPluginManifestEntry } from '@nao/shared';
import { isBuiltinChartType } from '@nao/shared/chart-types';
import { z } from 'zod';

import * as projectQueries from '../queries/project.queries';
import * as storyQueries from '../queries/story.queries';

const PLUGIN_FILE_PATTERN = /^([a-z][a-z0-9_-]*)\.(js|mjs)$/;
const CHART_PLUGIN_CACHE_MAX_ENTRIES = 64;
const MetadataSchema = z.object({
	name: z.string().trim().min(1).max(80).optional(),
	description: z.string().trim().max(500).optional(),
});

interface DiscoveredChartPlugin {
	entry: ChartPluginManifestEntry;
	source: string;
}

interface ChartPluginCacheEntry {
	chartsFolder: string;
	dirSignature: string;
	fileSignatures: Array<{ path: string; signature: string }>;
	plugins: DiscoveredChartPlugin[];
}

const chartPluginCache = new Map<string, ChartPluginCacheEntry>();

export function listChartPlugins(projectFolder: string): ChartPluginManifestEntry[] {
	return discoverChartPlugins(projectFolder).map((plugin) => plugin.entry);
}

export function readChartPlugin(projectFolder: string, type: string): DiscoveredChartPlugin | null {
	return discoverChartPlugins(projectFolder).find((plugin) => plugin.entry.type === type) ?? null;
}

export function hasChartPlugin(projectFolder: string, type: string): boolean {
	return readChartPlugin(projectFolder, type) !== null;
}

/** A story draws with its own project's plugins, whichever project its viewer has selected. */
export async function readStoryChartPluginSources(storyId: string): Promise<Record<string, string>> {
	const projectFolder = await findStoryProjectFolder(storyId);
	const plugins = projectFolder ? discoverChartPlugins(projectFolder) : [];
	return Object.fromEntries(plugins.map((plugin) => [plugin.entry.type, plugin.source]));
}

export async function readCustomStoryChartPluginSources(
	chatId: string,
	storySlug: string,
): Promise<Record<string, string>> {
	const story = await storyQueries.getStoryByChatAndSlug(chatId, storySlug);
	return story ? readStoryChartPluginSources(story.id) : {};
}

export async function listStoryChartPlugins(storyId: string): Promise<ChartPluginManifestEntry[]> {
	const projectFolder = await findStoryProjectFolder(storyId);
	return projectFolder ? listChartPlugins(projectFolder) : [];
}

async function findStoryProjectFolder(storyId: string): Promise<string | null> {
	const projectId = await storyQueries.getStoryProjectId(storyId);
	const project = projectId ? await projectQueries.getProjectById(projectId) : null;
	return project?.path ?? null;
}

function discoverChartPlugins(projectFolder: string): DiscoveredChartPlugin[] {
	const chartsFolder = resolveChartsFolder(projectFolder);
	if (!chartsFolder) {
		chartPluginCache.delete(projectFolder);
		return [];
	}

	const dirSignature = getStatSignature(chartsFolder);
	const cached = chartPluginCache.get(projectFolder);
	if (
		cached &&
		cached.chartsFolder === chartsFolder &&
		cached.dirSignature === dirSignature &&
		cached.fileSignatures.every((file) => getStatSignature(file.path) === file.signature)
	) {
		chartPluginCache.delete(projectFolder);
		chartPluginCache.set(projectFolder, cached);
		return cached.plugins;
	}

	const filesByType = new Map<string, string>();
	const duplicateTypes = new Set<string>();

	for (const entry of readdirSync(chartsFolder, { withFileTypes: true }).sort((a, b) =>
		a.name.localeCompare(b.name),
	)) {
		const match = entry.isFile() ? entry.name.match(PLUGIN_FILE_PATTERN) : null;
		const type = match?.[1];
		if (!type || type === 'table' || isBuiltinChartType(type)) {
			continue;
		}
		if (filesByType.has(type)) {
			duplicateTypes.add(type);
			continue;
		}
		filesByType.set(type, entry.name);
	}

	const fileSignatures: Array<{ path: string; signature: string }> = [];
	const plugins = [...filesByType.entries()]
		.filter(([type]) => !duplicateTypes.has(type))
		.flatMap(([type, fileName]) => {
			const pluginPath = join(chartsFolder, fileName);
			const metadataPath = join(chartsFolder, `${type}.json`);
			fileSignatures.push(
				{ path: pluginPath, signature: getStatSignature(pluginPath) },
				{ path: metadataPath, signature: getStatSignature(metadataPath) },
			);
			const source = readContainedFile(chartsFolder, pluginPath);
			if (source === null) {
				return [];
			}
			const metadataSource = readContainedFile(chartsFolder, metadataPath);
			const metadata = parseMetadata(metadataSource);
			const version = createHash('sha256')
				.update(source)
				.update('\0')
				.update(metadataSource ?? '')
				.digest('hex')
				.slice(0, 16);

			return [
				{
					entry: {
						type,
						name: metadata.name ?? titleize(type),
						description: metadata.description ?? '',
						version,
					},
					source,
				},
			];
		});

	chartPluginCache.delete(projectFolder);
	if (chartPluginCache.size >= CHART_PLUGIN_CACHE_MAX_ENTRIES) {
		chartPluginCache.delete(chartPluginCache.keys().next().value ?? projectFolder);
	}
	chartPluginCache.set(projectFolder, { chartsFolder, dirSignature, fileSignatures, plugins });
	return plugins;
}

function getStatSignature(filePath: string): string {
	try {
		const stats = lstatSync(filePath);
		return `${stats.ino}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.size}:${stats.isSymbolicLink() ? 1 : 0}`;
	} catch {
		return 'missing';
	}
}

function resolveChartsFolder(projectFolder: string): string | null {
	try {
		const projectRoot = realpathSync(projectFolder);
		const candidate = join(projectRoot, 'agent', 'charts');
		if (!existsSync(candidate)) {
			return null;
		}
		const stats = lstatSync(candidate);
		if (!stats.isDirectory() || stats.isSymbolicLink()) {
			return null;
		}
		const chartsFolder = realpathSync(candidate);
		return isContainedBy(projectRoot, chartsFolder) ? chartsFolder : null;
	} catch {
		return null;
	}
}

function readContainedFile(folder: string, filePath: string): string | null {
	try {
		if (!existsSync(filePath)) {
			return null;
		}
		const stats = lstatSync(filePath);
		if (!stats.isFile() || stats.isSymbolicLink()) {
			return null;
		}
		const canonicalPath = realpathSync(filePath);
		if (!isContainedBy(folder, canonicalPath)) {
			return null;
		}
		return readFileSync(canonicalPath, 'utf8');
	} catch {
		return null;
	}
}

function isContainedBy(folder: string, target: string): boolean {
	const pathFromFolder = relative(folder, target);
	return pathFromFolder !== '' && !pathFromFolder.startsWith('..') && !isAbsolute(pathFromFolder);
}

function parseMetadata(source: string | null): z.infer<typeof MetadataSchema> {
	if (!source) {
		return {};
	}
	try {
		return MetadataSchema.parse(JSON.parse(source));
	} catch {
		return {};
	}
}

function titleize(type: string): string {
	return capitalizeWords(type.replace(/[-_]+/g, ' '));
}
