import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { TESTS_FOLDER } from '@nao/shared/test-paths';
import { Effect } from 'effect';

import { getContextToolCalls } from '../queries/context-file-reads.queries';
import {
	buildContextGraph,
	type ContextGraph,
	isTableFolderFile,
	TABLE_DESCRIPTION_FILES,
} from '../utils/context-graph';
import { type ContextNodeUsage, countContextGraphUsage, withQueriedTables } from '../utils/context-graph-usage';
import { fromPromise, repeatInBackground, runInBackground } from '../utils/effect-runtime';
import { logger } from '../utils/logger';
import { isIgnoredByNaoignore, shouldExcludeEntry } from '../utils/tools';

export interface ContextGraphState {
	status: 'building' | 'ready' | 'failed';
	graph: ContextGraph | null;
	builtAt: Date | null;
	usageWindowDays: number;
	error: string | null;
	/** The graph shown lacks the dbt models yet, which are added once read. */
	addingDbtModels: boolean;
}

interface ContextFileStat {
	file: string;
	size: number;
	mtimeMs: number;
}

interface WatchedGraph {
	projectFolder: string;
	requestedAt: number;
	signature: string | null;
	graph: ContextGraph | null;
	builtAt: Date | null;
	addingDbtModels: boolean;
	usage: Map<string, ContextNodeUsage> | null;
	usageCountedAt: number;
	refreshing: Promise<void> | null;
	error: string | null;
}

const REFRESH_EVERY_MS = 30_000;
const USAGE_REFRESH_MS = 5 * 60_000;
const WATCH_AFTER_REQUEST_MS = 30 * 60_000;
const USAGE_WINDOW_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_READ_BYTES = 1024 * 1024;
const CONTEXT_IO_CONCURRENCY = 16;
const TEXT_EXTENSIONS = new Set(['.md', '.yml', '.yaml', '.sql', '.json', '.py', '.txt']);
/** The explorer lists the tests even though `.naoignore` hides them from the agent, so the graph does too. */
const EXPLORER_NAOIGNORE_OPTIONS = { naoignoreExemptFolders: [TESTS_FOLDER] };

const watchedGraphs = new Map<string, WatchedGraph>();
let stopRefreshLoop: (() => Promise<void>) | null = null;

/**
 * The graph of how a project's context files and tables name each other, with how often the agent touched each
 * one. It is built in the background and kept while people look at it: a loop hashes the folder listing and rebuilds
 * the graph only when a file was added, removed or changed.
 */
export function getContextGraph(projectId: string, projectFolder: string, now = Date.now()): ContextGraphState {
	const watched = watchProject(projectId, projectFolder, now);
	if (!watched.graph && !watched.refreshing) {
		runInBackground(Effect.promise(() => refreshContextGraph(projectId, watched, now)));
	}
	return toState(watched);
}

/** The graph once built, for the agent, which waits for the first build rather than hearing it is building. */
export async function loadContextGraph(
	projectId: string,
	projectFolder: string,
	now = Date.now(),
): Promise<ContextGraphState> {
	const watched = watchProject(projectId, projectFolder, now);
	if (!watched.graph) {
		await refreshContextGraph(projectId, watched, now);
	}
	return toState(watched);
}

/** Refreshes the graphs looked at lately and forgets the others. */
export async function refreshWatchedContextGraphs(now = Date.now()): Promise<void> {
	for (const [projectId, watched] of watchedGraphs) {
		if (now - watched.requestedAt > WATCH_AFTER_REQUEST_MS) {
			watchedGraphs.delete(projectId);
			continue;
		}
		await refreshContextGraph(projectId, watched, now);
	}
}

export async function stopContextGraphRefresh(): Promise<void> {
	await stopRefreshLoop?.();
	stopRefreshLoop = null;
	watchedGraphs.clear();
}

/** Hashes the path, size and modification time of every file, which changes whenever the context does. */
export function hashContextListing(files: ContextFileStat[]): string {
	const hash = createHash('sha256');
	for (const { file, size, mtimeMs } of [...files].sort((left, right) => left.file.localeCompare(right.file))) {
		hash.update(`${file}\0${size}\0${mtimeMs}\n`);
	}
	return hash.digest('hex');
}

function watchProject(projectId: string, projectFolder: string, now: number): WatchedGraph {
	stopRefreshLoop ??= repeatInBackground(
		'Context graph refresh',
		fromPromise(() => refreshWatchedContextGraphs()),
		REFRESH_EVERY_MS,
	);
	const existing = watchedGraphs.get(projectId);
	if (existing && existing.projectFolder === projectFolder) {
		existing.requestedAt = now;
		return existing;
	}
	const watched: WatchedGraph = {
		projectFolder,
		requestedAt: now,
		signature: null,
		graph: null,
		builtAt: null,
		addingDbtModels: false,
		usage: null,
		usageCountedAt: 0,
		refreshing: null,
		error: null,
	};
	watchedGraphs.set(projectId, watched);
	return watched;
}

/** Runs one refresh at a time per project, so the first request and the loop never build the same graph twice. */
function refreshContextGraph(projectId: string, watched: WatchedGraph, now = Date.now()): Promise<void> {
	watched.refreshing ??= rebuildIfChanged(projectId, watched, now)
		.then(() => {
			watched.error = null;
		})
		.catch((error: unknown) => {
			watched.addingDbtModels = false;
			watched.error = error instanceof Error ? error.message : String(error);
			logger.error(`Context graph refresh failed: ${watched.error}`, { source: 'system' });
		})
		.finally(() => {
			watched.refreshing = null;
		});
	return watched.refreshing;
}

/**
 * Rebuilds a changed context. The first build shows the graph without the dbt models first, since a dbt project can
 * hold thousands of them, and the graph with them replaces it once they are read.
 */
async function rebuildIfChanged(projectId: string, watched: WatchedGraph, now: number): Promise<void> {
	const files = await listContextFiles(watched.projectFolder);
	const signature = hashContextListing(files);
	if (signature !== watched.signature || !watched.graph) {
		const texts = await readTexts(watched.projectFolder, files, (file) => !isDbtModel(file));
		if (!watched.graph && files.some(({ file }) => isDbtModel(file))) {
			watched.addingDbtModels = true;
			watched.builtAt = new Date(now);
			await publishGraph(projectId, watched, buildGraphFromTexts(watched.projectFolder, files, texts), now);
		}
		const allTexts = new Map([...texts, ...(await readTexts(watched.projectFolder, files, isDbtModel))]);
		await publishGraph(projectId, watched, buildGraphFromTexts(watched.projectFolder, files, allTexts), now);
		watched.addingDbtModels = false;
		watched.signature = signature;
		watched.builtAt = new Date(now);
	} else if (now - watched.usageCountedAt > USAGE_REFRESH_MS) {
		await publishGraph(projectId, watched, watched.graph, now);
	}
}

/** Counts the usage before showing the graph, so its nodes never show untouched in between. */
async function publishGraph(projectId: string, watched: WatchedGraph, graph: ContextGraph, now: number): Promise<void> {
	const calls = await getContextToolCalls(projectId, new Date(now - USAGE_WINDOW_DAYS * DAY_MS));
	watched.usage = countContextGraphUsage(graph, calls);
	watched.usageCountedAt = now;
	watched.graph = graph;
}

async function readTexts(
	projectFolder: string,
	files: ContextFileStat[],
	isWanted: (file: string) => boolean,
): Promise<Map<string, string>> {
	const wantedFiles = files.filter(({ file, size }) => isWanted(file) && isReadForGraph(file, size));
	const entries = await mapWithConcurrency(wantedFiles, CONTEXT_IO_CONCURRENCY, async ({ file }) => {
		const content = await fs.readFile(path.join(projectFolder, file), 'utf-8');
		return [file, content] as const;
	});
	return new Map(entries);
}

function buildGraphFromTexts(
	projectFolder: string,
	files: ContextFileStat[],
	texts: Map<string, string>,
): ContextGraph {
	return buildContextGraph({
		files: files.map(({ file }) => file),
		texts,
		hiddenFromAgent: new Set(
			files.map(({ file }) => file).filter((file) => isIgnoredByNaoignore(file, projectFolder)),
		),
	});
}

/** The builder reads every `.sql` file it is given as a dbt model. */
function isDbtModel(file: string): boolean {
	return file.endsWith('.sql');
}

function isReadForGraph(file: string, size: number): boolean {
	return (
		size <= MAX_READ_BYTES &&
		TEXT_EXTENSIONS.has(path.extname(file)) &&
		(!isTableFolderFile(file) || TABLE_DESCRIPTION_FILES.has(path.basename(file)))
	);
}

/** Lists the files the Context Explorer shows, with what the change hash needs. */
async function listContextFiles(projectFolder: string, folder = ''): Promise<ContextFileStat[]> {
	const entries = await fs.readdir(path.join(projectFolder, folder), { withFileTypes: true });
	const subDirs: string[] = [];
	const filePaths: string[] = [];
	for (const entry of entries) {
		if (shouldExcludeEntry(entry.name, folder, projectFolder, EXPLORER_NAOIGNORE_OPTIONS)) {
			continue;
		}
		const file = folder ? `${folder}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			subDirs.push(file);
		} else if (entry.isFile()) {
			filePaths.push(file);
		}
	}
	const [fileStats, nestedFiles] = await Promise.all([
		mapWithConcurrency(filePaths, CONTEXT_IO_CONCURRENCY, async (file) => {
			const stats = await fs.stat(path.join(projectFolder, file));
			return { file, size: stats.size, mtimeMs: stats.mtimeMs };
		}),
		mapWithConcurrency(subDirs, CONTEXT_IO_CONCURRENCY, (subDir) => listContextFiles(projectFolder, subDir)),
	]);
	return [...fileStats, ...nestedFiles.flat()];
}

async function mapWithConcurrency<T, R>(
	items: readonly T[],
	concurrency: number,
	worker: (item: T) => Promise<R>,
): Promise<R[]> {
	if (items.length === 0) {
		return [];
	}
	const results = new Array<R>(items.length);
	let nextIndex = 0;
	const workerCount = Math.min(concurrency, items.length);
	await Promise.all(
		Array.from({ length: workerCount }, async () => {
			while (nextIndex < items.length) {
				const index = nextIndex;
				nextIndex += 1;
				results[index] = await worker(items[index]);
			}
		}),
	);
	return results;
}

function toState(watched: WatchedGraph): ContextGraphState {
	const { usage } = watched;
	const graph = watched.graph && usage ? withQueriedTables(watched.graph, usage) : watched.graph;
	return {
		status: graph ? 'ready' : watched.error ? 'failed' : 'building',
		graph: graph && {
			nodes: graph.nodes.map((node) => ({ ...node, usage: usage?.get(node.id) })),
			edges: graph.edges,
		},
		builtAt: watched.builtAt,
		usageWindowDays: USAGE_WINDOW_DAYS,
		addingDbtModels: watched.addingDbtModels,
		error: watched.error,
	};
}
