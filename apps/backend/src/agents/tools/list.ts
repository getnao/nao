import { list } from '@nao/shared/tools';
import type { Dirent } from 'fs';
import fs from 'fs/promises';
import path from 'path';

import { ListOutput, renderToModelOutput } from '../../components/tool-outputs';
import {
	hasNaoInternalMcpTools,
	isMcpSpecsFolder,
	isNaoInternalMcpPath,
	listNaoInternalMcpFolder,
	naoInternalMcpFolderEntry,
} from '../../services/nao-internal-mcp';
import {
	assertProjectContextPathAllowed,
	isDocsProjectPath,
	isProjectContextPathRenderAllowed,
} from '../../services/project-context-path-access.service';
import { toProjectPathError } from '../../services/project-path-error.service';
import { isStorageEnabled } from '../../services/storage';
import { listUserDirectory } from '../../services/storage/user-files';
import { listStoryLibrary } from '../../services/story-library';
import { isCustomStoriesEnabled, listStoryMount } from '../../services/story-mount';
import type { ToolContext } from '../../types/tools';
import { isStoryLibraryPath, STORY_LIBRARY_MOUNT, toStoryLibraryVirtualPath } from '../../utils/story-library';
import { isStoriesPath, STORIES_MOUNT, toStoriesVirtualPath } from '../../utils/story-mount';
import {
	isStoragePath,
	loadNaoignorePatterns,
	resolveCanonicalProjectPath,
	shouldExcludeEntryWithPatterns,
	STORAGE_MOUNT,
	toStorageRelativePath,
	toStorageScope,
	toStorageVirtualPath,
} from '../../utils/tools';
import { createTool } from '../../utils/tools';

export default createTool<list.Input, list.Output>({
	description: 'List files and directories at the specified path.',
	inputSchema: list.InputSchema,
	outputSchema: list.OutputSchema,
	execute: async ({ path: filePath }, context) => {
		return { _version: '1' as const, entries: await listAnywhere(filePath, context) };
	},

	toModelOutput: ({ output }) => renderToModelOutput(ListOutput({ output }), output),
});

const listAnywhere = (virtualPath: string, context: ToolContext): Promise<list.Entry[]> => {
	if (isStoriesPath(virtualPath)) {
		return listStoryMount(context, virtualPath);
	}
	if (isStoryLibraryPath(virtualPath)) {
		return listStoryLibrary(context, virtualPath);
	}
	if (isStoragePath(virtualPath)) {
		return listStorage(virtualPath, context);
	}
	if (isNaoInternalMcpPath(virtualPath)) {
		return listNaoInternalMcpFolder(context, virtualPath);
	}
	if (isMcpSpecsFolder(virtualPath) && hasNaoInternalMcpTools(context)) {
		return listMcpSpecsFolder(virtualPath, context);
	}
	return listProjectFolder(virtualPath, context);
};

/** nao's own server shows up next to the project's, even in a project that declares none. */
const listMcpSpecsFolder = async (virtualPath: string, context: ToolContext): Promise<list.Entry[]> => {
	const projectServers = await listProjectFolder(virtualPath, context).catch(() => []);
	return [...projectServers, naoInternalMcpFolderEntry()];
};

const listStorage = async (virtualPath: string, context: ToolContext): Promise<list.Entry[]> => {
	const entries = await listUserDirectory(toStorageScope(context), toStorageRelativePath(virtualPath));

	return entries.map((entry) => ({
		path: toStorageVirtualPath(entry.relativePath),
		name: entry.name,
		type: entry.type,
		size: entry.size?.toString(),
		itemCount: entry.itemCount,
	}));
};

const listProjectFolder = async (virtualPath: string, context: ToolContext): Promise<list.Entry[]> => {
	const projectFolder = context.projectFolder;
	const canonical = resolveCanonicalProjectPath(virtualPath, projectFolder);
	assertProjectContextPathAllowed(context, virtualPath, canonical.virtualPath, 'directory');
	const realPath = canonical.realPath;

	const parentRelativePath = canonical.virtualPath.replace(/^\/+/, '');
	const naoignorePatterns = loadNaoignorePatterns(projectFolder);

	const dirEntries = await readProjectDirectory(realPath, virtualPath, context);

	const filteredEntries = dirEntries.filter((entry) => {
		const childPath = path.posix.join(canonical.virtualPath, entry.name);
		const isSymlink = entry.isSymbolicLink();
		return (
			!shouldExcludeEntryWithPatterns(entry.name, parentRelativePath, naoignorePatterns) &&
			!(isSymlink && isDocsProjectPath(childPath)) &&
			isAllowedProjectEntry(childPath, context, entry.isDirectory() ? 'directory' : 'file', isSymlink)
		);
	});

	const entries = await Promise.all(
		filteredEntries.map(async (entry) => {
			const fullRealPath = path.join(realPath, entry.name);

			const type: 'file' | 'directory' | 'symbolic_link' | undefined = entry.isDirectory()
				? 'directory'
				: entry.isFile()
					? 'file'
					: entry.isSymbolicLink()
						? 'symbolic_link'
						: undefined;
			const size = type === 'directory' ? undefined : (await fs.stat(fullRealPath)).size.toString();

			let itemCount: number | undefined;
			if (type === 'directory') {
				try {
					const subEntries = await fs.readdir(fullRealPath, { withFileTypes: true });
					const childParentPath = path.posix.join(parentRelativePath, entry.name);
					itemCount = subEntries.filter((subEntry) => {
						const childPath = path.posix.join(canonical.virtualPath, entry.name, subEntry.name);
						const isSubSymlink = subEntry.isSymbolicLink();
						return (
							!shouldExcludeEntryWithPatterns(subEntry.name, childParentPath, naoignorePatterns) &&
							!(isSubSymlink && isDocsProjectPath(childPath)) &&
							isAllowedProjectEntry(
								childPath,
								context,
								subEntry.isDirectory() ? 'directory' : 'file',
								isSubSymlink,
							)
						);
					}).length;
				} catch {
					// If we can't read the directory, leave itemCount undefined
				}
			}

			return {
				path: path.posix.join(canonical.virtualPath, entry.name),
				name: entry.name,
				type,
				size,
				itemCount,
			};
		}),
	);

	const isRoot = parentRelativePath === '';
	return isRoot ? [...entries, ...mountEntries()] : entries;
};

async function readProjectDirectory(realPath: string, virtualPath: string, context: ToolContext): Promise<Dirent[]> {
	try {
		return await fs.readdir(realPath, { withFileTypes: true });
	} catch (error) {
		throw toProjectPathError(error, virtualPath, 'directory', context);
	}
}

function isAllowedProjectEntry(
	virtualPath: string,
	context: ToolContext,
	kind: 'file' | 'directory',
	isSymbolicLink: boolean,
): boolean {
	try {
		if (!isSymbolicLink) {
			return isProjectContextPathRenderAllowed(context, virtualPath, virtualPath, kind);
		}
		const canonical = resolveCanonicalProjectPath(virtualPath, context.projectFolder);
		return isProjectContextPathRenderAllowed(context, virtualPath, canonical.virtualPath, kind);
	} catch {
		return false;
	}
}

/** Permanent storage, custom stories's files and story library show up as ordinary folders at the root of the tree. */
const mountEntries = (): list.Entry[] => {
	return [
		...(isStorageEnabled()
			? [{ path: toStorageVirtualPath(''), name: STORAGE_MOUNT, type: 'directory' as const }]
			: []),
		...(isCustomStoriesEnabled()
			? [{ path: toStoriesVirtualPath(), name: STORIES_MOUNT, type: 'directory' as const }]
			: []),
		{ path: toStoryLibraryVirtualPath(), name: STORY_LIBRARY_MOUNT, type: 'directory' as const },
	];
};
