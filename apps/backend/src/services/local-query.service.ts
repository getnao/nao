import { lstat, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { fileExtension } from '@nao/shared/attachments';
import type { executeSql } from '@nao/shared/tools';
import { minimatch } from 'minimatch';

import type { ChatlessToolContext, QueryResult, ToolContext } from '../types/tools';
import {
	filePathAccessIn,
	isProjectFileLiteral,
	referencedQueryIds,
	rewriteFileLiterals,
	storagePathsIn,
} from '../utils/sql-file-paths';
import {
	isStoragePath,
	resolveCanonicalProjectPath,
	shouldExcludeEntry,
	STORAGE_MOUNT,
	toStorageRelativePath,
	toStorageScope,
	toStorageVirtualPath,
} from '../utils/tools';
import { runLocalQuery } from './duckdb.service';
import { isProjectContextPathAllowed } from './project-context-path-access.service';
import { getQueryResult } from './query-result.service';
import { isStorageEnabled, relativePathFromKey, STORAGE_DISABLED_MESSAGE } from './storage';
import { openStorageFiles } from './storage/file-access';
import { assertWithinStorageSizeLimit, writeUserFileFromDisk } from './storage/user-files';

export interface LocalQueryOutcome {
	result: QueryResult;
	/** Where the result was kept, when the caller asked for it to be saved. */
	savedFile?: { path: string; size: number };
}

/**
 * Runs a query against nao's own DuckDB rather than a warehouse: files by path, earlier query
 * results by id, and joins across the two.
 *
 * Two translations happen before DuckDB sees anything. Virtual paths, under `/home` or relative to
 * the project folder, become the real paths the files live at, and every `query_…` the SQL
 * mentions is materialised as a table. DuckDB is then confined to authorized project files and
 * the scoped directories those translations produced.
 */
export async function runQueryOnLocalFiles(
	sql: string,
	context: ToolContext | ChatlessToolContext,
	saveTo?: executeSql.SaveTo,
): Promise<LocalQueryOutcome> {
	const destination = saveTo ? resolveDestination(saveTo) : null;
	const projectFiles = await openProjectFilesFor(sql, context);
	const access = await openStorageFilesFor(sql, context);
	const staging = destination ? await stageOutputFile(destination) : null;

	try {
		const result = await runLocalQuery({
			sql: rewriteFileLiterals(sql, access.realPathOf, projectFiles.realPathsOf).sql,
			queryResults: await collectReferencedResults(sql, context),
			allowedPaths: projectFiles.allowedPaths,
			allowedDirectories: [...access.directories, ...(staging ? [staging.directory] : [])],
			...(staging && { output: { filePath: staging.filePath, format: staging.format } }),
		});

		return { result, ...(staging && { savedFile: await keepOutputFile(staging, context) }) };
	} finally {
		await access.release();
		await staging?.release();
	}
}

interface ProjectFiles {
	allowedPaths: string[];
	/** The real files a path in the query stands for: one, or every match of a glob. */
	realPathsOf: (projectPath: string, isWholePath: boolean) => string[];
}

/**
 * Finds the project files the query may open, and where the paths it names lead. A path that is
 * only part of a computed one cannot be checked here, so it is translated and left to DuckDB's
 * allowlist.
 */
async function openProjectFilesFor(sql: string, context: ToolContext | ChatlessToolContext): Promise<ProjectFiles> {
	const { paths, hasUnknownPath } = filePathAccessIn(sql);
	const realPaths = paths
		.filter(isProjectFileLiteral)
		.map((projectPath) => toRealProjectPath(projectPath, context.projectFolder));
	const allowedPaths =
		hasUnknownPath || realPaths.some(hasGlob)
			? await collectAllProjectFiles(context)
			: await collectExactProjectFiles(realPaths, context);

	return {
		allowedPaths,
		realPathsOf: (projectPath, isWholePath) => {
			const realPath = toRealProjectPath(projectPath, context.projectFolder);
			if (!isWholePath) {
				return [realPath];
			}

			const matches = allowedPaths.filter((allowedPath) => matchesPath(allowedPath, realPath, context));
			if (matches.length === 0) {
				throw new Error(
					`Cannot read '${projectPath}': no such file in the project folder, or it is not accessible. Use the path the list tool shows, e.g. '/data/sales.csv'.`,
				);
			}
			return matches.sort();
		},
	};
}

/** Project paths are rooted at the project folder, as the file tools show them; a real path inside it is kept. */
function toRealProjectPath(projectPath: string, projectFolder: string): string {
	const root = path.resolve(projectFolder);
	const isRealPath = projectPath === root || projectPath.startsWith(root + path.sep);
	return isRealPath ? projectPath : path.join(root, projectPath);
}

function matchesPath(
	allowedPath: string,
	requestedPath: string,
	{ projectFolder }: ToolContext | ChatlessToolContext,
): boolean {
	const [candidate, requested] = [allowedPath, requestedPath].map((filePath) =>
		path.relative(projectFolder, filePath).replaceAll(path.sep, '/'),
	);
	return hasGlob(requested!)
		? minimatch(candidate!, requested!, { nonegate: true, nocomment: true })
		: candidate === requested;
}

async function collectAllProjectFiles(context: ToolContext | ChatlessToolContext): Promise<string[]> {
	const allowedPaths = new Set<string>();
	const visitedDirectories = new Set<string>();

	try {
		const root = resolveCanonicalProjectPath('/', context.projectFolder);
		await walkAllowedProjectDirectory(root.realPath, '', context, allowedPaths, visitedDirectories);
	} catch (error) {
		if (!isSkippableFilesystemError(error)) {
			throw error;
		}
	}
	return [...allowedPaths];
}

async function collectExactProjectFiles(
	projectPaths: string[],
	context: ToolContext | ChatlessToolContext,
): Promise<string[]> {
	if (projectPaths.length === 0) {
		return [];
	}

	const allowedPaths = new Set<string>();
	const projectFolder = path.resolve(context.projectFolder);

	for (const requestedPath of projectPaths) {
		const filePath = path.resolve(requestedPath);
		const relativePath = path.relative(projectFolder, filePath);
		if (relativePath.startsWith(`..${path.sep}`) || relativePath === '..' || path.isAbsolute(relativePath)) {
			continue;
		}

		const virtualPath = `/${relativePath.replaceAll(path.sep, '/')}`;
		const relativeDirectory = path.posix.dirname(relativePath.replaceAll(path.sep, '/'));
		try {
			const entry = await lstat(filePath);
			const canonical = resolveCanonicalProjectPath(virtualPath, context.projectFolder);
			if (
				!entry.isFile() ||
				entry.isSymbolicLink() ||
				canonical.virtualPath !== virtualPath ||
				shouldExcludeEntry(
					path.basename(filePath),
					relativeDirectory === '.' ? '' : relativeDirectory,
					context.projectFolder,
				) ||
				!isProjectContextPathAllowed(context, virtualPath, canonical.virtualPath, 'file')
			) {
				continue;
			}
			allowedPaths.add(canonical.realPath);
			allowedPaths.add(filePath);
		} catch (error) {
			if (!isSkippableFilesystemError(error)) {
				throw error;
			}
		}
	}

	return [...allowedPaths];
}

async function walkAllowedProjectDirectory(
	directory: string,
	relativeDirectory: string,
	context: ToolContext | ChatlessToolContext,
	allowedPaths: Set<string>,
	visitedDirectories: Set<string>,
): Promise<void> {
	if (visitedDirectories.has(directory)) {
		return;
	}
	visitedDirectories.add(directory);

	let entries;
	try {
		entries = await readdir(directory, { withFileTypes: true });
	} catch (error) {
		if (isSkippableFilesystemError(error)) {
			return;
		}
		throw error;
	}

	for (const entry of entries) {
		if (shouldExcludeEntry(entry.name, relativeDirectory, context.projectFolder) || entry.isSymbolicLink()) {
			continue;
		}

		const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
		const virtualPath = `/${relativePath}`;
		let canonical;
		try {
			canonical = resolveCanonicalProjectPath(virtualPath, context.projectFolder);
		} catch (error) {
			if (isSkippableFilesystemError(error)) {
				continue;
			}
			throw error;
		}

		if (entry.isDirectory()) {
			if (isProjectContextPathAllowed(context, virtualPath, canonical.virtualPath, 'directory')) {
				await walkAllowedProjectDirectory(
					canonical.realPath,
					relativePath,
					context,
					allowedPaths,
					visitedDirectories,
				);
			}
			continue;
		}

		if (entry.isFile() && isProjectContextPathAllowed(context, virtualPath, canonical.virtualPath, 'file')) {
			allowedPaths.add(canonical.realPath);
			allowedPaths.add(path.resolve(context.projectFolder, relativePath));
		}
	}
}

function hasGlob(filePath: string): boolean {
	return /[*?[\]{}]/.test(filePath);
}

function isSkippableFilesystemError(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException | null)?.code;
	return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM' || code === 'ESTALE';
}

interface Destination {
	/** Path inside the user's storage space. */
	relativePath: string;
	format: executeSql.SaveFormat;
}

interface StagedOutput extends Destination {
	/** A directory only this query can see, which DuckDB is allowed to write into. */
	directory: string;
	filePath: string;
	release: () => Promise<void>;
}

/**
 * Checks where the result is meant to end up before the query runs, so a destination the agent
 * cannot use is reported instead of being discovered once the rows are already computed.
 */
function resolveDestination({ path, format }: executeSql.SaveTo): Destination {
	if (!isStorageEnabled()) {
		throw new Error(STORAGE_DISABLED_MESSAGE);
	}

	if (!isStoragePath(path)) {
		throw new Error(`Cannot save to '${path}': results can only be kept under /${STORAGE_MOUNT}.`);
	}

	const relativePath = toStorageRelativePath(path);
	if (relativePath === '') {
		throw new Error(`save_to needs the path of a file, not the /${STORAGE_MOUNT} root.`);
	}

	if (fileExtension(relativePath) !== format) {
		throw new Error(`A ${format} result has to be saved to a .${format} file, so '${path}' cannot be its name.`);
	}

	return { relativePath, format };
}

/**
 * DuckDB writes into a directory only this query can see, never straight into the user's space:
 * the `s3` backend has no filesystem to write to, and the size limit is only enforceable on a
 * file that is not yet in storage.
 */
async function stageOutputFile(destination: Destination): Promise<StagedOutput> {
	const directory = await mkdtemp(path.join(tmpdir(), 'nao-local-query-out-'));

	return {
		...destination,
		directory,
		filePath: path.join(directory, `result.${destination.format}`),
		release: () => rm(directory, { recursive: true, force: true }),
	};
}

/** Checks the size against the file rather than its bytes, so an oversized result is never read in. */
async function keepOutputFile(
	{ filePath, relativePath }: StagedOutput,
	context: ToolContext | ChatlessToolContext,
): Promise<{ path: string; size: number }> {
	assertWithinStorageSizeLimit(relativePath, (await stat(filePath)).size);

	const scope = toStorageScope(context);
	const object = await writeUserFileFromDisk(scope, relativePath, filePath);

	return { path: toStorageVirtualPath(relativePathFromKey(scope, object.key)), size: object.size };
}

/**
 * Opens the `/home` files the query names, and reports the directories that has to make
 * reachable. A query touching no saved file needs no storage at all, so it keeps working on
 * instances where storage is switched off.
 */
async function openStorageFilesFor(
	sql: string,
	context: ToolContext | ChatlessToolContext,
): Promise<{ realPathOf: (relativePath: string) => string; directories: string[]; release: () => Promise<void> }> {
	const storagePaths = storagePathsIn(sql);

	if (storagePaths.length === 0) {
		return { realPathOf: (relativePath) => relativePath, directories: [], release: async () => {} };
	}

	const access = await openStorageFiles(toStorageScope(context), storagePaths);
	return { realPathOf: access.realPathOf, directories: [access.directory], release: access.release };
}

async function collectReferencedResults(
	sql: string,
	context: ToolContext | ChatlessToolContext,
): Promise<Map<string, QueryResult>> {
	const results = new Map<string, QueryResult>();

	for (const queryId of referencedQueryIds(sql)) {
		const result = await getQueryResult(context, queryId);
		if (result) {
			results.set(queryId, result);
		}
	}

	return results;
}
