import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

import yaml from 'js-yaml';

import type { App } from '../app';
import { env } from '../env';
import { ensureContextRecommendationsScheduleForNewProject } from '../handlers/context-recommendations.handler';
import * as groupsConfigQueries from '../queries/groups-config.queries';
import * as projectQueries from '../queries/project.queries';
import { validateApiKey } from '../services/api-key.service';
import { GroupsConfigError } from '../services/groups-config.service';
import {
	applyProjectGroupsFile,
	createProjectWithGroupsConfig,
	validateNewProjectGroupsFile,
	validateProjectGroupsFile,
} from '../services/groups-config-apply.service';
import { createProject, recordProjectDeployment } from '../services/project.service';
import { projectFolderLockKey, withKeyedLock } from '../utils/keyed-lock';
import { logger, serializeError } from '../utils/logger';
import { listEscapingFileReferences } from '../utils/nao-config-references';
import { getDeployScratchFolder } from '../utils/project-paths';
import { consumeRateLimit } from '../utils/rate-limiter';
import { reportSecuritySignal } from '../utils/security-signal';

const MAX_REPORTED_FILE_REFERENCES = 10;
const DEPLOY_COPY_CONCURRENCY = 16;
const execFileAsync = promisify(execFile);

export const deployRoutes = async (app: App) => {
	app.post('/deploy', async (request, reply) => {
		const authHeader = request.headers.authorization;
		if (!authHeader?.startsWith('Bearer ')) {
			return reply.status(401).send({ error: 'Missing or invalid Authorization header' });
		}

		const apiKey = await validateApiKey(authHeader.slice(7));
		if (!apiKey) {
			return reply.status(401).send({ error: 'Invalid API key' });
		}
		request.actorUserId = apiKey.createdBy;
		const org = apiKey.organization;
		consumeRateLimit('deploy', org.id, apiKey.createdBy);

		const file = await request.file();
		if (!file) {
			return reply.status(400).send({ error: 'No file uploaded. Send a tar.gz as multipart field "context".' });
		}

		const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'nao-deploy-'));
		const tarPath = path.join(tmpDir, 'context.tar.gz');

		try {
			await pipeline(file.file, fs.createWriteStream(tarPath));

			const extractDir = path.join(tmpDir, 'extracted');
			await fs.promises.mkdir(extractDir, { recursive: true });
			await execFileAsync('tar', ['xzf', tarPath, '-C', extractDir], { timeout: 30_000 });

			const rejection = await findArchiveRejection(extractDir);
			if (rejection) {
				return reply.status(400).send({ error: rejection });
			}

			const configPath = path.join(extractDir, 'nao_config.yaml');
			let configContent: string;
			try {
				configContent = await fs.promises.readFile(configPath, 'utf-8');
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
					return reply.status(400).send({ error: 'nao_config.yaml not found in uploaded archive' });
				}
				throw error;
			}

			const config = yaml.load(configContent) as { project_name?: string };
			reportEscapingFileReferences(config, apiKey.createdBy);
			const projectName = config?.project_name;
			if (!projectName) {
				return reply.status(400).send({ error: 'project_name not found in nao_config.yaml' });
			}

			const existing = await projectQueries.getProjectByOrgAndName(org.id, projectName);
			let projectId: string;
			let status: 'created' | 'updated';

			if (existing) {
				const groupsManaged = await groupsConfigQueries.isGroupsConfigManaged(existing.id);
				await validateProjectGroupsFile(existing.id, extractDir, groupsManaged);
				projectId = existing.id;
				status = 'updated';

				const projectDir = existing.path!;
				await withKeyedLock(projectFolderLockKey(projectDir), async () => {
					await replaceProjectFolder(extractDir, projectDir);
					await recordProjectDeployment(existing.id);
					await applyProjectGroupsFile(existing.id, projectDir, apiKey.createdBy);
				});
			} else {
				const groupsConfig = await validateNewProjectGroupsFile(org.id, extractDir);
				const projectId_ = crypto.randomUUID();
				const projectDir = path.resolve(env.NAO_PROJECTS_DIR, projectId_);
				await fs.promises.mkdir(projectDir, { recursive: true });
				await copyDirectoryContents(extractDir, projectDir);

				const projectValues = {
					id: projectId_,
					name: projectName,
					type: 'local',
					path: projectDir,
					orgId: org.id,
					deployedAt: new Date(),
				} as const;
				const project = groupsConfig
					? await createProjectWithGroupsConfig(projectValues, groupsConfig, apiKey.createdBy)
					: await createProject(projectValues);
				projectId = project.id;
				status = 'created';

				await ensureContextRecommendationsScheduleForNewProject(projectId);
			}

			return reply.send({ projectId, projectName, status });
		} catch (error) {
			if (error instanceof GroupsConfigError) {
				return reply.status(400).send({ error: error.message });
			}
			throw error;
		} finally {
			await fs.promises.rm(tmpDir, { recursive: true, force: true });
		}
	});
};

/** Deployed as is, as such references are ignored when the config is read. Capped, so one config cannot flood the logs. */
function reportEscapingFileReferences(config: unknown, userId: string): void {
	const files = listEscapingFileReferences(config);
	for (const file of files.slice(0, MAX_REPORTED_FILE_REFERENCES)) {
		reportSecuritySignal('path-escape', `from_file ${file}`, { userId });
	}
	if (files.length > MAX_REPORTED_FILE_REFERENCES) {
		const remaining = files.length - MAX_REPORTED_FILE_REFERENCES;
		reportSecuritySignal('path-escape', `from_file: ${remaining} more references`, { userId });
	}
}

/**
 * Why the archive cannot become a project folder, if it cannot. Git metadata is refused because the
 * server runs git in project folders, and a repository's own config and hooks can make git run commands.
 */
async function findArchiveRejection(root: string, relativeDir = ''): Promise<string | null> {
	const entries = await fs.promises.readdir(path.join(root, relativeDir), { withFileTypes: true });
	if (isGitDirectoryLayout(entries)) {
		return `Archive folder "${relativeDir || '.'}" is laid out as a Git repository. Git metadata is not allowed.`;
	}

	for (const entry of entries) {
		const relativePath = path.join(relativeDir, entry.name);
		if (isGitMetadataName(entry.name)) {
			return `Archive entry "${relativePath}" is Git metadata, which is not allowed. Deploy the project files without it.`;
		}
		if (entry.isDirectory()) {
			const nested = await findArchiveRejection(root, relativePath);
			if (nested) {
				return nested;
			}
		} else if (!entry.isFile()) {
			return `Archive entry "${relativePath}" is not a regular file or directory. Symlinks and special files are not allowed.`;
		}
	}
	return null;
}

function isGitMetadataName(name: string): boolean {
	return name.toLowerCase() === '.git';
}

/** Git also treats a folder as a repository, whatever its name, when it holds what a `.git` folder holds. */
function isGitDirectoryLayout(entries: fs.Dirent[]): boolean {
	const names = new Set(entries.map((entry) => entry.name.toLowerCase()));
	return names.has('head') && (names.has('commondir') || (names.has('objects') && names.has('refs')));
}

/** Copies the archive next to the project folder, then swaps it in, so readers never see a partial folder. */
async function replaceProjectFolder(sourceDir: string, projectDir: string): Promise<void> {
	const stagingDir = getDeployScratchFolder(projectDir, 'staging');
	try {
		await fs.promises.mkdir(stagingDir, { recursive: true });
		await copyDirectoryContents(sourceDir, stagingDir);
		await swapDirectory(stagingDir, projectDir);
	} finally {
		await fs.promises.rm(stagingDir, { recursive: true, force: true });
	}
}

/** Puts the previous folder back when the replacement cannot be renamed into place. */
async function swapDirectory(replacementDir: string, targetDir: string): Promise<void> {
	const previousDir = getDeployScratchFolder(targetDir, 'previous');
	const hadPrevious = await renameIfPresent(targetDir, previousDir);
	try {
		await fs.promises.rename(replacementDir, targetDir);
	} catch (error) {
		if (hadPrevious) {
			await fs.promises.rename(previousDir, targetDir);
		}
		throw error;
	}
	await removePreviousFolder(previousDir);
}

/** The new files are already live, so a leftover previous folder is logged instead of failing the deploy. */
async function removePreviousFolder(previousDir: string): Promise<void> {
	try {
		await fs.promises.rm(previousDir, { recursive: true, force: true });
	} catch (error) {
		logger.warn(`Could not remove the previous project folder ${previousDir} after a deploy.`, {
			source: 'system',
			context: serializeError(error),
		});
	}
}

async function renameIfPresent(from: string, to: string): Promise<boolean> {
	try {
		await fs.promises.rename(from, to);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return false;
		}
		throw error;
	}
}

async function copyDirectoryContents(src: string, dest: string): Promise<void> {
	const entries = await fs.promises.readdir(src, { withFileTypes: true });
	const files: { srcPath: string; destPath: string }[] = [];
	const dirs: { srcPath: string; destPath: string }[] = [];
	for (const entry of entries) {
		const srcPath = path.join(src, entry.name);
		const destPath = path.join(dest, entry.name);
		if (entry.isDirectory()) {
			dirs.push({ srcPath, destPath });
		} else if (entry.isFile()) {
			files.push({ srcPath, destPath });
		} else {
			throw new Error(`Refusing to copy non-regular file: ${srcPath}`);
		}
	}

	for (let i = 0; i < files.length; i += DEPLOY_COPY_CONCURRENCY) {
		await copyFilesSettled(files.slice(i, i + DEPLOY_COPY_CONCURRENCY));
	}
	for (const { srcPath, destPath } of dirs) {
		await fs.promises.mkdir(destPath, { recursive: true });
		await copyDirectoryContents(srcPath, destPath);
	}
}

/** Waits for every copy of the batch, so none still writes after a failed deployment is cleaned up. */
async function copyFilesSettled(files: { srcPath: string; destPath: string }[]): Promise<void> {
	const results = await Promise.allSettled(
		files.map(({ srcPath, destPath }) => fs.promises.copyFile(srcPath, destPath)),
	);
	const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
	if (failure) {
		throw failure.reason;
	}
}
