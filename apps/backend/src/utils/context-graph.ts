import path from 'node:path';

export type ContextGraphNodeType = 'file' | 'folder' | 'table';
export type ContextGraphEdgeKind =
	| 'path'
	| 'pattern'
	| 'name'
	| 'contains'
	| 'bundles'
	| 'ref'
	| 'mention'
	| 'uses'
	| 'defines';
export type ContextUsageSignal = 'read' | 'list' | 'grep' | 'search' | 'skill' | 'sql' | 'chats';

export interface ContextGraphNode {
	id: string;
	type: ContextGraphNodeType;
	label: string;
	/** The File Explorer path, with a leading slash; absent for tables. */
	path?: string;
	group: string;
	/** Tables only: a `table=` folder exists for it in the context. */
	synced?: boolean;
	/** Tables only: a dbt model file defines it. */
	dbt?: boolean;
	/** Tables only: a view of nao's own database, which the agent queries in admin mode. */
	appView?: boolean;
	/** Files only: `.naoignore` hides it from the agent. */
	ignored?: boolean;
	/** Files only: the skill this file defines, as `load_skill` names it; the node is labelled by it. */
	skillName?: string;
	usage?: Partial<Record<ContextUsageSignal, number>>;
}

export interface ContextGraphEdge {
	source: string;
	target: string;
	kind: ContextGraphEdgeKind;
	/** The text that produced the edge, like the path or name the source wrote. */
	evidence?: string;
}

export interface ContextGraph {
	nodes: ContextGraphNode[];
	edges: ContextGraphEdge[];
}

export interface ContextGraphSource {
	/** Every file of the context, relative to its root, including the files of table folders. */
	files: string[];
	/** The text of the files the graph reads: every file outside table folders, and the descriptions inside them. */
	texts: Map<string, string>;
	/** Files `.naoignore` keeps away from the agent, which the explorer still lists. */
	hiddenFromAgent: Set<string>;
}

export const TABLE_DESCRIPTION_FILES = new Set(['description.md', 'annotations.md', 'ai_summary.md']);

const TABLE_FOLDER = /table=([A-Za-z0-9_]+)$/;
const REF_CALL = /ref\(\s*(?:['"][A-Za-z0-9_]+['"]\s*,\s*)?['"]([A-Za-z0-9_]+)['"]\s*(?:,[^)]*)?\)/g;
const SOURCE_CALL = /source\(\s*['"][A-Za-z0-9_]+['"]\s*,\s*['"]([A-Za-z0-9_]+)['"]\s*\)/g;
const PATH_SEGMENT = String.raw`(?:[\w.=<>*-]|\{[\w,]+\})+`;
const PATH_TOKEN = new RegExp(
	String.raw`(?<![\w/.=<>*{}-])(${PATH_SEGMENT}(?:/${PATH_SEGMENT})*(?:\.(?:md|ya?ml|sql|json|py)|/))(?![\w/])`,
	'g',
);
const BRACE_SET = /\{([\w,]+)\}/;
const MAX_BRACE_EXPANSIONS = 64;
const BACKTICKED_NAME = /`([\w-]{3,})`/g;
const FRONTMATTER_NAME = /^name:\s*['"]?([\w-]+)/m;
const PATTERN_MARKERS = ['<', '*', '...'];
const TABLE_GROUPS = new Set(['dim', 'fct', 'int', 'stg']);
const PLAIN_WORD = /^[a-z]+$/;
const PROSE_EXTENSIONS = new Set(['.md', '.txt']);
const SKILLS_FOLDER = 'skills';
const SKILL_FOLDER_FILE = 'skill.md';

/**
 * Links the files and tables of a context by how they name each other: a file writing another's path, a pattern or
 * folder covering it, a metric, skill or test name in backticks, dbt `ref()` lineage, and table names in descriptions.
 */
export function buildContextGraph(source: ContextGraphSource): ContextGraph {
	const tableFolders = findTableFolders(source.files);
	const contentFiles = source.files.filter((file) => !isTableFolderFile(file));
	const textFiles = contentFiles.filter((file) => source.texts.has(file));
	const dbtModels = new Map(
		textFiles.filter((file) => file.endsWith('.sql')).map((file) => [path.posix.basename(file, '.sql'), file]),
	);
	const textOf = (file: string) => {
		return source.texts.get(file) ?? '';
	};

	const lineageEdges = dbtLineageEdges(dbtModels, textOf);
	const tableNames = new Set([
		...tableFolders.keys(),
		...dbtModels.keys(),
		...lineageEdges.map((edge) => edge.target.slice('table:'.length)),
	]);
	const tableMatcher = new TableNameMatcher(tableNames);
	const resolver = new PathResolver(source.files, contentFiles);

	const edges = deduplicate([
		...lineageEdges,
		...filePathEdges(textFiles, textOf, resolver),
		...fileNameEdges(contentFiles, textFiles, textOf, tableNames),
		...tableMentionEdges(tableFolders, textOf, tableMatcher),
		...fileToTableEdges(textFiles, textOf, tableMatcher, dbtModels),
	]);
	const linked = new Set(edges.map((item) => `${item.source}\n${item.target}`));
	edges.push(
		...skillBundleEdges(contentFiles).filter((item) => !linked.has(`${item.source}\n${item.target}`)),
		...folderContainsEdges(resolver.mentionedFolders, contentFiles, tableFolders),
	);

	const nodes = [
		...contentFiles.map((file) => fileNode(file, textOf(file), source.hiddenFromAgent.has(file))),
		...[...resolver.mentionedFolders].sort().map(folderNode),
		...[...tableNames].sort().map((name) => tableNode(name, tableFolders.has(name), dbtModels.has(name))),
	];
	return { nodes, edges };
}

export function isTableFolderFile(file: string): boolean {
	return TABLE_FOLDER.test(path.posix.dirname(file));
}

/** Finds every table name in texts with one pass per text, which stays fast with thousands of tables. */
export class TableNameMatcher {
	private readonly pattern: RegExp | null;

	constructor(tableNames: Iterable<string>) {
		const names = [...tableNames].sort((left, right) => right.length - left.length).map(escapeRegExp);
		this.pattern = names.length ? new RegExp(`(?<![A-Za-z0-9_])(${names.join('|')})(?![A-Za-z0-9_])`, 'g') : null;
	}

	/** In prose, a table named by a plain word like `users` counts only written as code: backticked or qualified. */
	find(text: string, { isProse = false }: { isProse?: boolean } = {}): Set<string> {
		const matches = this.pattern ? [...text.matchAll(this.pattern)] : [];
		return new Set(
			matches
				.filter(
					(match) => !isProse || !PLAIN_WORD.test(match[1]) || isWrittenAsCode(text, match.index, match[1]),
				)
				.map((match) => match[1]),
		);
	}
}

function findTableFolders(files: string[]): Map<string, string[]> {
	const folders = new Map<string, string[]>();
	for (const file of files) {
		const table = TABLE_FOLDER.exec(path.posix.dirname(file))?.[1];
		if (table) {
			folders.set(table, [...(folders.get(table) ?? []), file]);
		}
	}
	return folders;
}

function dbtLineageEdges(dbtModels: Map<string, string>, textOf: (file: string) => string): ContextGraphEdge[] {
	return [...dbtModels].flatMap(([model, file]) => {
		const text = textOf(file);
		const upstream = new Set([...text.matchAll(REF_CALL), ...text.matchAll(SOURCE_CALL)].map((match) => match[1]));
		return [...upstream].map((table) => edge(`table:${model}`, `table:${table}`, 'ref', toExplorerPath(file)));
	});
}

function filePathEdges(
	contentFiles: string[],
	textOf: (file: string) => string,
	resolver: PathResolver,
): ContextGraphEdge[] {
	return contentFiles.flatMap((file) => {
		const tokens = new Set([...textOf(file).matchAll(PATH_TOKEN)].map((match) => match[1]));
		return [...tokens].flatMap((token) =>
			expandBraces(token).flatMap((expanded) => {
				const { target, kind } = resolver.resolve(expanded, file);
				return target && target !== fileId(file) ? [edge(fileId(file), target, kind, token)] : [];
			}),
		);
	});
}

/** Expands `{a,b}` sets into every path they write, skipping a token whose sets would make too many. */
function expandBraces(token: string): string[] {
	const combinations = [...token.matchAll(new RegExp(BRACE_SET, 'g'))].reduce(
		(total, match) => total * match[1].split(',').length,
		1,
	);
	return combinations > MAX_BRACE_EXPANSIONS ? [] : expandBraceSets(token);
}

function expandBraceSets(token: string): string[] {
	const match = BRACE_SET.exec(token);
	if (!match) {
		return [token];
	}
	const before = token.slice(0, match.index);
	const after = token.slice(match.index + match[0].length);
	return match[1].split(',').flatMap((option) => expandBraceSets(before + option + after));
}

/** Turns a path written in a context file into the file, folder or table it points at. */
class PathResolver {
	readonly mentionedFolders = new Set<string>();
	private readonly files: Set<string>;
	private readonly contentFiles: Set<string>;
	private readonly folders: Set<string>;

	constructor(files: string[], contentFiles: string[]) {
		this.files = new Set(files);
		this.contentFiles = new Set(contentFiles);
		this.folders = new Set(files.flatMap(parentFolders));
	}

	resolve(token: string, source: string): { target: string | null; kind: ContextGraphEdgeKind } {
		if (PATTERN_MARKERS.some((marker) => token.includes(marker))) {
			return { target: this.folderTarget(this.matchPattern(token, source)), kind: 'pattern' };
		}
		if (token.endsWith('/')) {
			return {
				target: this.folderTarget(this.matchExact(token.slice(0, -1), source, this.folders)),
				kind: 'path',
			};
		}
		const matches = this.matchExact(token, source, this.files);
		if (matches.length === 1) {
			return { target: this.fileTarget(matches[0]), kind: 'path' };
		}
		return { target: this.folderTarget(matches), kind: 'pattern' };
	}

	private matchExact(token: string, source: string, candidates: Set<string>): string[] {
		const sourceFolder = path.posix.dirname(source);
		for (const direct of [normalize(path.posix.join(sourceFolder, token)), normalize(token)]) {
			if (candidates.has(direct)) {
				return [direct];
			}
		}
		const suffix = normalize(token);
		const matches = [...candidates].filter((candidate) => candidate === suffix || candidate.endsWith(`/${suffix}`));
		const nearest = matches.filter((candidate) => path.posix.dirname(candidate) === sourceFolder);
		return nearest.length ? nearest : matches;
	}

	/**
	 * Matches a pattern and returns the folders it ranges over: the fixed folders before its first placeholder, so
	 * `repos/<name>/` names `repos/` even when one repo matches. A pattern without fixed folders returns its matches.
	 */
	private matchPattern(token: string, source: string): string[] {
		const segments = normalize(token.replace(/\/$/, '')).split('/');
		const fixedCount = segments.findIndex((segment) => PATTERN_MARKERS.some((marker) => segment.includes(marker)));
		const fixed = segments
			.slice(0, fixedCount)
			.map((segment) => `${escapeRegExp(segment)}/`)
			.join('');
		const varying = segments
			.slice(fixedCount)
			.join('/')
			.split(/(\.\.\.|\*\*\/|\*|<[\w-]+>)/)
			.map(patternPart)
			.join('');
		const candidates = token.endsWith('/') ? this.folders : this.files;
		const sourceFolder = normalize(path.posix.dirname(source));
		for (const prefix of [sourceFolder ? `${escapeRegExp(sourceFolder)}/` : '', '', '(?:.*/)?']) {
			const fullPattern = new RegExp(`^(${prefix}${fixed})${varying}$`);
			const matches = [...candidates]
				.map((candidate) => fullPattern.exec(candidate))
				.filter((match): match is RegExpExecArray => match !== null);
			if (matches.length) {
				return fixed
					? [...new Set(matches.map((match) => match[1].replace(/\/$/, '')))]
					: matches.map((match) => match[0]);
			}
		}
		return [];
	}

	private fileTarget(file: string): string | null {
		if (this.contentFiles.has(file)) {
			return fileId(file);
		}
		const table = TABLE_FOLDER.exec(path.posix.dirname(file))?.[1];
		return table ? `table:${table}` : null;
	}

	private folderTarget(matches: string[]): string | null {
		if (!matches.length) {
			return null;
		}
		const folder = matches.length === 1 && this.folders.has(matches[0]) ? matches[0] : commonFolder(matches);
		const table = TABLE_FOLDER.exec(folder)?.[1];
		if (table) {
			return `table:${table}`;
		}
		if (!folder) {
			return null;
		}
		this.mentionedFolders.add(folder);
		return folderId(folder);
	}
}

function fileNameEdges(
	contentFiles: string[],
	textFiles: string[],
	textOf: (file: string) => string,
	tableNames: Set<string>,
): ContextGraphEdge[] {
	const filesByName = new Map<string, Set<string>>();
	const addName = (name: string, file: string) =>
		filesByName.set(name, new Set([...(filesByName.get(name) ?? []), file]));
	for (const file of contentFiles) {
		const stem = path.posix.parse(file).name;
		if (!tableNames.has(stem)) {
			addName(stem, file);
		}
		const declaredName = FRONTMATTER_NAME.exec(textOf(file).slice(0, 500))?.[1];
		if (declaredName) {
			addName(declaredName, file);
		}
		if (isSkillFolderFile(file)) {
			addName(skillNameFromPath(file), file);
		}
	}
	const uniqueNames = new Map(
		[...filesByName]
			.filter(([name, files]) => files.size === 1 && name.length >= 3)
			.map(([name, files]) => [name, [...files][0]]),
	);
	return textFiles
		.filter((file) => !file.endsWith('.sql'))
		.flatMap((file) => {
			const names = new Set([...textOf(file).matchAll(BACKTICKED_NAME)].map((match) => match[1]));
			return [...names].flatMap((name) => {
				const target = uniqueNames.get(name);
				return target && target !== file ? [edge(fileId(file), fileId(target), 'name', name)] : [];
			});
		});
}

function tableMentionEdges(
	tableFolders: Map<string, string[]>,
	textOf: (file: string) => string,
	matcher: TableNameMatcher,
): ContextGraphEdge[] {
	return [...tableFolders].flatMap(([table, files]) =>
		files
			.filter((file) => TABLE_DESCRIPTION_FILES.has(path.posix.basename(file)))
			.flatMap((file) =>
				[...matcher.find(textOf(file), { isProse: true })]
					.filter((other) => other !== table)
					.map((other) => edge(`table:${table}`, `table:${other}`, 'mention', toExplorerPath(file))),
			),
	);
}

function fileToTableEdges(
	contentFiles: string[],
	textOf: (file: string) => string,
	matcher: TableNameMatcher,
	dbtModels: Map<string, string>,
): ContextGraphEdge[] {
	const definitions = [...dbtModels].map(([table, file]) => edge(fileId(file), `table:${table}`, 'defines'));
	const uses = contentFiles.flatMap((file) =>
		[...matcher.find(textOf(file), { isProse: PROSE_EXTENSIONS.has(path.posix.extname(file)) })]
			.filter((table) => dbtModels.get(table) !== file)
			.map((table) => edge(fileId(file), `table:${table}`, 'uses')),
	);
	return [...definitions, ...uses];
}

/** Links each mentioned folder to what sits directly under it, skipping the folders nobody mentions. */
/** Links each `<name>/SKILL.md` skill to the other files of its folder, like its templates, which belong to it. */
function skillBundleEdges(contentFiles: string[]): ContextGraphEdge[] {
	const skillByFolder = new Map(
		contentFiles.filter(isSkillFolderFile).map((file) => [path.posix.dirname(file), fileId(file)]),
	);
	return contentFiles.flatMap((file) => {
		const skill = skillOfFolder(path.posix.dirname(file), skillByFolder);
		return skill && skill !== fileId(file) ? [edge(skill, fileId(file), 'bundles')] : [];
	});
}

function skillOfFolder(folder: string, skillByFolder: Map<string, string>): string | undefined {
	for (let current = folder; current !== '.' && current !== '/'; current = path.posix.dirname(current)) {
		const skill = skillByFolder.get(current);
		if (skill) {
			return skill;
		}
	}
	return undefined;
}

/** A skill is a Markdown file right in a `skills` folder, or the `SKILL.md` of a folder there. */
function isSkillFile(file: string): boolean {
	const parent = path.posix.basename(path.posix.dirname(file));
	return (parent === SKILLS_FOLDER && file.endsWith('.md')) || isSkillFolderFile(file);
}

function isSkillFolderFile(file: string): boolean {
	const folder = path.posix.dirname(file);
	return (
		path.posix.basename(file).toLowerCase() === SKILL_FOLDER_FILE &&
		path.posix.basename(path.posix.dirname(folder)) === SKILLS_FOLDER
	);
}

function skillNameFromPath(file: string): string {
	return isSkillFolderFile(file) ? path.posix.basename(path.posix.dirname(file)) : path.posix.basename(file, '.md');
}

function folderContainsEdges(
	mentionedFolders: Set<string>,
	contentFiles: string[],
	tableFolders: Map<string, string[]>,
): ContextGraphEdge[] {
	const containedBy = (child: string, target: string): ContextGraphEdge[] => {
		const parent = nearestMentionedAncestor(child, mentionedFolders);
		return parent ? [edge(folderId(parent), target, 'contains')] : [];
	};
	return [
		...[...mentionedFolders].flatMap((folder) => containedBy(folder, folderId(folder))),
		...contentFiles.flatMap((file) => containedBy(file, fileId(file))),
		...[...tableFolders].flatMap(([table, files]) => containedBy(path.posix.dirname(files[0]), `table:${table}`)),
	];
}

function nearestMentionedAncestor(child: string, mentionedFolders: Set<string>): string | null {
	return parentFolders(child).find((folder) => mentionedFolders.has(folder)) ?? null;
}

/** The folders holding a path, nearest first. */
function parentFolders(file: string): string[] {
	const folders: string[] = [];
	for (let folder = path.posix.dirname(file); folder !== '.' && folder !== '/'; folder = path.posix.dirname(folder)) {
		folders.push(folder);
	}
	return folders;
}

function commonFolder(paths: string[]): string {
	const [first, ...rest] = paths.map((file) => path.posix.dirname(file).split('/'));
	const shared: string[] = [];
	for (const [index, part] of first.entries()) {
		if (part === '.' || rest.some((parts) => parts[index] !== part)) {
			break;
		}
		shared.push(part);
	}
	return shared.join('/');
}

function normalize(file: string): string {
	const parts: string[] = [];
	for (const part of file.split('/')) {
		if (part === '..') {
			parts.pop();
		} else if (part && part !== '.') {
			parts.push(part);
		}
	}
	return parts.join('/');
}

/** Backticked or schema-qualified, and not the start of a path like `columns.md` or `tests/`. */
function isWrittenAsCode(text: string, start: number, name: string): boolean {
	const after = text[start + name.length];
	return ['`', '.'].includes(text[start - 1]) && !['/', '.'].includes(after);
}

function patternPart(part: string): string {
	if (part === '...') {
		return '.*';
	}
	if (part === '**/') {
		return '(?:[^/]+/)*';
	}
	if (part === '*') {
		return '[^/]*';
	}
	return /^<[\w-]+>$/.test(part) ? '[^/]+' : escapeRegExp(part);
}

function deduplicate(edges: ContextGraphEdge[]): ContextGraphEdge[] {
	const unique = new Map<string, ContextGraphEdge>();
	for (const item of edges) {
		const key = `${item.source}\n${item.target}\n${item.kind}`;
		if (!unique.has(key)) {
			unique.set(key, item);
		}
	}
	return [...unique.values()];
}

function fileNode(file: string, text: string, ignored: boolean): ContextGraphNode {
	const parts = file.split('/');
	const skillName = isSkillFile(file)
		? (FRONTMATTER_NAME.exec(text.slice(0, 500))?.[1] ?? skillNameFromPath(file))
		: undefined;
	return {
		id: fileId(file),
		type: 'file',
		label: skillName ?? parts.at(-1)!,
		path: toExplorerPath(file),
		group: parts.length > 1 ? parts[0] : 'root',
		ignored,
		...(skillName && { skillName }),
	};
}

function folderNode(folder: string): ContextGraphNode {
	const parts = folder.split('/');
	return {
		id: folderId(folder),
		type: 'folder',
		label: `${parts.at(-1)}/`,
		path: `${toExplorerPath(folder)}/`,
		group: parts.length > 1 ? parts[0] : 'root',
	};
}

export function tableNode(name: string, synced: boolean, dbt: boolean): ContextGraphNode {
	const prefix = name.split('_')[0];
	return {
		id: `table:${name}`,
		type: 'table',
		label: name,
		group: TABLE_GROUPS.has(prefix) ? prefix : 'other',
		synced,
		dbt,
	};
}

function edge(source: string, target: string, kind: ContextGraphEdgeKind, evidence?: string): ContextGraphEdge {
	return { source, target, kind, ...(evidence && { evidence }) };
}

function fileId(file: string): string {
	return `file:${toExplorerPath(file)}`;
}

function folderId(folder: string): string {
	return `folder:${toExplorerPath(folder)}/`;
}

function toExplorerPath(file: string): string {
	return `/${file}`;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
