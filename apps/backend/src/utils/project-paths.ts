import path from 'node:path';

import { env } from '../env';

/** Project paths declared for a self-hosted instance, the default project first. */
export function getConfiguredProjectPaths(): string[] {
	const paths = [env.NAO_DEFAULT_PROJECT_PATH, ...(env.NAO_PROJECT_PATHS ?? [])];
	return [...new Set(paths.filter((path): path is string => Boolean(path)))];
}

export function getDefaultProjectPath(): string | undefined {
	return getConfiguredProjectPaths()[0];
}

export function getProjectNameFromPath(projectPath: string): string {
	return projectPath.replace(/\/+$/, '').split('/').pop() || 'Default Project';
}

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** A deploy copies next to the project folder, then swaps; these sibling folders are left behind only on failure. */
export function getDeployScratchFolder(projectDir: string, kind: 'staging' | 'previous'): string {
	return path.join(path.dirname(projectDir), `.${path.basename(projectDir)}.deploy-${kind}-${crypto.randomUUID()}`);
}

/** Matches only the exact names `getDeployScratchFolder` creates for this project folder. */
export function isDeployScratchFolderOf(entryName: string, projectDir: string): boolean {
	const projectName = path.basename(projectDir).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`^\\.${projectName}\\.deploy-(staging|previous)-${UUID_PATTERN}$`).test(entryName);
}
