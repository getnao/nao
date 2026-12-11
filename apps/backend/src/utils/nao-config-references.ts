import fs from 'node:fs';
import path from 'node:path';

import yaml from 'js-yaml';

import { logger } from './logger';
import { PathEscapeError } from './security-errors';

const MAX_CONFIG_NODES = 100_000;
const FILE_REFERENCE_KEY = 'from_file';
const SECRET_REFERENCE_PATTERN = /\{\{\s*(?:env|aws|k8s)\(/;
const HIDDEN_PATH_ERROR = 'it is a dotfile or sits in a dot folder, which cannot be read';
const UNRESOLVED = Symbol('unresolved file reference');
const MAX_TRACKED_LINK_HOPS = 8;

type FileReference = { [FILE_REFERENCE_KEY]: string };
type Resolution = { projectFolder: string; remainingNodes: number; referencedFiles: Set<string> };

/**
 * Replaces each `{ from_file: <path> }` value of a parsed nao_config.yaml by the content of that file of the project,
 * under the rules of the CLI (`nao_core/config/file_references.py`). A reference the CLI would refuse is left out with
 * a warning, as the backend reads the config leniently. A config larger than MAX_CONFIG_NODES is refused whole.
 */
export function resolveFileReferences(node: unknown, projectFolder: string): unknown {
	return resolveFileReferencesWithPaths(node, projectFolder).resolved;
}

export function resolveFileReferencesWithPaths(
	node: unknown,
	projectFolder: string,
): { resolved: unknown; referencedFiles: string[] } {
	const resolution: Resolution = { projectFolder, remainingNodes: MAX_CONFIG_NODES, referencedFiles: new Set() };
	spendNodes(node, resolution);
	const resolved = resolveNode(node, resolution);
	return {
		resolved: resolved === UNRESOLVED ? null : resolved,
		referencedFiles: [...resolution.referencedFiles],
	};
}

export function holdsFileReference(node: unknown): boolean {
	return someNode(node, isFileReference);
}

/** The `from_file` paths of a parsed nao_config.yaml that try to leave the project, which no project ever needs. */
export function listEscapingFileReferences(node: unknown): string[] {
	const escaping: string[] = [];
	someNode(node, (candidate) => {
		if (isFileReference(candidate) && escapesProject(candidate[FILE_REFERENCE_KEY])) {
			escaping.push(candidate[FILE_REFERENCE_KEY]);
		}
		return false;
	});
	return escaping;
}

/**
 * The real path of a file of the project named in nao_config.yaml, refused when it leads out of the project or to a
 * dotfile. Throws the reason, worded to follow the file name.
 */
export function resolveProjectFile(file: string, projectFolder: string): string {
	const relativeFile = file.trim();
	if (relativeFile === '' || relativeFile.includes('\\')) {
		throw new Error("it must be a relative path with forward slashes and no '..'");
	}
	if (escapesProject(relativeFile)) {
		throw new PathEscapeError("it must be a relative path with forward slashes and no '..'", relativeFile);
	}
	const segments = relativeFile.split('/');
	if (hasHiddenSegment(segments)) {
		throw new Error(HIDDEN_PATH_ERROR);
	}

	const projectRoot = fs.realpathSync(projectFolder);
	const filePath = fs.realpathSync(path.resolve(projectRoot, relativeFile));
	const relativePath = path.relative(projectRoot, filePath);
	if (relativePath === '' || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
		throw new PathEscapeError('it points outside the project', relativeFile);
	}
	if (hasHiddenSegment(relativePath.split(path.sep))) {
		throw new Error(HIDDEN_PATH_ERROR);
	}
	return filePath;
}

function resolveNode(node: unknown, resolution: Resolution): unknown {
	if (isFileReference(node)) {
		const content = readReferencedFile(node[FILE_REFERENCE_KEY], resolution);
		spendNodes(content, resolution);
		return content;
	}
	if (Array.isArray(node)) {
		return node.map((item) => resolveNode(item, resolution)).filter((item) => item !== UNRESOLVED);
	}
	if (!isPlainRecord(node)) {
		return node;
	}
	const entries = Object.entries(node).map(([key, value]) => [key, resolveNode(value, resolution)] as const);
	return Object.fromEntries(entries.filter(([, value]) => value !== UNRESOLVED));
}

/**
 * A YAML alias is parsed into one shared object, which a walk visits again at each of its uses: a few lines of
 * nested aliases expand into billions of nodes. The config is refused before any walk that would visit them all.
 */
function spendNodes(node: unknown, resolution: Resolution): void {
	resolution.remainingNodes -= countWalkedNodes(node, new Map());
	if (resolution.remainingNodes < 0) {
		throw new Error(
			`nao_config.yaml holds more than ${MAX_CONFIG_NODES} values, once its YAML aliases and its ${FILE_REFERENCE_KEY} files are expanded`,
		);
	}
}

/** A node met again while it is being counted is an alias to one of its own parents, which no walk can finish. */
function countWalkedNodes(node: unknown, counted: Map<unknown, number>): number {
	if (!isContainer(node)) {
		return 1;
	}
	const known = counted.get(node);
	if (known !== undefined) {
		return known;
	}
	counted.set(node, Infinity);
	const count = childrenOf(node).reduce<number>((total, child) => total + countWalkedNodes(child, counted), 1);
	counted.set(node, count);
	return count;
}

function readReferencedFile(file: string, resolution: Resolution): unknown {
	try {
		const value = yaml.load(fs.readFileSync(resolveTrackedProjectFile(file, resolution), 'utf-8'));
		if (someNode(value, isSecretReference)) {
			throw new Error('it holds a secret reference, which only nao_config.yaml itself can use');
		}
		if (holdsFileReference(value)) {
			throw new Error(`it holds another ${FILE_REFERENCE_KEY} reference, which is not supported`);
		}
		return value;
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		logger.warn(`Ignoring ${FILE_REFERENCE_KEY} '${file}' of nao_config.yaml: ${reason}`, { source: 'system' });
		return UNRESOLVED;
	}
}

/**
 * Records what the config cache watches for a reference, never reading outside the project: every symlink of the
 * written path, followed hop by hop while it stays a visible project path, then the plain or missing entry it reaches
 * (all by their own metadata), so retargeting or creating any of them is noticed even while the reference is refused.
 */
function resolveTrackedProjectFile(file: string, resolution: Resolution): string {
	trackWrittenPath(file, resolution);
	const filePath = resolveProjectFile(file, resolution.projectFolder);
	resolution.referencedFiles.add(filePath);
	return filePath;
}

function trackWrittenPath(file: string, resolution: Resolution): void {
	const relativeFile = file.trim();
	if (relativeFile === '' || relativeFile.includes('\\') || escapesProject(relativeFile)) {
		return;
	}
	const projectRoot = realProjectRoot(resolution.projectFolder);
	let pendingSegments = relativeFile.split('/');
	let entryPath = projectRoot;
	let hops = 0;
	while (pendingSegments.length > 0) {
		entryPath = path.join(entryPath, pendingSegments.shift()!);
		const kind = entryKind(entryPath);
		if (kind === 'plain') {
			continue;
		}
		resolution.referencedFiles.add(entryPath);
		const target =
			kind === 'link' && hops++ < MAX_TRACKED_LINK_HOPS ? linkTargetInProject(entryPath, projectRoot) : null;
		if (target === null) {
			return;
		}
		entryPath = projectRoot;
		pendingSegments = [...target, ...pendingSegments];
	}
	resolution.referencedFiles.add(entryPath);
}

function entryKind(entryPath: string): 'plain' | 'link' | 'missing' {
	try {
		return fs.lstatSync(entryPath).isSymbolicLink() ? 'link' : 'plain';
	} catch {
		return 'missing';
	}
}

/** The segments of a link's target within the project, or null when it leaves the project or reaches a dotfile. */
function linkTargetInProject(linkPath: string, projectRoot: string): string[] | null {
	const relativeTarget = path.relative(projectRoot, path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath)));
	if (relativeTarget === '' || relativeTarget.startsWith('..') || path.isAbsolute(relativeTarget)) {
		return null;
	}
	const segments = relativeTarget.split(path.sep);
	return hasHiddenSegment(segments) ? null : segments;
}

function realProjectRoot(projectFolder: string): string {
	try {
		return fs.realpathSync(projectFolder);
	} catch {
		return projectFolder;
	}
}

function escapesProject(file: string): boolean {
	const trimmed = file.trim();
	return trimmed.startsWith('/') || trimmed.split('/').includes('..');
}

/** Checked on the path as written and on the file it leads to, as a link could hide a dotfile behind another name. */
function hasHiddenSegment(segments: string[]): boolean {
	return segments.some((segment) => segment.startsWith('.') && segment !== '.');
}

/** Checked on parsed strings, as a YAML escape would hide the reference from a check of the file's text. */
function isSecretReference(node: unknown): boolean {
	return typeof node === 'string' && SECRET_REFERENCE_PATTERN.test(node);
}

/** Visits a node shared through YAML aliases once, whatever the number of its uses. */
function someNode(node: unknown, predicate: (node: unknown) => boolean, visited = new Set<unknown>()): boolean {
	if (predicate(node)) {
		return true;
	}
	if (!isContainer(node) || visited.has(node)) {
		return false;
	}
	visited.add(node);
	return childrenOf(node).some((child) => someNode(child, predicate, visited));
}

function childrenOf(node: unknown[] | Record<string, unknown>): unknown[] {
	return Array.isArray(node) ? node : Object.entries(node).flat();
}

function isContainer(node: unknown): node is unknown[] | Record<string, unknown> {
	return Array.isArray(node) || isPlainRecord(node);
}

function isFileReference(node: unknown): node is FileReference {
	return isPlainRecord(node) && Object.keys(node).length === 1 && typeof node[FILE_REFERENCE_KEY] === 'string';
}

/** Leaves out the dates that js-yaml builds, which have no entries to walk. */
function isPlainRecord(node: unknown): node is Record<string, unknown> {
	return typeof node === 'object' && node !== null && Object.getPrototypeOf(node) === Object.prototype;
}
