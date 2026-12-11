import { asSchema, type JSONSchema7, Tool, tool, type ToolCallOptions } from 'ai';
import fs from 'fs';
import { Minimatch } from 'minimatch';
import path from 'path';

import type { StorageScope } from '../services/storage';
import { McpToolContext, ToolContext } from '../types/tools';
import { PathEscapeError } from './security-errors';
import { isStoryLibraryPath, STORY_LIBRARY_MOUNT } from './story-library';
import { isStoriesPath, STORIES_MOUNT } from './story-mount';

const MCP_TOOL_SEPARATOR = '__';

/**
 * Top-level folder of the virtual tree holding the user's permanent storage.
 * The name is reserved: a project folder called `home` is never exposed, so a
 * path under it always means permanent storage.
 */
export const STORAGE_MOUNT = 'home';

/** Shorthand the model is likely to reach for, accepted on input but never emitted. */
const STORAGE_MOUNT_ALIAS = '~';

/**
 * Creates a tool with a typed execution `context`. An async-generator `execute` streams
 * preliminary outputs to the client (progress), its last yield being the final output.
 */
export const createTool = <TInput, TOutput>(
	opts: Omit<Tool<TInput, TOutput>, 'execute'> & {
		execute: (
			input: TInput,
			context: ToolContext,
			options: ToolCallOptions,
		) => Promise<TOutput> | AsyncIterable<TOutput>;
	},
): Tool<TInput, TOutput> => {
	return tool<TInput, TOutput>({
		...opts,
		execute: (input, options) => {
			return opts.execute(input, options.experimental_context as ToolContext, options);
		},
	} as Tool<TInput, TOutput>);
};

/** The permanent-storage space a run may reach: the current user, in the current project. */
export const toStorageScope = (context: ToolContext | McpToolContext): StorageScope => {
	return { projectId: context.projectId, userId: context.userId };
};

/** True when a virtual path addresses permanent storage: `/home`, `~` or anything below them. */
export const isStoragePath = (virtualPath: string | undefined | null): boolean => {
	return typeof virtualPath === 'string' && storageMountOf(virtualPath) !== null;
};

/**
 * Converts a virtual path to the path inside the user's storage space.
 * An empty result addresses the storage root itself.
 */
export const toStorageRelativePath = (virtualPath: string): string => {
	const mount = storageMountOf(virtualPath);
	return mount === null ? '' : trimSlashes(trimSlashes(virtualPath).slice(mount.length));
};

/** The spelling of the mount the path uses, or null when it is not a storage path. */
const storageMountOf = (virtualPath: string): string | null => {
	const trimmed = trimSlashes(virtualPath);

	return (
		[STORAGE_MOUNT, STORAGE_MOUNT_ALIAS].find((mount) => trimmed === mount || trimmed.startsWith(`${mount}/`)) ??
		null
	);
};

/** Virtual path of a file inside permanent storage. */
export const toStorageVirtualPath = (relativePath: string): string => {
	const trimmed = trimSlashes(relativePath);
	return trimmed === '' ? `/${STORAGE_MOUNT}` : `/${STORAGE_MOUNT}/${trimmed}`;
};

/**
 * True when a virtual path lives in one of the virtual mounts (`/home`, `/stories`, `/story-library`)
 * rather than the project folder.
 */
export const isMountPath = (virtualPath: string | undefined | null): boolean => {
	return isStoragePath(virtualPath) || isStoriesPath(virtualPath) || isStoryLibraryPath(virtualPath);
};

const trimSlashes = (value: string): string => {
	return value.trim().replace(/^\/+|\/+$/g, '');
};

/**
 * Directory names that should be excluded from tool operations (list, search, read).
 */
const EXCLUDED_DIRECTORY_NAMES = ['.meta', '.git'];
const ENVIRONMENT_FILE_PATTERNS = ['.env', '.env.*'];
const ENVIRONMENT_FILE_MATCHERS = ENVIRONMENT_FILE_PATTERNS.map(
	(pattern) => new Minimatch(pattern, { dot: true, nocase: true }),
);
export const BUILT_IN_EXCLUSION_GLOBS = [...EXCLUDED_DIRECTORY_NAMES, ...ENVIRONMENT_FILE_PATTERNS].flatMap(
	(pattern) => [`!${pattern}`, `!${pattern}/**`, `!**/${pattern}`, `!**/${pattern}/**`],
);

const NAOIGNORE_STAT_TTL_MS = 1_000;

type CompiledNaoignorePattern =
	| {
			kind: 'dir';
			dirPattern: string;
			dirPrefix: string;
			dirSuffix: string;
			dirMiddle: string;
			hasSlash: boolean;
	  }
	| {
			kind: 'glob';
			matchers: [Minimatch, Minimatch, Minimatch];
	  };

type NaoignoreCacheEntry = {
	/** `mtimeMs:size` of the .naoignore file, or `null` if the file does not exist */
	signature: string | null;
	checkedAt: number;
	patterns: string[];
	compiled: CompiledNaoignorePattern[];
};

/**
 * Cache for .naoignore patterns and pre-compiled Minimatch matchers per project folder.
 * Entries are invalidated automatically when the underlying file changes.
 */
const naoignoreCache = new Map<string, NaoignoreCacheEntry>();

function compileNaoignorePatterns(patterns: string[]): CompiledNaoignorePattern[] {
	return patterns.map((pattern) => {
		if (pattern.endsWith('/')) {
			const dirPattern = pattern.slice(0, -1);
			return {
				kind: 'dir',
				dirPattern,
				dirPrefix: `${dirPattern}/`,
				dirSuffix: `/${dirPattern}`,
				dirMiddle: `/${dirPattern}/`,
				hasSlash: dirPattern.includes('/'),
			};
		}
		return {
			kind: 'glob',
			matchers: [
				new Minimatch(pattern, { matchBase: true, dot: true }),
				new Minimatch(`**/${pattern}`, { dot: true }),
				new Minimatch(`**/${pattern}/**`, { dot: true }),
			],
		};
	});
}

/**
 * Computes a cheap fingerprint of the .naoignore file used to detect changes.
 * Returns `null` when the file does not exist or cannot be stat-ed.
 */
const getNaoignoreSignature = (naoignorePath: string): string | null => {
	try {
		const stat = fs.statSync(naoignorePath);
		return `${stat.mtimeMs}:${stat.size}`;
	} catch {
		return null;
	}
};

const getNaoignoreCacheEntry = (projectFolder: string, useStatTtl: boolean): NaoignoreCacheEntry => {
	const cached = naoignoreCache.get(projectFolder);
	const now = Date.now();
	if (useStatTtl && cached && now - cached.checkedAt < NAOIGNORE_STAT_TTL_MS) {
		return cached;
	}

	const naoignorePath = path.join(projectFolder, '.naoignore');
	const signature = getNaoignoreSignature(naoignorePath);

	if (cached && cached.signature === signature) {
		cached.checkedAt = now;
		return cached;
	}

	let patterns: string[] = [];
	if (signature !== null) {
		try {
			const content = fs.readFileSync(naoignorePath, 'utf-8');
			patterns = content
				.split('\n')
				.map((line) => line.trim())
				.filter((line) => line && !line.startsWith('#'));
		} catch {
			// If we can't read the file, fall back to empty patterns
		}
	}

	const entry: NaoignoreCacheEntry = {
		signature,
		checkedAt: now,
		patterns,
		compiled: compileNaoignorePatterns(patterns),
	};
	naoignoreCache.set(projectFolder, entry);
	return entry;
};

/**
 * Loads and parses the .naoignore file from the project folder.
 * Returns an array of patterns. Results are cached per project folder and
 * invalidated when the file's mtime or size changes.
 */
export const loadNaoignorePatterns = (projectFolder: string): string[] => {
	return getNaoignoreCacheEntry(projectFolder, false).patterns;
};

/**
 * Clears the naoignore cache. Useful for testing or to force a reload.
 */
export const clearNaoignoreCache = (): void => {
	naoignoreCache.clear();
};

/**
 * Checks if a path matches any .naoignore pattern.
 * @param relativePath - Path relative to the project folder (e.g., "templates/foo.md")
 * @param projectFolder - The project folder path
 * @returns true if the path should be ignored
 */
export const isIgnoredByNaoignore = (
	relativePath: string,
	projectFolder: string,
	options: NaoignoreOptions = {},
): boolean => {
	return matchesNaoignore(relativePath, projectFolder, options, !options.bypassNaoignoreCache);
};

/** Access checks pass `useStatTtl: false` so a rule added to `.naoignore` applies to the very next read or write. */
const matchesNaoignore = (
	relativePath: string,
	projectFolder: string,
	options: NaoignoreOptions,
	useStatTtl: boolean,
): boolean => {
	// Normalize the path (remove leading slash if present)
	const normalizedPath = relativePath.startsWith('/') ? relativePath.slice(1) : relativePath;
	if (isInNaoignoreExemptFolder(normalizedPath, options)) {
		return false;
	}

	const { compiled } = getNaoignoreCacheEntry(projectFolder, useStatTtl);

	for (const entry of compiled) {
		if (entry.kind === 'dir') {
			if (
				normalizedPath === entry.dirPattern ||
				normalizedPath.startsWith(entry.dirPrefix) ||
				(!entry.hasSlash &&
					(normalizedPath.endsWith(entry.dirSuffix) || normalizedPath.includes(entry.dirMiddle)))
			) {
				return true;
			}
		} else if (
			entry.matchers[0].match(normalizedPath) ||
			entry.matchers[1].match(normalizedPath) ||
			entry.matchers[2].match(normalizedPath)
		) {
			return true;
		}
	}

	return false;
};

const isInNaoignoreExemptFolder = (normalizedPath: string, options: NaoignoreOptions): boolean => {
	return (options.naoignoreExemptFolders ?? []).some(
		(folder) => normalizedPath === folder || normalizedPath.startsWith(`${folder}/`),
	);
};

/**
 * Checks if a real filesystem path should be ignored based on .naoignore.
 * @param realPath - Absolute filesystem path
 * @param projectFolder - The project folder path
 * @returns true if the path should be ignored
 */
export const isIgnoredPath = (realPath: string, projectFolder: string, options: NaoignoreOptions = {}): boolean => {
	const resolved = path.resolve(realPath);
	const normalizedFolder = path.resolve(projectFolder);
	const relativePath = path.relative(normalizedFolder, resolved);

	// Paths outside project folder are not subject to naoignore
	if (relativePath.startsWith('..')) {
		return false;
	}

	return matchesNaoignore(relativePath, normalizedFolder, options, false);
};

/**
 * Checks if a path contains any excluded directory.
 */
export const isInExcludedDir = (filePath: string): boolean => {
	const parts = filePath.split(path.sep);
	return parts.some((part) => isExcludedDirectoryName(part) || isEnvironmentFileName(part));
};

/**
 * Checks if an entry name is an excluded directory.
 */
export const isExcludedEntry = (name: string): boolean => {
	return isExcludedDirectoryName(name) || isEnvironmentFileName(name);
};

const isExcludedDirectoryName = (name: string): boolean => {
	return EXCLUDED_DIRECTORY_NAMES.includes(name.toLowerCase());
};

const isEnvironmentFileName = (name: string): boolean => {
	return ENVIRONMENT_FILE_MATCHERS.some((matcher) => matcher.match(name));
};

/**
 * Checks if an entry should be excluded from directory listings.
 * Combines excluded directories and .naoignore patterns.
 * @param entryName - The name of the entry (file or directory)
 * @param parentPath - The parent directory path relative to project folder
 * @param projectFolder - The project folder path
 * @returns true if the entry should be excluded
 */
export const shouldExcludeEntry = (
	entryName: string,
	parentPath: string,
	projectFolder: string,
	options: NaoignoreOptions = {},
): boolean => {
	// First check built-in exclusions
	if (isExcludedEntry(entryName)) {
		return true;
	}

	// The virtual mounts own these names at the root of the tree
	if (parentPath === '' && isMountPath(entryName)) {
		return true;
	}

	// Then check naoignore patterns
	const relativePath = parentPath ? `${parentPath}/${entryName}` : entryName;
	return isIgnoredByNaoignore(relativePath, projectFolder, options);
};

/**
 * Checks if a given path is within the project folder, not in an excluded directory,
 * and not ignored by .naoignore.
 */
export const isWithinProjectFolder = (
	filePath: string,
	projectFolder: string,
	options: NaoignoreOptions = {},
): boolean => {
	const resolved = path.resolve(filePath);
	const normalizedFolder = path.resolve(projectFolder);
	const withinFolder = resolved === normalizedFolder || resolved.startsWith(normalizedFolder + path.sep);
	if (!withinFolder) {
		return false;
	}
	if (isInExcludedDir(resolved)) {
		return false;
	}
	if (isMountPath(path.relative(normalizedFolder, resolved).replaceAll(path.sep, '/'))) {
		return false;
	}
	if (isIgnoredPath(resolved, normalizedFolder, options)) {
		return false;
	}
	return true;
};

export type NaoignoreOptions = {
	/** Top-level folders admin tools show despite .naoignore. Agent tools never set it. */
	naoignoreExemptFolders?: readonly string[];
	/** Access gates set it so a rule added to `.naoignore` applies at once; listings reuse patterns checked within a second. */
	bypassNaoignoreCache?: boolean;
};

type ToRealPathOptions = NaoignoreOptions & {
	/** Set to false when the caller applies its own symlink policy (e.g. `assertNoSymlinkInWritePath`). */
	resolveSymlinks?: boolean;
	/** Git actions (commit, diff, discard) may touch generated `.meta` files that stay hidden from file tools. */
	allowGeneratedMetadata?: boolean;
};

/**
 * Converts a virtual path (where / = project folder) to a real filesystem path.
 * - `/foo/bar` → `{projectFolder}/foo/bar`
 * - `foo/bar` → `{projectFolder}/foo/bar`
 * - `/` or empty → `{projectFolder}`
 *
 * The guards run on the lexical path and again on the symlink-resolved path, so a
 * symlink inside the project cannot reach outside it or into a protected file.
 * @throws Error if the resolved path escapes the project folder or is ignored by .naoignore
 */
export const toRealPath = (virtualPath: string, projectFolder: string, options: ToRealPathOptions = {}): string => {
	const normalizedFolder = path.resolve(projectFolder);

	assertNotMountPath(virtualPath, virtualPath);

	// Strip leading slash to make it relative to project folder
	const relativePath = virtualPath.startsWith('/') ? virtualPath.slice(1) : virtualPath;

	// Resolve and normalize (this handles .. and .)
	const resolvedPath = path.resolve(normalizedFolder, relativePath);
	assertAllowedProjectPath(resolvedPath, normalizedFolder, virtualPath, options);

	if (options.resolveSymlinks === false) {
		return resolvedPath;
	}

	const realPath = resolveSymlinks(resolvedPath);
	if (realPath !== resolvedPath) {
		assertAllowedProjectPath(realPath, resolveSymlinks(normalizedFolder), virtualPath, options);
	}

	return resolvedPath;
};

const assertAllowedProjectPath = (
	absolutePath: string,
	projectFolder: string,
	virtualPath: string,
	options: ToRealPathOptions,
): void => {
	const withinFolder = absolutePath === projectFolder || absolutePath.startsWith(projectFolder + path.sep);
	if (!withinFolder) {
		throw new PathEscapeError(`Access denied: path '${virtualPath}' is outside the project folder`, virtualPath);
	}

	assertNotMountPath(path.relative(projectFolder, absolutePath).replaceAll(path.sep, '/'), virtualPath);

	if (absolutePath.split(path.sep).some((part) => part.toLowerCase() === '.git')) {
		throw new Error(`Access denied: path '${virtualPath}' targets protected .git metadata`);
	}

	if (absolutePath.split(path.sep).some(isEnvironmentFileName)) {
		throw new Error(`Access denied: path '${virtualPath}' targets a protected environment file`);
	}

	if (!options.allowGeneratedMetadata && isInExcludedDir(absolutePath)) {
		throw new Error(`Access denied: path '${virtualPath}' is in an excluded directory`);
	}

	if (isIgnoredPath(absolutePath, projectFolder, options)) {
		throw new Error(`Access denied: path '${virtualPath}' is ignored by .naoignore`);
	}
};

const assertNotMountPath = (candidatePath: string, virtualPath: string): void => {
	if (isStoragePath(candidatePath)) {
		throw new Error(`Path '${virtualPath}' is in permanent storage, not in the project folder`);
	}
	if (isStoriesPath(candidatePath)) {
		throw new Error(`Path '${virtualPath}' is in /${STORIES_MOUNT}, not in the project folder`);
	}
	if (isStoryLibraryPath(candidatePath)) {
		throw new Error(`Path '${virtualPath}' is in /${STORY_LIBRARY_MOUNT}, not in the project folder`);
	}
};

/**
 * Resolves symlinks in `absolutePath`. Segments that do not exist yet are kept as-is,
 * appended to the resolved path of their deepest existing ancestor.
 */
const resolveSymlinks = (absolutePath: string): string => {
	const missingSegments: string[] = [];
	let existingPath = absolutePath;

	while (true) {
		try {
			return path.join(fs.realpathSync(existingPath), ...missingSegments);
		} catch (error) {
			if (!isMissingPathError(error)) {
				throw error;
			}
		}

		const parentPath = path.dirname(existingPath);
		if (parentPath === existingPath) {
			return absolutePath;
		}
		missingSegments.unshift(path.basename(existingPath));
		existingPath = parentPath;
	}
};

export const isMissingPathError = (error: unknown): boolean => {
	const code = (error as NodeJS.ErrnoException).code;
	return code === 'ENOENT' || code === 'ENOTDIR';
};

export const resolveCanonicalProjectPath = (
	virtualPath: string,
	projectFolder: string,
): { realPath: string; virtualPath: string } => {
	const projectRoot = path.resolve(projectFolder);
	const canonicalProjectRoot = fs.realpathSync.native(projectRoot);
	const candidatePath = toRealPath(virtualPath, projectFolder);
	const realPath = resolveExistingAncestor(candidatePath);

	if (!isWithinProjectFolder(realPath, canonicalProjectRoot)) {
		throw new PathEscapeError(
			`Access denied: path '${virtualPath}' resolves outside the project folder`,
			virtualPath,
		);
	}

	const relativePath = path.relative(canonicalProjectRoot, realPath).replaceAll(path.sep, '/');
	return {
		realPath,
		virtualPath: relativePath ? `/${relativePath}` : '/',
	};
};

function resolveExistingAncestor(candidatePath: string): string {
	const missingSegments: string[] = [];
	let existingPath = candidatePath;

	while (true) {
		try {
			return path.resolve(fs.realpathSync.native(existingPath), ...missingSegments);
		} catch (error) {
			if (!isMissingPathError(error)) {
				throw error;
			}
			const parentPath = path.dirname(existingPath);
			if (parentPath === existingPath) {
				throw error;
			}
			missingSegments.unshift(path.basename(existingPath));
			existingPath = parentPath;
		}
	}
}

/**
 * Converts a real filesystem path to a virtual path (where / = project folder).
 * - `{projectFolder}/foo/bar` → `/foo/bar`
 * - `{projectFolder}` → `/`
 * @throws Error if the path is outside the project folder
 */
export const toVirtualPath = (realPath: string, projectFolder: string, options: NaoignoreOptions = {}): string => {
	const resolved = path.resolve(realPath);
	const normalizedFolder = path.resolve(projectFolder);

	if (!isWithinProjectFolder(resolved, normalizedFolder, options)) {
		throw new PathEscapeError(`Path '${realPath}' is outside the project folder`, realPath);
	}

	if (resolved === normalizedFolder) {
		return '/';
	}

	const relativePath = path.relative(normalizedFolder, resolved);
	// Virtual paths always use forward slashes
	return '/' + relativePath.replaceAll('\\', '/');
};

/**
 * Sanitizes MCP tool schemas by:
 * - Ensures all array types have an items property
 * - Removes null from required arrays
 * - Recursively processes nested objects
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function sanitizeTools(schema: any): any {
	if (!schema || typeof schema !== 'object') {
		return schema;
	}

	const sanitized = { ...schema };

	// Convert required: null to undefined
	if (sanitized.required === null) {
		delete sanitized.required;
	}

	// Ensure array types have items
	if (sanitized.type === 'array' && !sanitized.items) {
		sanitized.items = {};
	}

	// Recursively process properties
	if (sanitized.properties && typeof sanitized.properties === 'object') {
		sanitized.properties = Object.fromEntries(
			Object.entries(sanitized.properties).map(([key, value]) => {
				return [key, sanitizeTools(value)];
			}),
		);
	}

	// Recursively process items
	if (sanitized.items) {
		sanitized.items = sanitizeTools(sanitized.items);
	}

	// Recursively process additionalProperties
	if (sanitized.additionalProperties && typeof sanitized.additionalProperties === 'object') {
		sanitized.additionalProperties = sanitizeTools(sanitized.additionalProperties);
	}

	return sanitized;
}

/**
 * Creates prefixed tool name: "servername__toolname"
 */
export function prefixToolName(serverName: string, toolName: string): string {
	return `${serverName}${MCP_TOOL_SEPARATOR}${toolName}`;
}

/**
 * Extracts server name and original tool name from prefixed name
 * Returns: { serverName: "metabase", originalName: "list-dashboards" }
 */
export function removePrefixToolName(prefixedToolName: string): string {
	const parts = prefixedToolName.split(MCP_TOOL_SEPARATOR);
	if (parts.length >= 2) {
		const toolName = parts.slice(1).join(MCP_TOOL_SEPARATOR);
		return toolName;
	}
	return prefixedToolName;
}

export const getJsonSchema = async (tools: Tool): Promise<JSONSchema7> => {
	return await asSchema(tools.inputSchema).jsonSchema;
};
