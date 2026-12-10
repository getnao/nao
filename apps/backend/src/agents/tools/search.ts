import { searchFiles } from '@nao/shared/tools';
import fsSync from 'fs';
import fs from 'fs/promises';
import { glob } from 'glob';
import { minimatch } from 'minimatch';
import path from 'path';

import { renderToModelOutput, SearchOutput } from '../../components/tool-outputs';
import { isDocsProjectPath, isProjectContextPathAllowed } from '../../services/project-context-path-access.service';
import { isStorageEnabled, relativePathFromKey } from '../../services/storage';
import { findUserFiles } from '../../services/storage/user-files';
import { findStoryLibraryFiles } from '../../services/story-library';
import { findStoryMountFiles, isCustomStoriesEnabled } from '../../services/story-mount';
import type { ToolContext } from '../../types/tools';
import { isStoryLibraryPattern, storyIdOfLibraryPattern } from '../../utils/story-library';
import { STORIES_MOUNT, storyIdOfMountPattern } from '../../utils/story-mount';
import {
	isWithinProjectFolderWithPatterns,
	loadNaoignorePatterns,
	resolveCanonicalProjectPath,
	shouldExcludeEntryWithPatterns,
	STORAGE_MOUNT,
	toStorageScope,
	toStorageVirtualPath,
	toVirtualPath,
} from '../../utils/tools';
import { createTool } from '../../utils/tools';

export default createTool<searchFiles.Input, searchFiles.Output>({
	description:
		'Search for files matching a glob pattern within the project. Patterns are relative to the project root, e.g. `docs/**/*.md`.',
	inputSchema: searchFiles.InputSchema,
	outputSchema: searchFiles.OutputSchema,
	execute: async ({ pattern: requestedPattern }, context) => {
		const pattern = toProjectRelativePattern(requestedPattern);
		// Sanitize pattern to prevent escaping the tree
		if (path.isAbsolute(pattern)) {
			throw new Error(`Access denied: absolute paths are not allowed in file patterns`);
		}
		if (pattern.includes('..')) {
			throw new Error(`Access denied: '..' is not allowed in file patterns`);
		}

		// Make pattern recursive if not already
		const recursivePattern = pattern.startsWith('**/') ? pattern : `**/${pattern}`;

		const [projectFiles, storageFiles, storyFiles, libraryFiles] = await Promise.all([
			searchProjectFolder(recursivePattern, context),
			searchStorage(recursivePattern, context),
			searchStories(recursivePattern, context),
			searchStoryLibrary(pattern, recursivePattern, context),
		]);

		return { _version: '1' as const, files: [...projectFiles, ...storageFiles, ...storyFiles, ...libraryFiles] };
	},

	toModelOutput: ({ output }) => renderToModelOutput(SearchOutput({ output }), output),
});

/** Tool paths are shown rooted at `/`, so a leading slash means the project root rather than the filesystem root. */
const toProjectRelativePattern = (pattern: string): string => {
	return pattern.replace(/^\/+/, '');
};

/** Like grep, the library is only searched when the pattern targets it. */
const searchStoryLibrary = (
	pattern: string,
	recursivePattern: string,
	context: ToolContext,
): Promise<searchFiles.File[]> => {
	if (!isStoryLibraryPattern(pattern)) {
		return Promise.resolve([]);
	}
	return findStoryLibraryFiles(
		context,
		(libraryRelativePath) => minimatch(libraryRelativePath, recursivePattern, { dot: true }),
		storyIdOfLibraryPattern(pattern),
	);
};

const searchStories = (recursivePattern: string, context: ToolContext): Promise<searchFiles.File[]> => {
	if (!isCustomStoriesEnabled()) {
		return Promise.resolve([]);
	}
	return findStoryMountFiles(
		context,
		(mountRelativePath) => minimatch(mountRelativePath, recursivePattern, { dot: true }),
		storyIdOfMountPattern(recursivePattern, STORIES_MOUNT),
	);
};

const searchStorage = async (recursivePattern: string, context: ToolContext): Promise<searchFiles.File[]> => {
	if (!isStorageEnabled()) {
		return [];
	}

	const scope = toStorageScope(context);
	const objects = await findUserFiles(scope, (relativePath) =>
		minimatch(`${STORAGE_MOUNT}/${relativePath}`, recursivePattern, { dot: true }),
	);

	return objects.map((object) => {
		const virtualPath = toStorageVirtualPath(relativePathFromKey(scope, object.key));
		return {
			path: virtualPath,
			dir: path.dirname(virtualPath),
			size: object.size.toString(),
		};
	});
};

const searchProjectFolder = async (recursivePattern: string, context: ToolContext): Promise<searchFiles.File[]> => {
	const projectFolder = context.projectFolder;
	const naoignorePatterns = loadNaoignorePatterns(projectFolder);
	const ignorePatterns = naoignorePatterns.flatMap((ignorePattern) => {
		const cleanPattern = ignorePattern.endsWith('/') ? ignorePattern.slice(0, -1) : ignorePattern;
		return [`**/${cleanPattern}`, `**/${cleanPattern}/**`];
	});

	const matchedPaths = await glob(recursivePattern, {
		absolute: true,
		cwd: projectFolder,
		ignore: ignorePatterns,
	});

	if (matchedPaths.length === 0) {
		return [];
	}

	const normalizedProjectFolder = path.resolve(projectFolder);
	const canonicalProjectRoot = fsSync.realpathSync.native(normalizedProjectFolder);
	const canonicalDirCache = new Map<string, { virtualDir: string; relativeDir: string } | null>();

	const resolveParentDir = (dirPath: string): { virtualDir: string; relativeDir: string } | null => {
		const cached = canonicalDirCache.get(dirPath);
		if (cached !== undefined) {
			return cached;
		}
		try {
			if (!isWithinProjectFolderWithPatterns(dirPath, normalizedProjectFolder, naoignorePatterns)) {
				canonicalDirCache.set(dirPath, null);
				return null;
			}
			const realDir = fsSync.realpathSync.native(dirPath);
			if (!isWithinProjectFolderWithPatterns(realDir, canonicalProjectRoot, naoignorePatterns)) {
				canonicalDirCache.set(dirPath, null);
				return null;
			}
			const relativeDir = path.relative(canonicalProjectRoot, realDir).replaceAll(path.sep, '/');
			const resolved = { virtualDir: relativeDir ? `/${relativeDir}` : '/', relativeDir };
			canonicalDirCache.set(dirPath, resolved);
			return resolved;
		} catch {
			canonicalDirCache.set(dirPath, null);
			return null;
		}
	};

	const files = await Promise.all(
		matchedPaths.map(async (matchedPath): Promise<searchFiles.File | null> => {
			try {
				const resolvedPath = path.resolve(matchedPath);
				const lstat = await fs.lstat(resolvedPath);

				if (lstat.isSymbolicLink() || resolvedPath === normalizedProjectFolder) {
					const virtualPath = toVirtualPath(resolvedPath, projectFolder);
					if (isDocsProjectPath(virtualPath) && lstat.isSymbolicLink()) {
						return null;
					}
					const canonical = resolveCanonicalProjectPath(virtualPath, projectFolder);
					const stats = await fs.stat(canonical.realPath);
					if (
						!isProjectContextPathAllowed(
							context,
							virtualPath,
							canonical.virtualPath,
							stats.isDirectory() ? 'directory' : 'file',
						)
					) {
						return null;
					}
					return {
						path: virtualPath,
						dir: path.dirname(virtualPath),
						size: stats.size.toString(),
					};
				}

				const parentDir = resolveParentDir(path.dirname(resolvedPath));
				if (!parentDir) {
					return null;
				}
				const baseName = path.basename(resolvedPath);
				const requestedRel = path.relative(normalizedProjectFolder, resolvedPath).replaceAll(path.sep, '/');
				const requestedParentRel = path.posix.dirname(requestedRel);
				const requestedParent = requestedParentRel === '.' ? '' : requestedParentRel;
				if (
					shouldExcludeEntryWithPatterns(baseName, parentDir.relativeDir, naoignorePatterns) ||
					(requestedParent !== parentDir.relativeDir &&
						shouldExcludeEntryWithPatterns(baseName, requestedParent, naoignorePatterns))
				) {
					return null;
				}

				const virtualPath = `/${requestedRel}`;
				const canonicalVirtualPath = path.posix.join(parentDir.virtualDir, baseName);
				if (
					!isProjectContextPathAllowed(
						context,
						virtualPath,
						canonicalVirtualPath,
						lstat.isDirectory() ? 'directory' : 'file',
					)
				) {
					return null;
				}
				return {
					path: virtualPath,
					dir: path.dirname(virtualPath),
					size: lstat.size.toString(),
				};
			} catch {
				return null;
			}
		}),
	);
	return files.filter((file): file is searchFiles.File => file !== null);
};
