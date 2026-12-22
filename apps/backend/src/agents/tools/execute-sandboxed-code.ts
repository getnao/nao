import { executeSandboxedCode as schemas, readFile } from '@nao/shared/tools';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { ChatImage, getImagesByChatId } from '../../queries/image.queries';
import { createRulesPathMatcher, renderRootRulesForAgent } from '../../services/agent-visible-project-file.service';
import { isProjectContextPathAllowed } from '../../services/project-context-path-access.service';
import { getQueryResult } from '../../services/query-result.service';
import { sandboxRuntime } from '../../services/sandbox-runtime';
import { ResolvedSandboxSecret, sandboxSecretService } from '../../services/sandbox-secret.service';
import { readUserFileBytes, writeUserFileBytes } from '../../services/storage/user-files';
import { QueryResult, ToolContext } from '../../types/tools';
import { redactSecretValues, toSandboxEnv } from '../../utils/sandbox-secrets';
import {
	createTool,
	isStoragePath,
	loadNaoignorePatterns,
	shouldExcludeEntryWithPatterns,
	toStorageRelativePath,
	toStorageScope,
	toStorageVirtualPath,
} from '../../utils/tools';
import { truncateMiddle } from '../../utils/utils';

const boxliteModule = sandboxRuntime;

export { isSandboxAvailable } from '../../services/sandbox-runtime';

const WORKING_DIR = '/root';
const SANDBOX_TTL_MS = 5 * 60 * 1000;
/** Same interpreter boxlite's `CodeBox.run` uses; called through `exec` so secrets can be passed as env. */
const PYTHON_BIN = '/usr/local/bin/python';
const TRUNCATED_STREAM_NOTICE =
	'\n... [truncated: print less, aggregate in the code, or write the full output to a file] ...\n';

type CodeBox = InstanceType<NonNullable<typeof boxliteModule>['CodeBox']>;
interface CopyInOptions {
	recursive?: boolean;
	overwrite?: boolean;
	followSymlinks?: boolean;
	includeParent?: boolean;
}
interface ContextSandbox {
	exec: (...args: string[]) => Promise<unknown>;
	copyIn: (source: string, destination: string, options?: CopyInOptions) => Promise<void>;
}

interface PooledSandbox {
	box: CodeBox;
	/** The user and project the sandbox was created for; its secrets and files must never reach another. */
	ownerKey: string;
	contextFingerprint?: string;
	timeout?: ReturnType<typeof setTimeout>;
}

const sandboxPool = new Map<string, PooledSandbox>();
const sandboxLocks = new Map<string, Promise<void>>();

function evictSandbox(id: string, expectedEntry?: PooledSandbox) {
	const entry = sandboxPool.get(id);
	if (!entry || (expectedEntry && entry !== expectedEntry)) {
		return;
	}
	if (entry.timeout) {
		clearTimeout(entry.timeout);
	}
	sandboxPool.delete(id);
	// Do NOT call box.stop() — boxlite v0.3.0 has a bug where stopping a box
	// corrupts the runtime, causing all subsequent box creations to fail with
	// "received unexpected message: InitReady, expected: IntermediateReady(0)".
	// The runtime will clean up the VM resources when the box is GC'd.
}

function clearSandboxTTL(entry: PooledSandbox) {
	if (entry.timeout) {
		clearTimeout(entry.timeout);
		entry.timeout = undefined;
	}
}

function resetSandboxTTL(id: string, entry: PooledSandbox) {
	if (sandboxPool.get(id) !== entry) {
		return;
	}
	clearSandboxTTL(entry);
	const timeout = setTimeout(() => {
		void withSandboxLock(id, async () => {
			if (sandboxPool.get(id) === entry && entry.timeout === timeout) {
				evictSandbox(id, entry);
			}
		});
	}, SANDBOX_TTL_MS);
	entry.timeout = timeout;
}

async function withSandboxLock<T>(id: string, operation: () => Promise<T>): Promise<T> {
	const previous = sandboxLocks.get(id) ?? Promise.resolve();
	let release = () => {};
	const current = new Promise<void>((resolve) => {
		release = resolve;
	});
	const tail = previous.then(() => current);
	sandboxLocks.set(id, tail);

	await previous;
	try {
		return await operation();
	} finally {
		release();
		if (sandboxLocks.get(id) === tail) {
			sandboxLocks.delete(id);
		}
	}
}

function getPooledSandbox(id: string, ownerKey: string): PooledSandbox | undefined {
	const entry = sandboxPool.get(id);
	if (!entry || entry.ownerKey !== ownerKey) {
		return undefined;
	}
	clearSandboxTTL(entry);
	return entry;
}

function registerSandbox(box: CodeBox, ownerKey: string): { id: string; entry: PooledSandbox } {
	const id = `sbx_${crypto.randomBytes(6).toString('hex')}`;
	const entry: PooledSandbox = { box, ownerKey };
	sandboxPool.set(id, entry);
	return { id, entry };
}

function sandboxOwnerKey({ userId, projectId }: ToolContext): string {
	return `${userId}:${projectId}`;
}

function queryResultToCsv({ columns, data }: QueryResult): string {
	const escapeCsvValue = (val: unknown): string => {
		if (val === null || val === undefined) {
			return '';
		}
		const str = String(val);
		if (str.includes(',') || str.includes('"') || str.includes('\n')) {
			return `"${str.replace(/"/g, '""')}"`;
		}
		return str;
	};

	const header = columns.map(escapeCsvValue).join(',');
	const rows = data.map((row) => columns.map((col) => escapeCsvValue(row[col])).join(','));
	return [header, ...rows].join('\n');
}

async function getOrCreateSandbox(
	sandboxId: string | undefined,
	image: string,
	vmSize: schemas.VmSize,
	ownerKey: string,
): Promise<{ id: string; box: CodeBox; entry: PooledSandbox; reused: boolean }> {
	if (sandboxId) {
		const existing = getPooledSandbox(sandboxId, ownerKey);
		if (existing) {
			return { id: sandboxId, box: existing.box, entry: existing, reused: true };
		}
	}

	const { CodeBox: CodeBoxClass } = boxliteModule!;
	const resources = schemas.VM_SIZE_SPECS[vmSize];

	const isDocker = process.env.DOCKER === '1' || process.env.container === 'docker';
	const box = new CodeBoxClass({
		image,
		...resources,
		workingDir: WORKING_DIR,
		security: {
			networkEnabled: true,
			jailerEnabled: !isDocker,
		},
	});

	const { id, entry } = registerSandbox(box, ownerKey);
	return { id, box, entry, reused: false };
}

const CONTEXT_DIR = `${WORKING_DIR}/context`;
const IMAGES_DIR = `${WORKING_DIR}/images`;
const STORAGE_FILES_DIR = `${WORKING_DIR}/files`;
const OUTPUT_DIR = `${WORKING_DIR}/${schemas.SANDBOX_OUTPUT_DIR}`;

interface CollectedContextFile {
	fullPath: string;
	relativePath: string;
	virtualPath: string;
	isRules: boolean;
}

function collectProjectContextFiles(context: ToolContext): {
	files: CollectedContextFile[];
	fingerprint: string;
} {
	const projectFolder = context.projectFolder;
	const isRulesPath = createRulesPathMatcher(projectFolder);
	const naoignorePatterns = loadNaoignorePatterns(projectFolder);
	const files: CollectedContextFile[] = [];
	const hash = crypto.createHash('sha256');
	hash.update(JSON.stringify(context.userRulesGroupAccess ?? null));

	const walkDir = (dir: string, relativeDir: string): void => {
		const entries = fs
			.readdirSync(dir, { withFileTypes: true })
			.sort((left, right) => left.name.localeCompare(right.name));
		for (const entry of entries) {
			if (shouldExcludeEntryWithPatterns(entry.name, relativeDir, naoignorePatterns)) {
				continue;
			}
			if (entry.isSymbolicLink()) {
				continue;
			}
			const fullPath = path.join(dir, entry.name);
			const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
			const virtualPath = `/${relativePath}`;
			if (entry.isDirectory()) {
				if (isProjectContextPathAllowed(context, virtualPath, virtualPath, 'directory')) {
					walkDir(fullPath, relativePath);
				}
			} else if (entry.isFile()) {
				if (!isProjectContextPathAllowed(context, virtualPath, virtualPath, 'file')) {
					continue;
				}
				const stat = fs.statSync(fullPath);
				hash.update(`\0${relativePath}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`);
				files.push({
					fullPath,
					relativePath,
					virtualPath,
					isRules: isRulesPath(virtualPath),
				});
			}
		}
	};

	walkDir(projectFolder, '');
	return { files, fingerprint: hash.digest('hex') };
}

async function copyCollectedContextToSandbox(
	box: ContextSandbox,
	context: ToolContext,
	files: CollectedContextFile[],
	tmpDir: string,
): Promise<void> {
	if (files.length === 0) {
		return;
	}
	const contextTmpDir = path.join(tmpDir, 'context');
	fs.rmSync(contextTmpDir, { recursive: true, force: true });
	const realProjectFolder = fs.realpathSync(context.projectFolder);
	let stagedAny = false;

	for (const file of files) {
		const content = readCollectedFile(file, realProjectFolder);
		if (content === undefined) {
			continue;
		}
		const tmpPath = path.join(contextTmpDir, file.relativePath);
		fs.mkdirSync(path.dirname(tmpPath), { recursive: true });
		if (!file.isRules) {
			fs.writeFileSync(tmpPath, content);
			stagedAny = true;
			continue;
		}
		const rulesView = renderRootRulesForAgent(content.toString('utf-8'), context.userRulesGroupAccess);
		if (rulesView) {
			fs.writeFileSync(tmpPath, rulesView.content, 'utf-8');
			stagedAny = true;
		}
	}

	if (!stagedAny) {
		return;
	}

	await box.copyIn(contextTmpDir, CONTEXT_DIR, {
		recursive: true,
		overwrite: true,
		followSymlinks: false,
		includeParent: false,
	});
}

/**
 * A file collected earlier may since have been swapped for a symlink, itself or one of its folders,
 * so it is read without following links and only while it still sits at its place in the project.
 */
function readCollectedFile(file: CollectedContextFile, realProjectFolder: string): Buffer | undefined {
	const expectedFolder = path.join(realProjectFolder, path.dirname(file.relativePath));
	let fd: number | undefined;
	try {
		if (fs.realpathSync(path.dirname(file.fullPath)) !== expectedFolder) {
			return undefined;
		}
		fd = fs.openSync(file.fullPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
		return fs.fstatSync(fd).isFile() ? fs.readFileSync(fd) : undefined;
	} catch (error) {
		if (isVanishedOrLinkedPathError(error)) {
			return undefined;
		}
		throw error;
	} finally {
		if (fd !== undefined) {
			fs.closeSync(fd);
		}
	}
}

function isVanishedOrLinkedPathError(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException | undefined)?.code;
	return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP';
}

export async function refreshProjectContextInSandbox(
	box: ContextSandbox,
	context: ToolContext,
	tmpDir: string,
	collectedFiles?: CollectedContextFile[],
): Promise<void> {
	const files = collectedFiles ?? collectProjectContextFiles(context).files;
	await box.exec('sh', '-c', `rm -rf ${CONTEXT_DIR} && mkdir -p ${CONTEXT_DIR}`);
	await copyCollectedContextToSandbox(box, context, files, tmpDir);
}

const MEDIA_TYPE_EXTENSIONS: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp',
};

async function copyChatImagesToSandbox(box: CodeBox, images: ChatImage[], tmpDir: string): Promise<void> {
	if (images.length === 0) {
		return;
	}

	const imagesDir = path.join(tmpDir, 'images');
	fs.mkdirSync(imagesDir, { recursive: true });

	const promises: Promise<void>[] = [];
	for (const img of images) {
		const ext = MEDIA_TYPE_EXTENSIONS[img.mediaType] ?? 'bin';
		const filename = `${img.id}.${ext}`;
		const hostPath = path.join(imagesDir, filename);
		fs.writeFileSync(hostPath, Buffer.from(img.data, 'base64'));
		promises.push(box.copyIn(hostPath, `${IMAGES_DIR}/${filename}`));
	}

	await Promise.all(promises);
}

/**
 * Copies saved files into the VM under their path below /home, so a file the agent found by
 * listing storage is readable at a location it can work out without being told.
 */
async function copyStorageFilesToSandbox(
	box: CodeBox,
	virtualPaths: string[],
	context: ToolContext,
	tmpDir: string,
): Promise<void> {
	const scope = toStorageScope(context);
	const resolvedPaths = virtualPaths.map((virtualPath) => {
		if (!isStoragePath(virtualPath)) {
			throw new Error(
				`'${virtualPath}' is not a saved file. storage_files takes paths under /home; use data_files for query results and the context mount for project files.`,
			);
		}

		const relativePath = toStorageRelativePath(virtualPath);
		if (relativePath === '') {
			throw new Error('storage_files needs the path of a file, not the /home root.');
		}
		return relativePath;
	});

	await Promise.all(
		resolvedPaths.map(async (relativePath) => {
			const data = await readUserFileBytes(scope, relativePath);
			const hostPath = path.join(tmpDir, 'files', relativePath);
			fs.mkdirSync(path.dirname(hostPath), { recursive: true });
			fs.writeFileSync(hostPath, data);
			await box.copyIn(hostPath, `${STORAGE_FILES_DIR}/${relativePath}`);
		}),
	);
}

/**
 * Copies files the code produced out of the doomed VM and into permanent storage, which is the only
 * way anything a sandbox makes outlives it.
 * @returns The /home paths now holding them.
 */
async function saveSandboxFilesToStorage(
	box: CodeBox,
	files: schemas.SaveFile[],
	context: ToolContext,
	tmpDir: string,
): Promise<string[]> {
	const scope = toStorageScope(context);
	const saved: string[] = [];

	for (const { filename, home_path } of files) {
		if (
			!filename ||
			filename === '.' ||
			filename === '..' ||
			filename !== path.basename(filename) ||
			/[\\\0]/.test(filename)
		) {
			throw new Error(`save_files filename must be a single file name, not a path: '${filename}'`);
		}
		if (!isStoragePath(home_path)) {
			throw new Error(
				`'${home_path}' is not a place files can be kept. save_files writes under /home, e.g. '/home/exports/${filename}'.`,
			);
		}

		const relativePath = toStorageRelativePath(home_path);
		if (relativePath === '') {
			throw new Error('save_files needs the path of a file, not the /home root.');
		}

		const hostPath = path.join(tmpDir, 'out', filename);
		fs.mkdirSync(path.dirname(hostPath), { recursive: true });

		try {
			await box.copyOut(`${OUTPUT_DIR}/${filename}`, hostPath);
		} catch (error) {
			throw new Error(
				`The code did not leave a file at ${OUTPUT_DIR}/${filename}. Write files you want to keep into ${schemas.SANDBOX_OUTPUT_DIR}/ inside the working directory.`,
				{ cause: error },
			);
		}

		await writeUserFileBytes(scope, relativePath, fs.readFileSync(hostPath));
		saved.push(toStorageVirtualPath(relativePath));
	}

	return saved;
}

const savedFiles = async (
	box: CodeBox,
	files: schemas.SaveFile[] | undefined,
	context: ToolContext,
	tmpDir: string,
): Promise<{ saved_files?: string[] }> => {
	if (!files?.length) {
		return {};
	}
	return { saved_files: await saveSandboxFilesToStorage(box, files, context, tmpDir) };
};

/**
 * Runs the code with the user's secrets in its environment. They travel host → guest only, and every
 * output the model reads is scrubbed of their values, so the only way a secret reaches the model is code
 * that deliberately prints it.
 */
async function runWithSecrets(
	box: CodeBox,
	code: string,
	language: schemas.Input['language'],
	secrets: ResolvedSandboxSecret[],
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
	const [command, args] = language === 'python' ? [PYTHON_BIN, ['-c', code]] : ['sh', ['-c', code]];
	const env = secrets.length > 0 ? toSandboxEnv(secrets) : undefined;
	const result = await box.exec(command, args, env as Record<string, string>);
	return {
		stdout: redactSecretValues(result.stdout, secrets),
		stderr: redactSecretValues(result.stderr, secrets),
		exitCode: result.exitCode,
	};
}

async function executeSandboxedCode(input: schemas.Input, context: ToolContext): Promise<schemas.Output> {
	const lockId = input.sandbox_id ?? `new_${crypto.randomBytes(6).toString('hex')}`;
	return withSandboxLock(lockId, () => executeSandboxedCodeLocked(input, context));
}

async function executeSandboxedCodeLocked(
	{ sandbox_id, code, language, image, vm_size, packages, data_files, storage_files, save_files }: schemas.Input,
	context: ToolContext,
): Promise<schemas.Output> {
	const { chatId, userId, projectId } = context;
	if (!boxliteModule) {
		throw new Error('Sandbox execution is not available on this platform');
	}

	const { ExecError, TimeoutError } = boxliteModule;

	const { id, box, entry, reused } = await getOrCreateSandbox(
		sandbox_id,
		image ?? 'python:3.12-slim',
		vm_size ?? 'xxs',
		sandboxOwnerKey(context),
	);

	let tmpDir: string | undefined;
	const stderrParts: string[] = [];

	if (sandbox_id && !reused) {
		stderrParts.push(`Sandbox "${sandbox_id}" expired — created a new one.`);
	}

	const [secrets, chatImages] = await Promise.all([
		sandboxSecretService.resolve(userId, projectId),
		getImagesByChatId(chatId),
	]).catch((error: unknown) => {
		releaseSandbox(id, box);
		throw error;
	});

	try {
		if (packages?.length) {
			try {
				await box.installPackages(...packages);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				return {
					sandbox_id: id,
					stdout: '',
					stderr: `Failed to install packages: ${message}`,
					exitCode: 1,
				};
			}
		}

		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nao-sandbox-'));
		const resolvedTmpDir = tmpDir;

		if (!reused) {
			await box.exec('mkdir', '-p', OUTPUT_DIR);
		}

		const collectedContext = collectProjectContextFiles(context);
		const needsContextRefresh = !reused || entry.contextFingerprint !== collectedContext.fingerprint;

		let missingQueryId: string | undefined;
		const resolvedDataFiles = data_files?.length
			? await Promise.all(
					data_files.map(async ({ query_id, filename }) => ({
						query_id,
						filename,
						result: await getQueryResult(context, query_id),
					})),
				)
			: [];
		for (const item of resolvedDataFiles) {
			if (!item.result) {
				missingQueryId = item.query_id;
				break;
			}
		}
		if (missingQueryId) {
			return {
				sandbox_id: id,
				stdout: '',
				stderr: `Query result not found for id "${missingQueryId}". Make sure to run execute_sql first and use the returned id.`,
				exitCode: 1,
			};
		}

		const syncTasks: Promise<void>[] = [];
		if (needsContextRefresh) {
			syncTasks.push(
				refreshProjectContextInSandbox(box, context, resolvedTmpDir, collectedContext.files).then(() => {
					entry.contextFingerprint = collectedContext.fingerprint;
				}),
			);
		}
		if (chatImages.length > 0) {
			syncTasks.push(copyChatImagesToSandbox(box, chatImages, resolvedTmpDir));
		}
		if (storage_files?.length) {
			syncTasks.push(copyStorageFilesToSandbox(box, storage_files, context, resolvedTmpDir));
		}
		for (const item of resolvedDataFiles) {
			const csvContent = queryResultToCsv(item.result!);
			const hostPath = path.join(resolvedTmpDir, item.filename);
			fs.writeFileSync(hostPath, csvContent, 'utf-8');
			syncTasks.push(box.copyIn(hostPath, `${WORKING_DIR}/${item.filename}`));
		}
		if (syncTasks.length > 0) {
			await Promise.all(syncTasks);
		}

		const result = await runWithSecrets(box, code, language, secrets);
		return {
			sandbox_id: id,
			stdout: result.stdout,
			stderr: [result.stderr, ...stderrParts].filter(Boolean).join('\n'),
			exitCode: result.exitCode,
			...(result.exitCode === 0 ? await savedFiles(box, save_files, context, tmpDir) : {}),
		};
	} catch (err) {
		if (err instanceof ExecError) {
			return { sandbox_id: id, stdout: '', stderr: redactSecretValues(err.message, secrets), exitCode: 1 };
		}
		if (err instanceof TimeoutError) {
			evictSandbox(id);
			return { sandbox_id: id, stdout: '', stderr: 'Execution timed out', exitCode: 124 };
		}
		const message = err instanceof Error ? err.message : String(err);
		if (message.includes('seccomp')) {
			evictSandbox(id);
			return {
				sandbox_id: id,
				stdout: '',
				stderr: `Sandbox failed: insufficient resources or missing kernel capabilities for vm_size "${vm_size ?? 'xxs'}". Try another vm_size.`,
				exitCode: 1,
			};
		}
		evictSandbox(id);
		throw err;
	} finally {
		if (tmpDir) {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
		releaseSandbox(id, box);
	}
}

/** Restarts the idle countdown of a sandbox that is still pooled, so it expires unless the next call reuses it. */
function releaseSandbox(id: string, box: CodeBox): void {
	const entry = sandboxPool.get(id);
	if (entry?.box === box) {
		resetSandboxTTL(id, entry);
	}
}

export default boxliteModule
	? createTool<schemas.Input, schemas.Output>({
			description: schemas.description,
			inputSchema: schemas.inputSchema,
			outputSchema: schemas.outputSchema,
			execute: async (input, context) => {
				return executeSandboxedCode(input, context);
			},
			toModelOutput: ({ output }) => ({ type: 'json', value: truncateStreams(output) }),
		})
	: null;

/** The UI and the stored message keep the full streams; only what the model reads shares the read tool's budget. */
function truncateStreams(output: schemas.Output): schemas.Output {
	const stderr = truncateMiddle(output.stderr, readFile.MODEL_OUTPUT_MAX_CHARS / 2, TRUNCATED_STREAM_NOTICE);
	const stdout = truncateMiddle(
		output.stdout,
		readFile.MODEL_OUTPUT_MAX_CHARS - stderr.length,
		TRUNCATED_STREAM_NOTICE,
	);
	return { ...output, stdout, stderr };
}
