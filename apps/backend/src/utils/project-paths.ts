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

/** A deploy copies next to the project folder, then swaps; these sibling folders are left behind only on failure. */
export function getDeployScratchFolder(projectDir: string, kind: 'staging' | 'previous'): string {
	return path.join(path.dirname(projectDir), `${getDeployScratchPrefix(projectDir)}${kind}-${crypto.randomUUID()}`);
}

export function getDeployScratchPrefix(projectDir: string): string {
	return `.${path.basename(projectDir)}.deploy-`;
}
