import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import path from 'node:path';

import { hasUnclosedContextFileHeader } from '@nao/shared/context-file-header';
import { TESTS_FOLDER } from '@nao/shared/test-paths';
import type {
	ContextGitUnavailableReason,
	FileContentResponse,
	FileContentSearchResponse,
	FileContentSearchResult,
	FileEditabilityGuidance,
	FileEditabilityReason,
	FileTreeEntry,
	FileWriteResponse,
} from '@nao/shared/types';
import { TRPCError } from '@trpc/server';
import { spawn } from 'child_process';
import fs from 'fs/promises';

import type { DBContextDraftFile } from '../db/abstractSchema';
import { isContextBranchOwnedByUser } from '../queries/context-branch-ownership.queries';
import type { DraftOwner } from '../queries/context-draft.queries';
import * as contextDraftQueries from '../queries/context-draft.queries';
import type { ContextRepoState, ResolvedContextRepo } from '../utils/context-repo';
import { getCommittedProjectPaths, getWorktreeProjectRoot, normalizeProjectPath } from '../utils/context-repo';
import type { GitIdentity } from '../utils/git-identity';
import { contextWorktreeLockKey, withKeyedLock } from '../utils/keyed-lock';
import { logger, serializeError } from '../utils/logger';
import { extractRepoTargetFolders } from '../utils/nao-config';
import { getRipgrepPath } from '../utils/ripgrep';
import { assertNoSymlinkInWritePath, canonicalizeWriteRoot, writeFileAtomically } from '../utils/safe-file-write';
import {
	BUILT_IN_EXCLUSION_GLOBS,
	isWithinProjectFolder,
	loadNaoignorePatterns,
	type NaoignoreOptions,
	shouldExcludeEntry,
	toRealPath,
	toVirtualPath,
} from '../utils/tools';
import type { ContextExplorerGitResolution } from './context-explorer-git.service';
import { readCurrentBranch, readDefaultBranch } from './context-explorer-git/git-guards';
import { isProductionOnly } from './draft-context.service';
import { ManagedGithubPublishUncertainError, publishManagedGithubRepositoryUpdate } from './managed-github-repository';
import { getRepoProviderDisplayName } from './review-request-provider';

let publishManagedRepositoryUpdate = publishManagedGithubRepositoryUpdate;

export function __setManagedRepositoryPublisherForTesting(
	publisher: typeof publishManagedGithubRepositoryUpdate | null,
): void {
	publishManagedRepositoryUpdate = publisher ?? publishManagedGithubRepositoryUpdate;
}

const SEARCH_TIMEOUT_MS = 5_000;
export const MAX_SEARCH_FILES = 200;
export const MAX_SEARCH_PREVIEW_LENGTH = 500;
export const MAX_CONTEXT_FILE_SIZE = 1024 * 1024;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const FRONTMATTER_READ_SIZE = 8 * 1024;
/** Context admins manage tests here, while .naoignore keeps them away from the agent. */
const EXPLORER_NAOIGNORE_OPTIONS: NaoignoreOptions = { naoignoreExemptFolders: [TESTS_FOLDER] };
const EDITABLE: FileEditability = { isEditable: true, reason: null, guidance: null };
const SYNCED_SOURCE_FOLDERS = ['repos', 'docs/notion', 'docs/confluence', 'docs/obsidian'];

export interface FileEditability {
	isEditable: boolean;
	reason: FileEditabilityReason | null;
	guidance: FileEditabilityGuidance | null;
}

export interface ContextExplorerFileAccess {
	projectFolder: string;
	git: ContextExplorerGitResolution;
	/** Whose nao draft receives the edits when the project has no context repository. */
	draftOwner: DraftOwner;
	/** Projects in nao's GitHub org are edited in place and every save is pushed straight to main. */
	managedRepository?: { repoFullName: string; author: GitIdentity } | null;
}

type RipgrepMatchEntry = {
	type: 'match';
	data: {
		path: { text: string };
		lines: { text: string };
		line_number: number;
		submatches: unknown[];
	};
};

export async function getFileTree(access: ContextExplorerFileAccess | string): Promise<FileTreeEntry[]> {
	if (typeof access === 'string') {
		return readDirectoryRecursive(access, access);
	}
	const liveEntries = await readDirectoryRecursive(access.projectFolder, access.projectFolder);
	const repo = availableRepo(access.git);
	if (!repo) {
		return liveEntries;
	}
	const worktreeRoot = getWorktreeProjectRoot(repo);
	const worktreeEntries = await readDirectoryRecursive(worktreeRoot, worktreeRoot);
	return mergeFileTrees(worktreeEntries, withoutTrackedFiles(liveEntries, getCommittedProjectPaths(repo)));
}

export async function readFileContent(
	filePath: string,
	access: ContextExplorerFileAccess | string,
): Promise<FileContentResponse> {
	if (typeof access === 'string') {
		const { realPath } = resolveAndValidatePath(filePath, access);
		const contentBuffer = await readValidatedFile(realPath, filePath);
		return {
			content: decodeTextContent(contentBuffer),
			hash: hashContent(contentBuffer),
			isEditable: false,
			reason: 'no-repo',
			guidance: guidanceForReason('no-repo'),
		};
	}
	if (isNaoDraftAccess(access)) {
		return readNaoDraftFileContent(filePath, access);
	}
	const livePath = resolveAndValidatePath(filePath, access.projectFolder).realPath;
	const repo = availableRepo(access.git);
	const trackedPaths = repo
		? getCommittedProjectPaths(repo)
		: access.managedRepository
			? getLiveCommittedPaths(access.projectFolder)
			: new Set<string>();
	const editability =
		(repo && (await readBranchEditability(repo, access))) ??
		getFileEditability(filePath, livePath, access, repo, trackedPaths);
	const readPath = getReadPath(filePath, livePath, repo, trackedPaths);
	const contentBuffer = await readValidatedFile(readPath, filePath);
	return {
		content: decodeTextContent(contentBuffer),
		hash: hashContent(contentBuffer),
		isEditable: editability.isEditable,
		reason: editability.reason,
		guidance: editability.guidance ?? undefined,
	};
}

/**
 * The start of each file, read where the explorer reads it, long enough to hold its frontmatter: a frontmatter that
 * does not close within the first bytes is read to its end. Files that cannot be read are left out.
 */
export async function readFileHeads(
	filePaths: string[],
	access: ContextExplorerFileAccess,
): Promise<{ path: string; content: string }[]> {
	const draftContents = isNaoDraftAccess(access)
		? new Map(
				(await contextDraftQueries.listDraftFiles(access.draftOwner)).map((file) => [file.path, file.content]),
			)
		: new Map<string, string>();
	const repo = availableRepo(access.git);
	const trackedPaths = repo ? getCommittedProjectPaths(repo) : new Set<string>();
	return filePaths.flatMap((filePath) => {
		const draftContent = draftContents.get(normalizeProjectPath(filePath));
		const content = draftContent ?? readHeadAt(filePath, access, repo, trackedPaths);
		return content === null ? [] : [{ path: filePath, content }];
	});
}

export async function writeFileContent(
	filePath: string,
	content: string,
	expectedHash: string,
	access: ContextExplorerFileAccess | string,
): Promise<FileWriteResponse> {
	if (typeof access === 'string') {
		throw new TRPCError({ code: 'FORBIDDEN', message: guidanceForReason('no-repo').message });
	}
	validateExpectedHash(expectedHash);
	const contentBuffer = Buffer.from(content, 'utf-8');
	validateContentBuffer(contentBuffer);

	if (isNaoDraftAccess(access)) {
		return writeNaoDraftFile(filePath, contentBuffer, expectedHash, access);
	}
	if (access.managedRepository) {
		return writeManagedFile(filePath, content, expectedHash, access, access.managedRepository);
	}
	if (access.git.status === 'unavailable') {
		throw new TRPCError({ code: 'FORBIDDEN', message: access.git.message });
	}
	const repo = access.git.repo;
	const worktreeRoot = getWorktreeProjectRoot(repo);
	return withKeyedLock(contextWorktreeLockKey(access.draftOwner.projectId, access.draftOwner.userId), async () => {
		const livePath = resolveAndValidatePath(filePath, access.projectFolder).realPath;
		const trackedPaths = getCommittedProjectPaths(repo);
		await assertBranchEditable(repo, access);
		assertFileEditable(filePath, livePath, access, repo, trackedPaths);
		const { realPath, root } = resolveAndValidatePath(filePath, worktreeRoot);
		const currentContent = await readValidatedFile(realPath, filePath);
		assertExpectedHash(currentContent, expectedHash);

		try {
			writeFileAtomically({
				beforeRename: () => {
					const latestContent = readValidatedContextFileSync(realPath, filePath);
					assertExpectedHash(latestContent, expectedHash);
				},
				content,
				displayPath: filePath,
				root,
				target: realPath,
			});
		} catch (error) {
			throw toFileError(error, filePath);
		}

		return { hash: hashContent(contentBuffer) };
	});
}

export function getFileEditability(
	filePath: string,
	realPath: string,
	access: ContextExplorerFileAccess,
	repo: ResolvedContextRepo | null,
	trackedPaths: Set<string>,
): FileEditability {
	if (access.git.status === 'unavailable' && !access.managedRepository) {
		return unavailableGitEditability(access.git.reason, access.git.message, access.git.repo?.provider);
	}
	const sourceEditability = getSourceEditability(filePath, realPath, access.projectFolder);
	if (sourceEditability) {
		return sourceEditability;
	}
	const projectPath = normalizeProjectPath(filePath);
	if (!trackedPaths.has(projectPath) && (!repo || !isWorktreeDraft(filePath, realPath, repo))) {
		return readOnly('not-tracked', guidanceForReason('not-tracked'));
	}
	return EDITABLE;
}

/** Files that another source produces, so editing them here would be overwritten. */
function getSourceEditability(filePath: string, realPath: string, projectFolder: string): FileEditability | null {
	const projectPath = normalizeProjectPath(filePath);
	if (hasGeneratedFrontmatter(realPath)) {
		const annotationsPath = siblingPathIfExists(filePath, realPath, 'annotations.md');
		if (annotationsPath) {
			return readOnly('generated', {
				message: 'This file is generated by nao sync. Add human notes in annotations.md.',
				actionKind: 'file',
				actionPath: annotationsPath,
				actionLabel: 'Open annotations.md',
			});
		}
		return readOnly('generated', {
			message: 'This file is generated by nao sync. Change its source instead.',
			actionKind: null,
			actionPath: null,
			actionLabel: null,
		});
	}
	if (fsSync.existsSync(`${realPath}.j2`)) {
		return readOnly('rendered-template', {
			message: 'This file is rendered from a Jinja template. Edit the template instead.',
			actionKind: 'file',
			actionPath: `${normalizeVirtualPath(filePath)}.j2`,
			actionLabel: 'Open template',
		});
	}
	if (isSyncedSourcePath(projectPath, projectFolder)) {
		return readOnly('synced-source', null);
	}
	return null;
}

/**
 * Creates a file that exists neither in the live context nor in the user's worktree.
 * It lands in the worktree only, so it reaches the context through the usual commit and review flow.
 */
export async function createDraftFile(
	filePath: string,
	content: string,
	access: ContextExplorerFileAccess,
): Promise<FileWriteResponse> {
	const contentBuffer = Buffer.from(content, 'utf-8');
	validateContentBuffer(contentBuffer);
	if (isNaoDraftAccess(access)) {
		return addNaoDraftFile(filePath, contentBuffer, access);
	}
	if (access.managedRepository) {
		return createManagedFile(filePath, content, access, access.managedRepository);
	}
	if (access.git.status === 'unavailable') {
		throw new TRPCError({ code: 'FORBIDDEN', message: access.git.message });
	}

	await assertBranchEditable(access.git.repo, access);
	const livePath = resolveAndValidatePath(filePath, access.projectFolder).realPath;
	const { realPath, root } = resolveAndValidatePath(filePath, getWorktreeProjectRoot(access.git.repo));
	assertEditability(getSourceEditability(filePath, livePath, access.projectFolder) ?? EDITABLE);
	assertFileDoesNotExist(livePath, filePath);
	assertFileDoesNotExist(realPath, filePath);

	try {
		fsSync.mkdirSync(path.dirname(realPath), { recursive: true });
		writeFileAtomically({
			beforeRename: () => assertFileDoesNotExist(realPath, filePath),
			content,
			displayPath: filePath,
			root,
			target: realPath,
		});
	} catch (error) {
		throw toFileError(error, filePath);
	}

	return { hash: hashContent(contentBuffer) };
}

function isNaoDraftAccess(access: ContextExplorerFileAccess): boolean {
	return !access.managedRepository && access.git.status === 'unavailable' && access.git.reason === 'no-repo';
}

async function readNaoDraftFileContent(
	filePath: string,
	access: ContextExplorerFileAccess,
): Promise<FileContentResponse> {
	const livePath = resolveAndValidatePath(filePath, access.projectFolder).realPath;
	const draftFile = await contextDraftQueries.getDraftFile(access.draftOwner, normalizeProjectPath(filePath));
	const contentBuffer = draftFile
		? Buffer.from(draftFile.content, 'utf-8')
		: await readValidatedFile(livePath, filePath);
	const editability = getNaoDraftEditability(filePath, livePath, access.projectFolder);
	return {
		content: decodeTextContent(contentBuffer),
		hash: hashContent(contentBuffer),
		isEditable: editability.isEditable,
		reason: editability.reason,
		guidance: editability.guidance ?? undefined,
	};
}

/** Saving the production content again removes the file from the draft. */
async function writeNaoDraftFile(
	filePath: string,
	contentBuffer: Buffer,
	expectedHash: string,
	access: ContextExplorerFileAccess,
): Promise<FileWriteResponse> {
	const livePath = resolveAndValidatePath(filePath, access.projectFolder).realPath;
	assertEditability(getNaoDraftEditability(filePath, livePath, access.projectFolder));
	const projectPath = normalizeProjectPath(filePath);
	const draftFile = await contextDraftQueries.getDraftFile(access.draftOwner, projectPath);
	const liveContent = fsSync.existsSync(livePath) ? await readValidatedFile(livePath, filePath) : null;
	const currentContent = draftFile ? Buffer.from(draftFile.content, 'utf-8') : liveContent;
	if (!currentContent) {
		throw new TRPCError({ code: 'NOT_FOUND', message: `File not found: ${filePath}` });
	}
	assertExpectedHash(currentContent, expectedHash);

	const isSaved = liveContent?.equals(contentBuffer)
		? await removeNaoDraftFileUnlessChanged(access.draftOwner, projectPath, draftFile)
		: await contextDraftQueries.saveDraftFile(
				access.draftOwner,
				{
					path: projectPath,
					content: contentBuffer.toString('utf-8'),
					baseHash: liveContent ? hashContent(liveContent) : null,
				},
				draftFile?.content ?? null,
			);
	if (!isSaved) {
		throw fileChangedError();
	}
	return { hash: hashContent(contentBuffer) };
}

async function removeNaoDraftFileUnlessChanged(
	owner: DraftOwner,
	projectPath: string,
	draftFile: DBContextDraftFile | null,
): Promise<boolean> {
	return !draftFile || contextDraftQueries.deleteDraftFileIfUnchanged(owner, projectPath, draftFile.content);
}

async function addNaoDraftFile(
	filePath: string,
	contentBuffer: Buffer,
	access: ContextExplorerFileAccess,
): Promise<FileWriteResponse> {
	const livePath = resolveAndValidatePath(filePath, access.projectFolder).realPath;
	assertEditability(getNaoDraftEditability(filePath, livePath, access.projectFolder));
	assertFileDoesNotExist(livePath, filePath);
	const added = await contextDraftQueries.addDraftFile(access.draftOwner, {
		path: normalizeProjectPath(filePath),
		content: contentBuffer.toString('utf-8'),
	});
	if (!added) {
		throw new TRPCError({ code: 'CONFLICT', message: `A file already exists at ${filePath}.` });
	}
	return { hash: hashContent(contentBuffer) };
}

/** Folders `nao sync` replaces, among them the folders the repositories' targets are synced to. */
function isSyncedSourcePath(projectPath: string, projectFolder: string): boolean {
	return [...SYNCED_SOURCE_FOLDERS, ...extractRepoTargetFolders(projectFolder)].some((folder) =>
		projectPath.startsWith(`${folder}/`),
	);
}

function getNaoDraftEditability(filePath: string, livePath: string, projectFolder: string): FileEditability {
	const sourceEditability = getSourceEditability(filePath, livePath, projectFolder);
	if (sourceEditability) {
		return sourceEditability;
	}
	if (isProductionOnly(normalizeProjectPath(filePath))) {
		return readOnly('production-only', null);
	}
	return EDITABLE;
}

function getReadPath(
	filePath: string,
	livePath: string,
	repo: ResolvedContextRepo | null,
	trackedPaths: Set<string>,
): string {
	return repo && shouldReadFromWorktree(filePath, repo, trackedPaths)
		? resolveAndValidatePath(filePath, getWorktreeProjectRoot(repo)).realPath
		: livePath;
}

function shouldReadFromWorktree(filePath: string, repo: ResolvedContextRepo, trackedPaths: Set<string>): boolean {
	if (trackedPaths.has(normalizeProjectPath(filePath))) {
		return true;
	}
	const worktreePath = resolveAndValidatePath(filePath, getWorktreeProjectRoot(repo)).realPath;
	return fsSync.lstatSync(worktreePath, { throwIfNoEntry: false })?.isFile() ?? false;
}

function readHeadAt(
	filePath: string,
	access: ContextExplorerFileAccess,
	repo: ResolvedContextRepo | null,
	trackedPaths: Set<string>,
): string | null {
	try {
		const livePath = resolveAndValidatePath(filePath, access.projectFolder).realPath;
		const readPath = getReadPath(filePath, livePath, repo, trackedPaths);
		const head = readFileHead(readPath);
		return head !== null && hasUnclosedContextFileHeader(head)
			? readValidatedContextFileSync(readPath, filePath).toString('utf-8')
			: head;
	} catch {
		return null;
	}
}

/** A file the user created in their worktree that the live context does not have yet. */
function isWorktreeDraft(filePath: string, livePath: string, repo: ResolvedContextRepo): boolean {
	if (fsSync.existsSync(livePath)) {
		return false;
	}
	const worktreePath = resolveAndValidatePath(filePath, getWorktreeProjectRoot(repo)).realPath;
	return fsSync.lstatSync(worktreePath, { throwIfNoEntry: false })?.isFile() ?? false;
}

function assertFileDoesNotExist(filePath: string, displayPath: string): void {
	if (fsSync.lstatSync(filePath, { throwIfNoEntry: false })) {
		throw new TRPCError({ code: 'CONFLICT', message: `A file already exists at ${displayPath}.` });
	}
}

export function assertFileEditable(
	filePath: string,
	realPath: string,
	access: ContextExplorerFileAccess,
	repo: ResolvedContextRepo | null,
	trackedPaths: Set<string>,
): void {
	assertEditability(getFileEditability(filePath, realPath, access, repo, trackedPaths));
}

async function assertBranchEditable(repo: ResolvedContextRepo, access: ContextExplorerFileAccess): Promise<void> {
	const editability = await readBranchEditability(repo, access);
	if (editability) {
		assertEditability(editability);
	}
}

/** A branch of another user is only shown, as its edits could not be committed to it. */
async function readBranchEditability(
	repo: ResolvedContextRepo,
	access: ContextExplorerFileAccess,
): Promise<FileEditability | null> {
	const branch = readCurrentBranch(repo);
	if (!branch || branch === readDefaultBranch(repo)) {
		return null;
	}
	const { projectId, userId } = access.draftOwner;
	if (await isContextBranchOwnedByUser(projectId, branch, userId)) {
		return null;
	}
	return readOnly('branch-of-others', guidanceForReason('branch-of-others'));
}

function assertEditability(editability: FileEditability): void {
	if (editability.isEditable) {
		return;
	}
	throw new TRPCError({
		code: 'FORBIDDEN',
		message: editability.guidance?.message ?? 'This file is read-only.',
	});
}

async function createManagedFile(
	filePath: string,
	content: string,
	access: ContextExplorerFileAccess,
	managedRepository: { repoFullName: string; author: GitIdentity },
): Promise<FileWriteResponse> {
	const { realPath, root } = resolveAndValidatePath(filePath, access.projectFolder);
	const sourceEditability = getSourceEditability(filePath, realPath, access.projectFolder);
	if (sourceEditability) {
		assertEditability(sourceEditability);
	}
	return withKeyedLock(`managed-context-write:${root}`, async () => {
		assertFileDoesNotExist(realPath, filePath);
		try {
			fsSync.mkdirSync(path.dirname(realPath), { recursive: true });
			writeFileAtomically({
				beforeRename: () => assertFileDoesNotExist(realPath, filePath),
				content,
				displayPath: filePath,
				root,
				target: realPath,
			});
		} catch (error) {
			throw toFileError(error, filePath);
		}
		const projectPath = normalizeProjectPath(filePath);
		try {
			await publishManagedRepositoryUpdate({
				projectDir: access.projectFolder,
				repoFullName: managedRepository.repoFullName,
				paths: [projectPath],
				message: `Add ${projectPath}`,
				author: managedRepository.author,
			});
		} catch (error) {
			const isUncertain = error instanceof ManagedGithubPublishUncertainError;
			if (!isUncertain) {
				fsSync.rmSync(realPath, { force: true });
			}
			logger.error(`Failed to publish context file ${projectPath}`, {
				source: 'system',
				context: { repoFullName: managedRepository.repoFullName, error: serializeError(error) },
			});
			throw new TRPCError({
				code: 'INTERNAL_SERVER_ERROR',
				message: isUncertain
					? 'GitHub did not confirm the publish. Your change is saved locally and will be included in the next publish.'
					: 'Your change could not be published, so it was not saved. Please try again.',
			});
		}
		return { hash: hashContent(Buffer.from(content, 'utf-8')) };
	});
}

async function writeManagedFile(
	filePath: string,
	content: string,
	expectedHash: string,
	access: ContextExplorerFileAccess,
	managedRepository: { repoFullName: string; author: GitIdentity },
): Promise<FileWriteResponse> {
	const { realPath, root } = resolveAndValidatePath(filePath, access.projectFolder);
	assertFileEditable(filePath, realPath, access, null, getLiveCommittedPaths(access.projectFolder));
	return withKeyedLock(`managed-context-write:${root}`, async () => {
		const previousContent = await readValidatedFile(realPath, filePath);
		assertExpectedHash(previousContent, expectedHash);
		const writeContent = (nextContent: string) => {
			writeFileAtomically({ content: nextContent, displayPath: filePath, root, target: realPath });
		};
		try {
			writeContent(content);
		} catch (error) {
			throw toFileError(error, filePath);
		}
		const projectPath = normalizeProjectPath(filePath);
		try {
			await publishManagedRepositoryUpdate({
				projectDir: access.projectFolder,
				repoFullName: managedRepository.repoFullName,
				paths: [projectPath],
				message: `Update ${projectPath}`,
				author: managedRepository.author,
			});
		} catch (error) {
			const isUncertain = error instanceof ManagedGithubPublishUncertainError;
			if (!isUncertain) {
				writeContent(previousContent.toString('utf-8'));
			}
			logger.error(`Failed to publish context file ${projectPath}`, {
				source: 'system',
				context: { repoFullName: managedRepository.repoFullName, error: serializeError(error) },
			});
			throw new TRPCError({
				code: 'INTERNAL_SERVER_ERROR',
				message: isUncertain
					? 'GitHub did not confirm the publish. Your change is saved locally and will be included in the next publish.'
					: 'Your change could not be published, so it was not saved. Please try again.',
			});
		}
		return { hash: hashContent(Buffer.from(content, 'utf-8')) };
	});
}

function getLiveCommittedPaths(projectFolder: string): Set<string> {
	return getCommittedProjectPaths({ worktreeRoot: projectFolder, projectPrefix: '' });
}

/**
 * Searches the context with its `.naoignore` rules, then each exempt folder without them, so search
 * shows the same files as the explorer tree. An exempt folder is searched from the project root and
 * narrowed by a glob: ripgrep follows a symlink given as the search path, never one it walks into.
 */
export async function searchFileContents(
	query: string,
	access: ContextExplorerFileAccess | string,
): Promise<FileContentSearchResponse> {
	if (typeof access === 'string') {
		return searchFolder(query, access);
	}
	const repo = availableRepo(access.git);
	if (!repo) {
		return searchFolder(query, access.projectFolder);
	}
	const worktreeRoot = getWorktreeProjectRoot(repo);
	const trackedPaths = getCommittedProjectPaths(repo);
	const isLiveOnly = (virtualPath: string) => !shouldReadFromWorktree(virtualPath, repo, trackedPaths);
	const [worktree, live] = await Promise.all([
		searchFolder(query, worktreeRoot),
		searchFolder(query, access.projectFolder, isLiveOnly),
	]);
	const results = [...worktree.results, ...live.results];
	return {
		results: results.slice(0, MAX_SEARCH_FILES),
		truncated: worktree.truncated || live.truncated || results.length > MAX_SEARCH_FILES,
	};
}

async function searchFolder(
	query: string,
	projectFolder: string,
	includePath: (virtualPath: string) => boolean = () => true,
): Promise<FileContentSearchResponse> {
	const exemptFolders = (EXPLORER_NAOIGNORE_OPTIONS.naoignoreExemptFolders ?? []).filter((folder) =>
		fsSync.existsSync(path.join(projectFolder, folder)),
	);
	const [contextSearch, ...exemptFolderSearches] = await Promise.all([
		runContentSearch(
			getRipgrepPath(),
			buildSearchArguments(query, projectFolder, loadNaoignorePatterns(projectFolder)),
			projectFolder,
			includePath,
		),
		...exemptFolders.map((folder) =>
			runContentSearch(
				getRipgrepPath(),
				buildSearchArguments(query, '.', [], folder),
				projectFolder,
				includePath,
			),
		),
	]);
	const results = [
		...contextSearch.results.filter((result) => !isInFolders(result.path, exemptFolders)),
		...exemptFolderSearches.flatMap((search) => search.results),
	];
	return {
		results: results.slice(0, MAX_SEARCH_FILES),
		truncated:
			results.length > MAX_SEARCH_FILES ||
			[contextSearch, ...exemptFolderSearches].some((search) => search.truncated),
	};
}

function buildSearchArguments(
	query: string,
	searchPath: string,
	naoignorePatterns: string[],
	onlyFolder?: string,
): string[] {
	const args = [
		'--json',
		'--no-heading',
		'--line-number',
		'--fixed-strings',
		'--ignore-case',
		'--hidden',
		'--no-ignore',
		'--max-count',
		'10',
		'--max-filesize',
		'1M',
		'--max-columns',
		String(MAX_SEARCH_PREVIEW_LENGTH),
		'--max-columns-preview',
	];

	if (onlyFolder) {
		args.push('--glob', `${onlyFolder}/**`);
	}

	for (const exclusionGlob of BUILT_IN_EXCLUSION_GLOBS) {
		args.push('--glob', exclusionGlob);
	}

	for (const ignorePattern of naoignorePatterns) {
		const cleanPattern = ignorePattern.endsWith('/') ? ignorePattern.slice(0, -1) : ignorePattern;
		args.push('--glob', `!${cleanPattern}`);
		args.push('--glob', `!${cleanPattern}/**`);
	}

	args.push('--regexp', query);
	args.push('--', searchPath);
	return args;
}

function isInFolders(virtualPath: string, folders: string[]): boolean {
	return folders.some((folder) => virtualPath === `/${folder}` || virtualPath.startsWith(`/${folder}/`));
}

function runContentSearch(
	ripgrepPath: string,
	args: string[],
	projectFolder: string,
	includePath: (virtualPath: string) => boolean,
): Promise<FileContentSearchResponse> {
	return new Promise((resolve, reject) => {
		const results = new Map<string, FileContentSearchResult>();
		const ripgrep = spawn(ripgrepPath, args, {
			cwd: projectFolder,
			env: { ...process.env },
		});
		let stdoutBuffer = '';
		let stderr = '';
		let settled = false;
		let truncated = false;

		const finish = () => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timeout);
			resolve({ results: [...results.values()], truncated });
		};

		const fail = (error: Error) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timeout);
			reject(error);
		};

		const collectLine = (line: string) => {
			if (!line.trim() || settled) {
				return;
			}

			try {
				const entry = JSON.parse(line) as RipgrepMatchEntry;
				if (entry.type !== 'match') {
					return;
				}

				const filePath = path.resolve(projectFolder, entry.data.path.text);
				if (!isWithinProjectFolder(filePath, projectFolder, EXPLORER_NAOIGNORE_OPTIONS)) {
					return;
				}

				const virtualPath = toVirtualPath(filePath, projectFolder, EXPLORER_NAOIGNORE_OPTIONS);
				if (!includePath(virtualPath)) {
					return;
				}
				const existing = results.get(virtualPath);
				if (existing) {
					existing.count += entry.data.submatches.length;
					return;
				}

				if (results.size >= MAX_SEARCH_FILES) {
					truncated = true;
					ripgrep.kill();
					finish();
					return;
				}

				results.set(virtualPath, {
					path: virtualPath,
					count: entry.data.submatches.length,
					line: entry.data.line_number,
					text: entry.data.lines.text.trim(),
				});
			} catch {
				return;
			}
		};

		const flushCompleteLines = () => {
			const lines = stdoutBuffer.split('\n');
			stdoutBuffer = lines.pop() ?? '';
			for (const line of lines) {
				collectLine(line);
			}
		};

		const timeout = setTimeout(() => {
			truncated = true;
			ripgrep.kill();
			finish();
		}, SEARCH_TIMEOUT_MS);

		ripgrep.stdout.on('data', (data) => {
			stdoutBuffer += data.toString();
			flushCompleteLines();
		});

		ripgrep.stderr.on('data', (data) => {
			stderr += data.toString();
		});

		ripgrep.on('close', (code) => {
			collectLine(stdoutBuffer);
			if (code === 2) {
				fail(new Error(`ripgrep error: ${stderr}`));
				return;
			}
			finish();
		});

		ripgrep.on('error', (error) => {
			fail(new Error(`Failed to run ripgrep: ${error.message}`));
		});
	});
}

async function readDirectoryRecursive(dirPath: string, projectFolder: string): Promise<FileTreeEntry[]> {
	const dirEntries = await fs.readdir(dirPath, { withFileTypes: true });

	const parentRelativePath = path.relative(projectFolder, dirPath);
	const filtered = dirEntries.filter(
		(entry) => !shouldExcludeEntry(entry.name, parentRelativePath, projectFolder, EXPLORER_NAOIGNORE_OPTIONS),
	);

	const entries: FileTreeEntry[] = [];

	for (const entry of filtered) {
		const fullPath = path.join(dirPath, entry.name);
		const virtualPath = '/' + path.relative(projectFolder, fullPath);

		if (entry.isDirectory()) {
			const children = await readDirectoryRecursive(fullPath, projectFolder);
			entries.push({
				name: entry.name,
				path: virtualPath,
				type: 'directory',
				children,
			});
		} else if (entry.isFile()) {
			entries.push({
				name: entry.name,
				path: virtualPath,
				type: 'file',
			});
		}
	}

	entries.sort(compareTreeEntries);

	return entries;
}

function mergeFileTrees(primary: FileTreeEntry[], secondary: FileTreeEntry[]): FileTreeEntry[] {
	const merged = new Map(primary.map((entry) => [entry.path, entry]));
	for (const entry of secondary) {
		const existing = merged.get(entry.path);
		if (!existing) {
			merged.set(entry.path, entry);
		} else if (existing.type === 'directory' && entry.type === 'directory') {
			merged.set(entry.path, {
				...existing,
				children: mergeFileTrees(existing.children ?? [], entry.children ?? []),
			});
		}
	}
	return [...merged.values()].sort(compareTreeEntries);
}

function withoutTrackedFiles(entries: FileTreeEntry[], trackedPaths: Set<string>): FileTreeEntry[] {
	return entries.flatMap((entry) => {
		if (entry.type === 'file') {
			return trackedPaths.has(normalizeProjectPath(entry.path)) ? [] : [entry];
		}
		const children = withoutTrackedFiles(entry.children ?? [], trackedPaths);
		return children.length > 0 ? [{ ...entry, children }] : [];
	});
}

export function compareTreeEntries(a: FileTreeEntry, b: FileTreeEntry): number {
	if (a.type === b.type) {
		return a.name.localeCompare(b.name);
	}
	return a.type === 'directory' ? -1 : 1;
}

export function resolveAndValidatePath(
	virtualPath: string,
	projectFolder: string,
	options: { allowGeneratedMetadata?: boolean } = {},
): { realPath: string; root: string } {
	try {
		const root = canonicalizeWriteRoot(projectFolder);
		const realPath = toRealPath(virtualPath, root, {
			...EXPLORER_NAOIGNORE_OPTIONS,
			...options,
			resolveSymlinks: false,
		});
		assertNoSymlinkInWritePath(root, realPath, virtualPath);
		return { realPath, root };
	} catch (error) {
		throw toFileError(error, virtualPath);
	}
}

async function readValidatedFile(filePath: string, displayPath: string): Promise<Buffer> {
	let fileHandle;
	try {
		fileHandle = await fs.open(filePath, fsSync.constants.O_RDONLY | fsSync.constants.O_NOFOLLOW);
		const stat = await fileHandle.stat();
		assertRegularFile(stat);
		assertFileSize(stat.size);
		const content = await fileHandle.readFile();
		validateContentBuffer(content);
		return content;
	} catch (error) {
		throw toFileError(error, displayPath);
	} finally {
		await fileHandle?.close();
	}
}

export function readValidatedContextFileSync(filePath: string, displayPath: string): Buffer {
	let fileDescriptor: number | null = null;
	try {
		fileDescriptor = fsSync.openSync(filePath, fsSync.constants.O_RDONLY | fsSync.constants.O_NOFOLLOW);
		const stat = fsSync.fstatSync(fileDescriptor);
		assertRegularFile(stat);
		assertFileSize(stat.size);
		const content = fsSync.readFileSync(fileDescriptor);
		validateContentBuffer(content);
		return content;
	} catch (error) {
		throw toFileError(error, displayPath);
	} finally {
		if (fileDescriptor !== null) {
			fsSync.closeSync(fileDescriptor);
		}
	}
}

export function validateContentBuffer(content: Buffer): void {
	assertFileSize(content.byteLength);
	if (content.includes(0)) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'Binary files cannot be opened in the file explorer.' });
	}
	decodeTextContent(content);
}

export function decodeTextContent(content: Buffer): string {
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(content);
	} catch {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: 'Only valid UTF-8 text files can be opened in the file explorer.',
		});
	}
}

function assertRegularFile(stat: fsSync.Stats): void {
	if (!stat.isFile()) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only regular files can be opened in the file explorer.' });
	}
}

function assertFileSize(size: number): void {
	if (size > MAX_CONTEXT_FILE_SIZE) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'File is too large (max 1 MB).' });
	}
}

function validateExpectedHash(expectedHash: string): void {
	if (!SHA256_PATTERN.test(expectedHash)) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'The expected file hash is invalid.' });
	}
}

function assertExpectedHash(content: Buffer, expectedHash: string): void {
	if (hashContent(content) !== expectedHash) {
		throw fileChangedError();
	}
}

function fileChangedError(): TRPCError {
	return new TRPCError({
		code: 'CONFLICT',
		message: 'This file changed on disk. Reload it before saving your changes.',
	});
}

export function hashContent(content: Buffer): string {
	return createHash('sha256').update(content).digest('hex');
}

function hasGeneratedFrontmatter(filePath: string): boolean {
	const prefix = readFileHead(filePath);
	if (prefix === null || (!prefix.startsWith('---\n') && !prefix.startsWith('---\r\n'))) {
		return false;
	}
	const frontmatter = prefix.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
	return frontmatter?.split(/\r?\n/).some((line) => /^type:\s*generated\s*$/.test(line.trim())) ?? false;
}

function readFileHead(filePath: string): string | null {
	let fileDescriptor: number | null = null;
	try {
		fileDescriptor = fsSync.openSync(filePath, fsSync.constants.O_RDONLY | fsSync.constants.O_NOFOLLOW);
		const buffer = Buffer.alloc(FRONTMATTER_READ_SIZE);
		const bytesRead = fsSync.readSync(fileDescriptor, buffer, 0, buffer.byteLength, 0);
		return buffer.subarray(0, bytesRead).toString('utf-8');
	} catch {
		return null;
	} finally {
		if (fileDescriptor !== null) {
			fsSync.closeSync(fileDescriptor);
		}
	}
}

function availableRepo(resolution: ContextExplorerGitResolution): ResolvedContextRepo | null {
	return resolution.status === 'available' ? resolution.repo : null;
}

function unavailableGitEditability(
	reason: ContextGitUnavailableReason,
	message: string,
	provider?: ContextRepoState['provider'],
): FileEditability {
	return readOnly(reason, { ...guidanceForReason(reason, provider), message });
}

function readOnly(reason: FileEditabilityReason, guidance: FileEditabilityGuidance | null): FileEditability {
	return { isEditable: false, reason, guidance };
}

/** Files only production may change are read-only without a note: there is nothing for the user to do about them. */
type GuidedEditabilityReason = Exclude<FileEditabilityReason, 'production-only'>;

function guidanceForReason(
	reason: GuidedEditabilityReason,
	provider?: ContextRepoState['provider'],
): FileEditabilityGuidance {
	const providerName = getRepoProviderDisplayName(provider);
	const guidance: Record<GuidedEditabilityReason, FileEditabilityGuidance> = {
		'github-unavailable': {
			message: `${providerName} is not configured for this instance.`,
			actionKind: 'route',
			actionPath: '/settings/git',
			actionLabel: 'Open Git settings',
		},
		'git-unavailable': {
			message: 'Git is temporarily unavailable.',
			actionKind: null,
			actionPath: null,
			actionLabel: null,
		},
		'repository-mismatch': {
			message: "The connected repository does not match the live project's Git repository.",
			actionKind: 'route',
			actionPath: '/settings/git',
			actionLabel: 'Open Git settings',
		},
		'no-token': {
			message: `Connect your ${providerName} account to edit context files.`,
			actionKind: 'route',
			actionPath: '/settings/git',
			actionLabel: `Connect ${providerName} account`,
		},
		'no-repo': {
			message: 'No context repository is connected. Connect one in Git settings to edit context files.',
			actionKind: 'route',
			actionPath: '/settings/git',
			actionLabel: 'Open Git settings',
		},
		'unsupported-provider': {
			message: 'The connected repository provider is not supported by the context explorer.',
			actionKind: 'route',
			actionPath: '/settings/git',
			actionLabel: 'Open Git settings',
		},
		'project-not-found': {
			message: 'No tracked nao_config.yaml was found in the connected repository.',
			actionKind: null,
			actionPath: null,
			actionLabel: null,
		},
		'project-ambiguous': {
			message: 'Multiple nao projects were found in the connected repository.',
			actionKind: null,
			actionPath: null,
			actionLabel: null,
		},
		generated: {
			message: 'This file is generated by nao sync.',
			actionKind: null,
			actionPath: null,
			actionLabel: null,
		},
		'rendered-template': {
			message: 'This file is rendered from a Jinja template.',
			actionKind: null,
			actionPath: null,
			actionLabel: null,
		},
		'synced-source': {
			message: 'This path is replaced by nao sync. Change its source in nao_config.yaml.',
			actionKind: 'file',
			actionPath: '/nao_config.yaml',
			actionLabel: 'Open nao_config.yaml',
		},
		'not-tracked': {
			message:
				"This file can't be edited because it isn't in the connected repository. Add it there to make it editable.",
			actionKind: null,
			actionPath: null,
			actionLabel: null,
		},
		'branch-of-others': {
			message: 'This branch belongs to another user, so it is read-only here. Switch to one of yours to edit.',
			actionKind: null,
			actionPath: null,
			actionLabel: null,
		},
	};
	return guidance[reason];
}

function siblingPathIfExists(filePath: string, realPath: string, siblingName: string): string | null {
	const sibling = path.join(path.dirname(realPath), siblingName);
	if (!fsSync.existsSync(sibling)) {
		return null;
	}
	const virtualDirectory = path.posix.dirname(normalizeVirtualPath(filePath));
	return path.posix.join(virtualDirectory, siblingName);
}

function normalizeVirtualPath(filePath: string): string {
	return `/${normalizeProjectPath(filePath)}`;
}

function toFileError(error: unknown, filePath: string): TRPCError {
	if (error instanceof TRPCError) {
		return error;
	}

	const code = (error as NodeJS.ErrnoException).code;
	if (code === 'ENOENT') {
		return new TRPCError({ code: 'NOT_FOUND', message: `File not found: ${filePath}` });
	}
	if (code === 'ELOOP' || code === 'EMLINK') {
		return new TRPCError({ code: 'FORBIDDEN', message: `Access denied for path: ${filePath}` });
	}

	const message = error instanceof Error ? error.message : '';
	if (
		message.includes('outside the project folder') ||
		message.includes('outside the repository') ||
		message.includes('protected .git metadata') ||
		message.includes('protected environment file') ||
		message.includes('excluded directory') ||
		message.includes('ignored by .naoignore') ||
		message.includes('symlink')
	) {
		return new TRPCError({ code: 'FORBIDDEN', message, cause: error });
	}

	return new TRPCError({ code: 'BAD_REQUEST', message: message || `Unable to access file: ${filePath}` });
}
