import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { DEFAULT_RULES_FILE } from '@nao/shared/rules-template';
import {
	DEFAULT_SQL_QUERY_TAG_POSITION,
	isSqlQueryTagPosition,
	SQL_QUERY_TAG_TEMPLATE_MAX_LENGTH,
	type SqlQueryTagConfig,
} from '@nao/shared/sql-query-tag';
import { isLlmProvider, type LlmSelectedModel, POWERBI_SEMANTIC_LAYER, type RepoProvider } from '@nao/shared/types';
import {
	getWarehouseIdentifierField,
	isWarehouseProvider,
	SNOWFLAKE_AUTH_MODES,
	type SnowflakeAuthMode,
	WAREHOUSE_PROVIDER_CATALOG,
	WAREHOUSE_SSH_TUNNEL_FIELDS,
	WAREHOUSE_SSH_TUNNEL_PROVIDERS,
	type WarehouseCredentialFieldDefinition,
} from '@nao/shared/warehouse-credentials';
import yaml from 'js-yaml';
import { parseDocument } from 'yaml';
import { z } from 'zod/v4';

import { getModelReasoningEfforts } from '../agents/provider-meta';
import { parseGithubRemoteRepoFullName } from '../services/github';
import { gitlabBaseUrl } from '../services/gitlab';
import type { LinkedContextRepo, RepoTarget } from '../types/context-recommendation';
import type { ActiveEffort } from '../types/llm';
import {
	type ConfiguredTestSettings,
	DEFAULT_TEST_COMPARISON_TOLERANCES,
	testComparisonTolerancesSchema,
	type TestModelSelection,
	type TestScheduleSettings,
} from '../types/test-run';
import type { WarehouseConnectionCredentialsUpdate } from '../types/warehouse';
import { getTestScheduleCronError } from './cron';
import { getDeploymentEnvVar } from './deployment-env';
import { logger } from './logger';
import { resolveSecrets } from './nao-config-llm';
import { resolveFileReferencesWithPaths, resolveProjectFile } from './nao-config-references';
import { readProjectFile } from './project-file';
import { escapeRegExp } from './utils';

const DATABASE_TEMPLATES = ['columns', 'preview', 'profiling', 'query_history', 'ai_summary'] as const;
const DEFAULT_DATABASE_TEMPLATES = ['columns', 'preview'] as const;
const MAX_SYNC_TEMPLATE_SIZE = 1024 * 1024;
const SYNC_CONFIG_SECTIONS = [
	'databases',
	'repos',
	'notion',
	'confluence',
	'obsidian',
	'semantic_layer',
	'powerbi',
] as const;
const TEMPLATE_EXCLUDED_DIRECTORIES = new Set([
	'templates',
	'.git',
	'.venv',
	'venv',
	'node_modules',
	'__pycache__',
	'.nao',
]);
const SECRET_REFERENCE_PATTERN = /\$?\{\{\s*(env|aws|k8s)\(\s*['"]([^'"]+)['"]\s*\)\s*\}\}/g;
const AWS_SYNC_ENV_VARS = [
	'AWS_ACCESS_KEY_ID',
	'AWS_SECRET_ACCESS_KEY',
	'AWS_SESSION_TOKEN',
	'AWS_REGION',
	'AWS_DEFAULT_REGION',
	'AWS_BEARER_TOKEN_BEDROCK',
] as const;
const GCP_SYNC_ENV_VARS = [
	'GOOGLE_APPLICATION_CREDENTIALS',
	'GOOGLE_CLOUD_PROJECT',
	'GOOGLE_VERTEX_PROJECT',
	'GOOGLE_VERTEX_LOCATION',
	'VERTEX_GOOGLE_SERVICE_ACCOUNT_JSON',
	'VERTEX_GOOGLE_APPLICATION_CREDENTIALS',
] as const;
const K8S_SYNC_ENV_VARS = ['KUBERNETES_SERVICE_HOST', 'KUBERNETES_SERVICE_PORT'] as const;
const MOTHERDUCK_SYNC_ENV_VARS = ['MOTHERDUCK_TOKEN', 'motherduck_token'] as const;

export type ContextPresence = {
	rules: boolean;
	/** Project-relative path of the rules file, `RULES.md` unless nao_config.yaml sets `rules_file`. */
	rulesFile?: string;
	semantics: boolean;
	powerbiSemantics?: boolean;
	docs: boolean;
	notionDocs: boolean;
	databases: boolean;
};
/** Accepts the same spacing as the CLI, which resolves a reference left unfilled here to an empty string. */
const NAO_CONFIG_ENV_PATTERN = /\$?\{\{\s*env\(\s*['"]([^'"]+)['"]\s*\)\s*\}\}/g;
const MCP_CONFIG_ENV_PATTERN = /\$\{(\w+)\}/g;
const TEST_MODEL_FORMAT = "'provider:model_id'";
const TEST_MODEL_OBJECT_FORMAT =
	"{ model: 'provider:model_id', llm_config_id: 'credential-id', reasoning_efforts: [low, high] or all }";
const DATABASE_IDENTIFYING_FIELDS = ['database', 'project_id', 'dataset_id', 'catalog'] as const;
const NON_EDITABLE_DATABASE_FIELDS = new Set([
	'type',
	'name',
	'authenticator',
	'include',
	'exclude',
	'allow_listed_only',
	'exclude_columns',
	'preview_max_value_length',
	'templates',
	'accessors',
	'query_history_days',
	'query_history_sql',
	'query_history_exclude_patterns',
	'profiling',
	'ai_summary',
]);
const ENV_REFERENCE_PATTERN = /\$?\{\{\s*env\(\s*['"][^'"]+['"]\s*\)\s*\}\}/;
const EXACT_ENV_REFERENCE_PATTERN = /^\$?\{\{\s*env\(\s*['"]([^'"]+)['"]\s*\)\s*\}\}$/;
const EDITOR_ENV_VAR_SUFFIX_PATTERN = /^[0-9A-F]{16}$/;
const RULES_FILE_CACHE_MAX_ENTRIES = 100;
const rulesFileCache = new Map<
	string,
	{ configSignature: string; configured: string | undefined; fileSignature: string; rulesFile: string }
>();
const CONFIG_CACHE_MAX_ENTRIES = 128;
const parsedConfigCache = new Map<
	string,
	{ configSignature: string; referencedFiles: Array<{ path: string; signature: string }>; value: unknown }
>();
/** Top folders a repository target cannot write into, as other parts of `nao sync` replace them. */
const RESERVED_TARGET_FOLDERS = ['repos', 'databases'];

type DatabaseIdentifyingField = (typeof DATABASE_IDENTIFYING_FIELDS)[number];

export type ConfiguredDatabase = {
	id: string;
	type?: string;
} & Partial<Record<DatabaseIdentifyingField, string>>;

export interface WarehouseConfigSummary {
	configHash: string;
	connections: {
		name: string;
		provider: string | null;
		database: string | null;
		fields: {
			name: string;
			label: string;
			configured: boolean;
			source: 'env' | 'literal' | 'mixed' | null;
			value: string | null;
		}[];
		authenticationMethod?: SnowflakeAuthMode;
		sshTunnel?: {
			configured: boolean;
			sshHost: string | null;
			sshPort: number | null;
			sshUsername: string | null;
			sshHostKey: string | null;
			privateKeyConfigured: boolean;
			passphraseConfigured: boolean;
		};
	}[];
}

export type ConfiguredSemanticLayer = {
	type: string;
	/** The dbt manifest; null for Power BI, whose models `nao sync` writes under semantics/powerbi/. */
	manifestPath: string | null;
	database: string | null;
};

export type WarehouseConfigRewrite = {
	yaml: string;
	envVarNames: Record<string, string>;
	supersededEnvVarNames: string[];
};

type StoredEnvVarOwner = {
	connectionName: string;
	provider: string;
	fieldPath: string[];
};

type WarehouseConfigRewriteOptions = {
	authenticationMethod?: SnowflakeAuthMode;
	displayPath?: string;
	reservedEnvVarNames?: Iterable<string>;
	sshTunnel?: NonNullable<WarehouseConnectionCredentialsUpdate['sshTunnel']>;
	removeFields?: readonly string[];
};

export type WarehouseConnectionConfig = {
	provider: string;
	credentials: Record<string, unknown>;
};

export function extractRequiredEnvVars(projectFolder: string): string[] {
	const configPath = path.join(projectFolder, 'nao_config.yaml');
	const mcpConfigPath = path.join(projectFolder, 'agent', 'mcps', 'mcp.json');
	const vars = new Set<string>();

	addEnvVarsFromFile(configPath, NAO_CONFIG_ENV_PATTERN, vars);
	addEnvVarsFromFile(mcpConfigPath, MCP_CONFIG_ENV_PATTERN, vars);

	return [...vars];
}

export function extractRequiredSyncEnvVars(projectFolder: string): string[] {
	const source = readProjectFile(projectFolder, 'nao_config.yaml');
	const references = new Map<string, { protocol: string; name: string }>();
	const substituted = source.replace(SECRET_REFERENCE_PATTERN, (_match, protocol: string, name: string) => {
		const token = `__NAO_SYNC_SECRET_${references.size}__`;
		references.set(token, { protocol, name });
		return token;
	});
	let config: unknown;
	try {
		config = yaml.load(substituted);
	} catch {
		throw new Error('Cannot determine sync credentials because nao_config.yaml could not be parsed.');
	}
	if (!isRecord(config)) {
		throw new Error('Cannot determine sync credentials because nao_config.yaml is not an object.');
	}
	const activeConfig: unknown[] = SYNC_CONFIG_SECTIONS.map((section) => config[section]);
	if (syncUsesLlm(config.databases, projectFolder)) {
		activeConfig.push(config.llm);
	}
	const required = new Set<string>();
	const protocols = new Set<string>();
	collectReferencedSecrets(activeConfig, references, required, protocols);
	for (const template of listProjectTemplates(projectFolder)) {
		const contents = fs.readFileSync(template, 'utf8');
		for (const [, protocol, name] of contents.matchAll(SECRET_REFERENCE_PATTERN)) {
			protocols.add(protocol);
			if (protocol === 'env') {
				required.add(name);
			}
		}
	}
	const activeConfigText = JSON.stringify(activeConfig).toLowerCase();
	if (
		protocols.has('aws') ||
		activeConfigText.includes('"athena"') ||
		activeConfigText.includes('"bedrock"') ||
		activeConfigText.includes('"auth_mode":"iam"')
	) {
		AWS_SYNC_ENV_VARS.forEach((name) => required.add(name));
	}
	if (activeConfigText.includes('"bigquery"') || activeConfigText.includes('"vertex"')) {
		GCP_SYNC_ENV_VARS.forEach((name) => required.add(name));
	}
	if (protocols.has('k8s')) {
		K8S_SYNC_ENV_VARS.forEach((name) => required.add(name));
	}
	if (usesAmbientMotherDuckToken(config.databases)) {
		MOTHERDUCK_SYNC_ENV_VARS.forEach((name) => required.add(name));
	}
	return [...required].sort();
}

function usesAmbientMotherDuckToken(databases: unknown): boolean {
	return (
		Array.isArray(databases) &&
		databases.some(
			(database) =>
				isRecord(database) &&
				database.type === 'motherduck' &&
				(database.token === undefined ||
					database.token === null ||
					(typeof database.token === 'string' && database.token.trim() === '')),
		)
	);
}

function collectReferencedSecrets(
	value: unknown,
	references: Map<string, { protocol: string; name: string }>,
	required: Set<string>,
	protocols: Set<string>,
): void {
	if (typeof value === 'string') {
		for (const [token, reference] of references) {
			if (value.includes(token)) {
				protocols.add(reference.protocol);
				if (reference.protocol === 'env') {
					required.add(reference.name);
				}
			}
		}
		return;
	}
	if (Array.isArray(value)) {
		value.forEach((item) => collectReferencedSecrets(item, references, required, protocols));
		return;
	}
	if (isRecord(value)) {
		Object.values(value).forEach((item) => collectReferencedSecrets(item, references, required, protocols));
	}
}

function listProjectTemplates(root: string, relativeDirectory = ''): string[] {
	const templates: string[] = [];
	for (const entry of fs.readdirSync(path.join(root, relativeDirectory), { withFileTypes: true })) {
		if (TEMPLATE_EXCLUDED_DIRECTORIES.has(entry.name)) {
			continue;
		}
		const relativePath = path.join(relativeDirectory, entry.name);
		if (entry.isDirectory()) {
			templates.push(...listProjectTemplates(root, relativePath));
		} else if (entry.isFile() && entry.name.endsWith('.j2')) {
			templates.push(path.join(root, relativePath));
		}
	}
	return templates;
}

export function syncUsesLlm(databases: unknown, projectFolder?: string): boolean {
	if (containsValue(databases, 'ai_summary')) {
		return true;
	}
	if (!projectFolder || !Array.isArray(databases) || !databases.some(isRecord)) {
		return false;
	}
	return configuredTemplatesFromDatabases(databases).some((template) => {
		const contents = readSyncTemplateOverride(projectFolder, template);
		if (contents === null) {
			return false;
		}
		return [...contents.matchAll(/{{[\s\S]*?}}|{%[\s\S]*?%}/g)].some(([block]) => /\bprompt\s*\(/.test(block));
	});
}

function readSyncTemplateOverride(projectFolder: string, template: string): string | null {
	const root = fs.realpathSync(projectFolder);
	const relativePath = path.join('templates', 'databases', `${template}.md.j2`);
	const templatePath = path.join(root, relativePath);
	if (!assertSafeTemplatePath(root, relativePath)) {
		return null;
	}

	const descriptor = fs.openSync(
		templatePath,
		fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
	);
	try {
		const stat = fs.fstatSync(descriptor);
		assertSafeTemplateFile(stat, relativePath);
		const content = Buffer.alloc(stat.size);
		let offset = 0;
		while (offset < content.length) {
			const bytesRead = fs.readSync(descriptor, content, offset, content.length - offset, offset);
			if (bytesRead === 0) {
				break;
			}
			offset += bytesRead;
		}
		const current = fs.fstatSync(descriptor);
		if (offset !== stat.size || current.size !== stat.size) {
			throw new Error(`Sync template "${relativePath}" changed while it was being inspected.`);
		}
		if (!assertSafeTemplatePath(root, relativePath)) {
			throw new Error(`Sync template "${relativePath}" changed while it was being inspected.`);
		}
		const pathStat = fs.statSync(templatePath);
		if (pathStat.dev !== stat.dev || pathStat.ino !== stat.ino) {
			throw new Error(`Sync template "${relativePath}" changed while it was being inspected.`);
		}
		return content.toString('utf8');
	} finally {
		fs.closeSync(descriptor);
	}
}

function assertSafeTemplatePath(root: string, relativePath: string): boolean {
	const parts = relativePath.split(path.sep);
	let current = root;
	for (const [index, part] of parts.entries()) {
		current = path.join(current, part);
		const stat = fs.lstatSync(current, { throwIfNoEntry: false });
		if (!stat) {
			return false;
		}
		if (stat.isSymbolicLink()) {
			throw new Error(`Sync template "${relativePath}" cannot contain symbolic links.`);
		}
		if (index < parts.length - 1 && !stat.isDirectory()) {
			throw new Error(`Sync template "${relativePath}" has a non-directory path component.`);
		}
	}
	return true;
}

function assertSafeTemplateFile(stat: fs.Stats, relativePath: string): void {
	if (!stat.isFile()) {
		throw new Error(`Sync template "${relativePath}" must be a regular file.`);
	}
	if (stat.size > MAX_SYNC_TEMPLATE_SIZE) {
		throw new Error(`Sync template "${relativePath}" exceeds the 1 MB size limit.`);
	}
}

function containsValue(value: unknown, expected: string): boolean {
	if (value === expected) {
		return true;
	}
	if (Array.isArray(value)) {
		return value.some((item) => containsValue(item, expected));
	}
	return isRecord(value) && Object.values(value).some((item) => containsValue(item, expected));
}

function addEnvVarsFromFile(filePath: string, pattern: RegExp, vars: Set<string>) {
	if (!fs.existsSync(filePath)) {
		return;
	}

	let content: string;
	try {
		content = fs.readFileSync(filePath, 'utf-8');
	} catch (err) {
		logger.warn(`Failed to read ${filePath}: ${err instanceof Error ? err.message : String(err)}`, {
			source: 'system',
		});
		return;
	}

	for (const match of content.matchAll(pattern)) {
		vars.add(match[1]);
	}
}

/**
 * Repository URLs written with `{{ env('NAME') }}` are resolved only when project variables are given, for server-side
 * use: a resolved URL may hold secrets, so the URLs shown to users stay as written.
 */
export function extractConfiguredRepos(projectFolder: string, envVars?: Record<string, string>): LinkedContextRepo[] {
	return configuredReposFrom(loadProjectConfig(projectFolder), envVars);
}

/** The context folders `nao sync` writes for the repositories' targets, such as `tests/analytics`. */
export function extractRepoTargetFolders(projectFolder: string, envVars?: Record<string, string>): string[] {
	return extractConfiguredRepos(projectFolder, envVars).flatMap((repo) =>
		repo.targets.map((target) => target.target),
	);
}

/** Returns configured database templates, falling back to the default when unavailable. */
export function extractConfiguredTemplates(projectFolder: string): string[] {
	return configuredTemplatesFrom(loadProjectConfig(projectFolder));
}

export function readProjectContext(projectFolder: string): {
	repos: LinkedContextRepo[];
	templates: string[];
	presence: ContextPresence;
} {
	const config = loadProjectConfig(projectFolder);
	return {
		repos: configuredReposFrom(config),
		templates: configuredTemplatesFrom(config),
		presence: extractContextPresence(projectFolder),
	};
}

/** Returns which filesystem-backed project context is available to read. */
export function extractContextPresence(projectFolder: string): ContextPresence {
	const rulesFile = extractRulesFile(projectFolder);
	return {
		rules: fs.existsSync(path.join(projectFolder, rulesFile)),
		rulesFile,
		semantics: hasDirectoryContent(path.join(projectFolder, 'semantics')),
		powerbiSemantics: hasDirectoryContent(path.join(projectFolder, 'semantics', 'powerbi')),
		docs: hasDirectoryContent(path.join(projectFolder, 'docs')),
		notionDocs: hasDirectoryContent(path.join(projectFolder, 'docs', 'notion')),
		databases: hasDirectoryContent(path.join(projectFolder, 'databases')),
	};
}

/**
 * The rules file `rules_file` names, such as one of a synced repository: `repos/business_context/nao/RULES.md`.
 * It falls back to RULES.md while that file is missing, before its repository is synced, or when it is refused.
 * Every agent read checks it, so the result is kept until nao_config.yaml or the file it names changes.
 */
export function extractRulesFile(projectFolder: string): string {
	const configSignature = getStatSignature(path.join(projectFolder, 'nao_config.yaml'));
	const cached = rulesFileCache.get(projectFolder);
	const configured =
		cached?.configSignature === configSignature ? cached.configured : readRulesFileSetting(projectFolder);
	const fileSignature =
		typeof configured === 'string' ? getStatSignature(path.resolve(projectFolder, configured)) : '';
	if (cached?.configSignature === configSignature && cached.fileSignature === fileSignature) {
		return cached.rulesFile;
	}

	const rulesFile = typeof configured === 'string' ? resolveRulesFile(configured, projectFolder) : DEFAULT_RULES_FILE;
	rulesFileCache.delete(projectFolder);
	if (rulesFileCache.size >= RULES_FILE_CACHE_MAX_ENTRIES) {
		rulesFileCache.delete(rulesFileCache.keys().next().value ?? projectFolder);
	}
	rulesFileCache.set(projectFolder, { configSignature, configured, fileSignature, rulesFile });
	return rulesFile;
}

/** Read without its `from_file` files, so the signature of nao_config.yaml alone tells when it changes. */
function readRulesFileSetting(projectFolder: string): string | undefined {
	try {
		const config = yaml.load(fs.readFileSync(path.join(projectFolder, 'nao_config.yaml'), 'utf-8'));
		const rulesFile = isRecord(config) ? config.rules_file : undefined;
		return typeof rulesFile === 'string' && rulesFile.trim() !== '' ? rulesFile.trim() : undefined;
	} catch {
		return undefined;
	}
}

function resolveRulesFile(rulesFile: string, projectFolder: string): string {
	try {
		const filePath = resolveProjectFile(rulesFile, projectFolder);
		if (!fs.statSync(filePath).isFile()) {
			throw new Error('it is not a file');
		}
		return path.relative(fs.realpathSync(projectFolder), filePath).split(path.sep).join('/');
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		logger.warn(`Ignoring rules_file '${rulesFile}' of nao_config.yaml: ${reason}`, { source: 'system' });
		return DEFAULT_RULES_FILE;
	}
}

function getStatSignature(filePath: string): string {
	try {
		const stats = fs.statSync(filePath);
		return `${stats.ino}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.size}`;
	} catch {
		return 'missing';
	}
}

/** Signature of the entry itself, so a referenced symlink is watched without reading its target. */
function getEntrySignature(filePath: string): string {
	try {
		const stats = fs.lstatSync(filePath);
		return `${stats.ino}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.size}`;
	} catch {
		return 'missing';
	}
}

function configuredReposFrom(config: unknown, envVars?: Record<string, string>): LinkedContextRepo[] {
	if (!isRecord(config) || !Array.isArray(config.repos)) {
		return [];
	}

	return config.repos.flatMap((repo) => {
		if (!isRecord(repo) || typeof repo.name !== 'string' || repo.name.trim() === '') {
			return [];
		}

		const url = (envVars ? resolveSecrets(repo.url, envVars) : asString(repo.url))?.trim() || null;
		const branch = typeof repo.branch === 'string' && repo.branch.trim() !== '' ? repo.branch.trim() : null;
		const localPath =
			typeof repo.local_path === 'string' && repo.local_path.trim() !== '' ? repo.local_path.trim() : null;
		const parsed = url ? parseRepoFullName(url) : null;

		return [
			{
				name: repo.name.trim(),
				contextPath: `repos/${repo.name.trim()}`,
				targets: repoTargetsFrom(resolveEnvReferences(repo.targets, envVars ?? {})),
				url,
				branch,
				localPath,
				repoFullName: parsed?.repoFullName ?? null,
				provider: parsed?.provider ?? null,
			},
		];
	});
}

/**
 * Leaves out the targets `nao sync` refuses, so no path read here can lead out of the context. Their env references
 * resolve like those `nao sync` gets, as targets hold no secret.
 */
function repoTargetsFrom(targets: unknown): RepoTarget[] {
	if (!Array.isArray(targets)) {
		return [];
	}
	return targets.flatMap((entry) => {
		const source = isRecord(entry) ? toRelativeFolder(entry.source) : null;
		const target = isRecord(entry) ? toRelativeFolder(entry.target) : null;
		const isValidTarget =
			target !== null && target.includes('/') && !RESERVED_TARGET_FOLDERS.includes(target.split('/')[0]);
		return source && target && isValidTarget ? [{ source, target }] : [];
	});
}

function toRelativeFolder(value: unknown): string | null {
	if (typeof value !== 'string' || value.includes('\\') || value.trim().startsWith('/')) {
		return null;
	}
	const segments = value
		.trim()
		.split('/')
		.filter((segment) => segment !== '' && segment !== '.');
	return segments.length > 0 && !segments.includes('..') ? segments.join('/') : null;
}

function configuredTemplatesFrom(config: unknown): string[] {
	if (!isRecord(config) || !Array.isArray(config.databases)) {
		return [...DEFAULT_DATABASE_TEMPLATES];
	}
	return configuredTemplatesFromDatabases(config.databases);
}

function configuredTemplatesFromDatabases(databases: unknown[]): string[] {
	const configuredTemplates = new Set<string>();
	for (const database of databases) {
		if (!isRecord(database)) {
			continue;
		}

		const templates = getDatabaseTemplates(database);
		const migratedTemplates = [
			...new Set(
				templates
					.filter((template) => template !== 'description')
					.map((template) => (template === 'how_to_use' ? 'query_history' : template)),
			),
		];
		const resolvedTemplates = migratedTemplates.length > 0 ? migratedTemplates : DEFAULT_DATABASE_TEMPLATES;
		for (const template of resolvedTemplates) {
			configuredTemplates.add(template);
		}
	}

	const resolvedTemplates = DATABASE_TEMPLATES.filter((template) => configuredTemplates.has(template));
	return resolvedTemplates.length > 0 ? resolvedTemplates : [...DEFAULT_DATABASE_TEMPLATES];
}

/** The `repos` entry of `nao_config.yaml` as written, so that `nao sync` can run it with the same filters. */
export function extractRawRepoConfig(projectFolder: string, repoName: string): Record<string, unknown> | null {
	const config = loadProjectConfig(projectFolder);
	if (!isRecord(config) || !Array.isArray(config.repos)) {
		return null;
	}
	const repo = config.repos.find(
		(entry) => isRecord(entry) && typeof entry.name === 'string' && entry.name.trim() === repoName,
	);
	return isRecord(repo) ? repo : null;
}

/** Fills in the `{{ env('NAME') }}` references of a config value, leaving the `aws` and `k8s` ones to the CLI. */
export function resolveEnvReferences<T>(value: T, envVars: Record<string, string>): T {
	if (typeof value === 'string') {
		return value.replace(
			NAO_CONFIG_ENV_PATTERN,
			(_reference, name: string) => envVars[name] || getDeploymentEnvVar(name) || '',
		) as T;
	}
	if (Array.isArray(value)) {
		return value.map((item) => resolveEnvReferences(item, envVars)) as T;
	}
	if (isRecord(value)) {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [key, resolveEnvReferences(item, envVars)]),
		) as T;
	}
	return value;
}

function asString(value: unknown): string | null {
	return typeof value === 'string' ? value : null;
}

function loadProjectConfig(projectFolder: string): unknown {
	const configPath = path.join(projectFolder, 'nao_config.yaml');
	return fs.existsSync(configPath) ? loadConfig(configPath) : null;
}

function hasDirectoryContent(directoryPath: string): boolean {
	if (!fs.existsSync(directoryPath)) {
		return false;
	}
	try {
		return fs.readdirSync(directoryPath, { withFileTypes: true }).some((entry) => {
			if (entry.isFile()) {
				return true;
			}
			return entry.isDirectory() && hasDirectoryContent(path.join(directoryPath, entry.name));
		});
	} catch {
		return false;
	}
}

function getDatabaseTemplates(database: Record<string, unknown>): string[] {
	if (!('templates' in database) && !('accessors' in database)) {
		return [...DEFAULT_DATABASE_TEMPLATES];
	}

	const templates = 'templates' in database ? database.templates : database.accessors;
	if (!Array.isArray(templates)) {
		return [...DEFAULT_DATABASE_TEMPLATES];
	}
	const stringTemplates = templates.filter((template): template is string => typeof template === 'string');
	return templates.length === 0 || stringTemplates.length > 0 ? stringTemplates : [...DEFAULT_DATABASE_TEMPLATES];
}

export function extractWarehouseConfigSummary(projectFolder: string): WarehouseConfigSummary | null {
	const configPath = path.join(projectFolder, 'nao_config.yaml');
	if (!fs.existsSync(configPath)) {
		return null;
	}

	return extractWarehouseConfigSummaryFromYaml(fs.readFileSync(configPath, 'utf-8'), configPath);
}

export function extractWarehouseConfigSummaryFromYaml(
	content: string,
	displayPath = 'nao_config.yaml',
	envVars: Record<string, string> = {},
	storedEnvVars: Record<string, string> = {},
): WarehouseConfigSummary | null {
	try {
		const document = parseDocument(content);
		if (document.errors.length > 0) {
			throw document.errors[0];
		}
		const config = document.toJS();
		const databases = isRecord(config) && Array.isArray(config.databases) ? config.databases : [];
		return {
			configHash: createHash('sha256').update(content).digest('hex'),
			connections: databases.flatMap((database) =>
				toWarehouseConfigConnectionSummary(database, envVars, storedEnvVars),
			),
		};
	} catch (error) {
		logger.warn(`Failed to summarize ${displayPath}: ${error instanceof Error ? error.message : String(error)}`, {
			source: 'system',
		});
		return null;
	}
}

export function extractWarehouseConnectionFromYaml(
	content: string,
	connectionName: string,
	envVars: Record<string, string>,
): WarehouseConnectionConfig {
	const document = parseDocument(content);
	if (document.errors.length > 0) {
		throw document.errors[0];
	}

	const { database } = findWarehouseDatabase(document.toJS(), connectionName);
	const provider = normalizeString(database.type);
	if (!provider) {
		throw new Error(`Warehouse connection "${connectionName}" has no provider.`);
	}
	const definitions = isWarehouseProvider(provider) ? WAREHOUSE_PROVIDER_CATALOG[provider].fields : [];
	const credentials = Object.fromEntries(
		definitions.flatMap((definition) => {
			if (!Object.hasOwn(database, definition.yamlKey)) {
				return [];
			}
			return [
				[definition.yamlKey, resolveWarehouseConfigValue(database[definition.yamlKey], envVars, definition)],
			];
		}),
	);
	if (
		isWarehouseProvider(provider) &&
		WAREHOUSE_SSH_TUNNEL_PROVIDERS.has(provider) &&
		Object.hasOwn(database, 'ssh_tunnel')
	) {
		credentials.ssh_tunnel = resolveWarehouseConfigValue(database.ssh_tunnel, envVars);
	}

	return {
		provider,
		credentials,
	};
}

export function extractConfiguredDatabases(projectFolder: string): ConfiguredDatabase[] {
	const configPath = path.join(projectFolder, 'nao_config.yaml');
	if (!fs.existsSync(configPath)) {
		return [];
	}

	const config = loadConfig(configPath);
	if (!isRecord(config) || !Array.isArray(config.databases)) {
		return [];
	}

	return config.databases.flatMap((database) => {
		if (!isRecord(database) || typeof database.name !== 'string' || database.name.trim() === '') {
			return [];
		}

		const configuredDatabase: ConfiguredDatabase = { id: database.name.trim() };
		const type = normalizeString(database.type);
		if (type) {
			configuredDatabase.type = type;
		}

		for (const field of DATABASE_IDENTIFYING_FIELDS) {
			const value = normalizeIdentifyingValue(database[field]);
			if (value) {
				configuredDatabase[field] = value;
			}
		}

		const databasePath = normalizeString(database.path);
		if (!configuredDatabase.database && databasePath) {
			const databaseName = deriveDatabaseNameFromPath(databasePath);
			if (databaseName) {
				configuredDatabase.database = databaseName;
			}
		}

		return [configuredDatabase];
	});
}

export function rewriteWarehouseConfig(
	projectFolder: string,
	connectionName: string,
	configHash: string,
	replacements: Record<string, string>,
	options: Omit<WarehouseConfigRewriteOptions, 'displayPath'> = {},
): WarehouseConfigRewrite {
	const configPath = path.join(projectFolder, 'nao_config.yaml');
	if (!fs.existsSync(configPath)) {
		throw new Error(`Config file ${configPath} does not exist.`);
	}

	const content = fs.readFileSync(configPath, 'utf-8');
	return rewriteWarehouseConfigYaml(content, connectionName, configHash, replacements, {
		...options,
		displayPath: configPath,
	});
}

export function rewriteWarehouseConfigYaml(
	content: string,
	connectionName: string,
	configHash: string,
	replacements: Record<string, string>,
	{
		authenticationMethod,
		displayPath = 'nao_config.yaml',
		removeFields = [],
		reservedEnvVarNames = [],
		sshTunnel,
	}: WarehouseConfigRewriteOptions = {},
): WarehouseConfigRewrite {
	const hash = createHash('sha256').update(content).digest('hex');
	if (hash !== configHash) {
		throw new Error(`Config file ${displayPath} has been modified since it was read.`);
	}

	const document = parseDocument(content);
	if (document.errors.length > 0) {
		throw new Error(`Failed to parse config file ${displayPath}: ${document.errors[0].message}`);
	}
	const config = document.toJS();
	assertUniqueWarehouseEnvPrefixes(getWarehouseConnectionNames(config));
	const { database, index } = findWarehouseDatabase(config, connectionName);

	const provider = normalizeString(database.type);

	for (const fieldName of Object.keys(replacements)) {
		if (NON_EDITABLE_DATABASE_FIELDS.has(fieldName)) {
			throw new Error(`Warehouse field cannot be edited: ${fieldName}`);
		}

		const definition: WarehouseCredentialFieldDefinition | undefined =
			provider && isWarehouseProvider(provider)
				? WAREHOUSE_PROVIDER_CATALOG[provider].fields.find((field) => field.yamlKey === fieldName)
				: undefined;
		if (!definition) {
			throw new Error(`Warehouse field is not supported by ${provider ?? 'this provider'}: ${fieldName}`);
		}
		if (definition.onboarding === 'hidden') {
			throw new Error(`Warehouse field cannot be edited: ${fieldName}`);
		}
		if (definition.authenticationMethod) {
			const fieldAuthenticationMethod = toSnowflakeAuthenticationMethod(definition.authenticationMethod);
			if (authenticationMethod && fieldAuthenticationMethod !== authenticationMethod) {
				throw new Error(`Warehouse authentication field does not match ${authenticationMethod}: ${fieldName}`);
			}
			if (!authenticationMethod && !Object.hasOwn(database, fieldName)) {
				throw new Error(`Warehouse authentication field cannot be added: ${fieldName}`);
			}
		}
	}

	for (const fieldName of removeFields) {
		if (Object.hasOwn(replacements, fieldName)) {
			throw new Error(`Warehouse field cannot be updated and removed together: ${fieldName}`);
		}
		const definition: WarehouseCredentialFieldDefinition | undefined =
			provider && isWarehouseProvider(provider)
				? WAREHOUSE_PROVIDER_CATALOG[provider].fields.find((field) => field.yamlKey === fieldName)
				: undefined;
		if (!definition || definition.onboarding === 'hidden') {
			throw new Error(`Warehouse field cannot be removed: ${fieldName}`);
		}
		if (definition.required !== false) {
			throw new Error(`Required warehouse field cannot be removed: ${fieldName}`);
		}
	}

	const envVarNames: Record<string, string> = {};
	const previousEnvVarNames = getNaoConfigEnvVarNames(content);
	const usedEnvVarNames = new Set([...reservedEnvVarNames, ...previousEnvVarNames]);

	if (authenticationMethod) {
		applySnowflakeAuthenticationMethod(document, database, index, provider, authenticationMethod, replacements);
	}
	if (sshTunnel) {
		applyWarehouseSshTunnelOperation(
			document,
			index,
			provider,
			connectionName,
			sshTunnel,
			envVarNames,
			usedEnvVarNames,
		);
	}
	for (const fieldName of removeFields) {
		document.deleteIn(['databases', index, fieldName]);
	}

	for (const fieldName of Object.keys(replacements)) {
		const baseName = toWarehouseEnvVarName(connectionName, fieldName);
		const envVarName = toFreshWarehouseEnvVarName(baseName, usedEnvVarNames);
		envVarNames[fieldName] = envVarName;
		usedEnvVarNames.add(envVarName);
		setEnvReference(document, ['databases', index, fieldName], envVarName);
	}

	const yaml = document.toString();
	const currentEnvVarNames = getNaoConfigEnvVarNames(yaml);
	return {
		yaml,
		envVarNames,
		supersededEnvVarNames: [...previousEnvVarNames].filter((name) => !currentEnvVarNames.has(name)),
	};
}

export function toWarehouseEnvVarName(connectionName: string, fieldName: string): string {
	const connection = normalizeWarehouseEnvSegment(connectionName);
	const field = normalizeWarehouseEnvSegment(fieldName);

	if (!connection || !field) {
		throw new Error('Warehouse connection and field names must contain letters or numbers.');
	}

	return `NAO_WAREHOUSE_${connection}_${field}`;
}

export function assertUniqueWarehouseEnvPrefixes(connectionNames: string[]): void {
	const prefixes = new Set<string>();

	for (const name of connectionNames) {
		const prefix = normalizeWarehouseEnvSegment(name);
		if (prefixes.has(prefix)) {
			throw new Error(`Warehouse connection name "${name}" conflicts with another connection.`);
		}
		prefixes.add(prefix);
	}
}

function applyWarehouseSshTunnelOperation(
	document: ReturnType<typeof parseDocument>,
	index: number,
	provider: string | null,
	connectionName: string,
	operation: NonNullable<WarehouseConnectionCredentialsUpdate['sshTunnel']>,
	envVarNames: Record<string, string>,
	usedEnvVarNames: Set<string>,
): void {
	if (!provider || !isWarehouseProvider(provider) || !WAREHOUSE_SSH_TUNNEL_PROVIDERS.has(provider)) {
		throw new Error(`SSH tunnels are not supported by ${provider ?? 'this provider'}.`);
	}
	if (operation.action === 'remove') {
		document.deleteIn(['databases', index, 'ssh_tunnel']);
		return;
	}

	for (const formKey of operation.removeFields ?? []) {
		const definition = WAREHOUSE_SSH_TUNNEL_FIELDS.find((field) => field.formKey === formKey);
		if (!definition || definition.required) {
			throw new Error(`SSH tunnel field cannot be removed: ${formKey}`);
		}
		if (operation.values[formKey] !== undefined) {
			throw new Error(`SSH tunnel field cannot be updated and removed together: ${formKey}`);
		}
		document.deleteIn(['databases', index, 'ssh_tunnel', definition.yamlKey]);
	}

	for (const definition of WAREHOUSE_SSH_TUNNEL_FIELDS) {
		const value = operation.values[definition.formKey];
		if (value === undefined) {
			continue;
		}
		const path = ['databases', index, 'ssh_tunnel', definition.yamlKey];
		if (!definition.secret) {
			document.setIn(path, value);
			continue;
		}
		const envVarName = toFreshWarehouseEnvVarName(
			toWarehouseEnvVarName(connectionName, definition.yamlKey),
			usedEnvVarNames,
		);
		envVarNames[`ssh_tunnel.${definition.yamlKey}`] = envVarName;
		usedEnvVarNames.add(envVarName);
		setEnvReference(document, path, envVarName);
	}
}

/** Writes a fresh plain scalar, because a quoted one breaks the text substitution of env references. */
function setEnvReference(document: ReturnType<typeof parseDocument>, path: unknown[], envVarName: string): void {
	document.setIn(path, document.createNode(`\${{ env('${envVarName}') }}`));
}

function applySnowflakeAuthenticationMethod(
	document: ReturnType<typeof parseDocument>,
	database: Record<string, unknown>,
	index: number,
	provider: string | null,
	authenticationMethod: SnowflakeAuthMode,
	replacements: Record<string, string>,
): void {
	if (provider !== 'snowflake') {
		throw new Error('Authentication methods can only be changed for Snowflake connections.');
	}

	const method = SNOWFLAKE_AUTH_MODES.find((candidate) => candidate.value === authenticationMethod);
	if (!method) {
		throw new Error(`Unsupported Snowflake authentication method: ${authenticationMethod}`);
	}
	for (const fieldName of method.requiredFields) {
		if (!Object.hasOwn(database, fieldName) && !Object.hasOwn(replacements, fieldName)) {
			throw new Error(`${fieldName} is required for ${method.label} authentication.`);
		}
	}

	const retainedFields = new Set<string>(method.credentialFields);
	for (const fieldName of ['password', 'private_key', 'private_key_path', 'passphrase', 'token']) {
		if (!retainedFields.has(fieldName)) {
			document.deleteIn(['databases', index, fieldName]);
		}
	}
	if (authenticationMethod === 'programmatic_access_token') {
		document.setIn(['databases', index, 'authenticator'], 'programmatic_access_token');
	} else {
		document.deleteIn(['databases', index, 'authenticator']);
	}
}

function toSnowflakeAuthenticationMethod(
	authenticationMethod: Exclude<WarehouseCredentialFieldDefinition['authenticationMethod'], undefined>,
): SnowflakeAuthMode {
	return authenticationMethod === 'token' ? 'programmatic_access_token' : authenticationMethod;
}

function getNaoConfigEnvVarNames(content: string): Set<string> {
	return new Set([...content.matchAll(NAO_CONFIG_ENV_PATTERN)].map((match) => match[1]));
}

function getWarehouseConnectionNames(config: unknown): string[] {
	if (!isRecord(config) || !Array.isArray(config.databases)) {
		return [];
	}
	return config.databases.flatMap((database) => {
		const name = isRecord(database) ? normalizeString(database.name) : null;
		return name ? [name] : [];
	});
}

function toFreshWarehouseEnvVarName(baseName: string, usedNames: Set<string>): string {
	let candidate: string;
	do {
		candidate = `${baseName}_${randomBytes(8).toString('hex').toUpperCase()}`;
	} while (usedNames.has(candidate));
	return candidate;
}

function findWarehouseDatabase(
	config: unknown,
	connectionName: string,
): { database: Record<string, unknown>; index: number } {
	if (!isRecord(config) || !Array.isArray(config.databases)) {
		throw new Error('Config file is not a valid nao_config.yaml file.');
	}

	const normalizedName = normalizeString(connectionName);
	const matches = config.databases.flatMap((database, index) =>
		isRecord(database) && normalizeString(database.name) === normalizedName ? [{ database, index }] : [],
	);
	if (matches.length !== 1) {
		throw new Error(`Expected exactly one warehouse connection named "${connectionName}".`);
	}
	return matches[0];
}

function resolveWarehouseConfigValue(
	value: unknown,
	envVars: Record<string, string>,
	definition?: Pick<WarehouseCredentialFieldDefinition, 'input'>,
	isNested = false,
): unknown {
	if (typeof value === 'string') {
		const exactReference = value.match(EXACT_ENV_REFERENCE_PATTERN);
		if (exactReference) {
			const envValue = envVars[exactReference[1]] || getDeploymentEnvVar(exactReference[1]) || '';
			const shouldCoerce =
				!isNested &&
				(definition === undefined ||
					definition.input === 'boolean' ||
					definition.input === 'json' ||
					definition.input === 'number');
			return decodeWarehouseEnvValue(envValue, shouldCoerce);
		}
		return value.replace(NAO_CONFIG_ENV_PATTERN, (_reference, name: string) => {
			const resolved = decodeWarehouseEnvValue(envVars[name] || getDeploymentEnvVar(name) || '', false);
			return typeof resolved === 'string' ? resolved : JSON.stringify(resolved);
		});
	}
	if (Array.isArray(value)) {
		return value.map((item) => resolveWarehouseConfigValue(item, envVars, definition, true));
	}
	if (isRecord(value)) {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				resolveWarehouseConfigValue(item, envVars, definition, true),
			]),
		);
	}
	return value;
}

function decodeWarehouseEnvValue(value: string, coerce: boolean): unknown {
	try {
		const parsed = JSON.parse(value);
		return typeof parsed === 'string' || coerce ? parsed : value;
	} catch {
		return value;
	}
}

function toWarehouseConfigConnectionSummary(
	database: unknown,
	envVars: Record<string, string>,
	storedEnvVars: Record<string, string>,
): WarehouseConfigSummary['connections'] {
	if (!isRecord(database)) {
		return [];
	}
	const name = normalizeString(database.name);
	if (!name) {
		return [];
	}
	const provider = normalizeString(database.type);

	return [
		{
			name,
			provider,
			database: getWarehouseConnectionIdentifier(database, provider),
			fields: summarizeWarehouseConfigFields(database, name, provider, envVars, storedEnvVars),
			authenticationMethod: getAuthenticationMethod(database, provider),
			sshTunnel: summarizeSshTunnel(database, name, provider, envVars, storedEnvVars),
		},
	];
}

function getAuthenticationMethod(
	database: Record<string, unknown>,
	provider: string | null,
): SnowflakeAuthMode | undefined {
	if (provider !== 'snowflake') {
		return undefined;
	}
	if (database.authenticator === 'programmatic_access_token' || Object.hasOwn(database, 'token')) {
		return 'programmatic_access_token';
	}
	if (Object.hasOwn(database, 'private_key') || Object.hasOwn(database, 'private_key_path')) {
		return 'private_key';
	}
	if (Object.hasOwn(database, 'password')) {
		return 'password';
	}
	return undefined;
}

function summarizeSshTunnel(
	database: Record<string, unknown>,
	connectionName: string,
	provider: string | null,
	envVars: Record<string, string>,
	storedEnvVars: Record<string, string>,
): WarehouseConfigSummary['connections'][number]['sshTunnel'] {
	if (!provider || !isWarehouseProvider(provider) || !WAREHOUSE_SSH_TUNNEL_PROVIDERS.has(provider)) {
		return undefined;
	}

	const tunnel = database.ssh_tunnel;
	if (!isRecord(tunnel)) {
		return {
			configured: false,
			sshHost: null,
			sshPort: null,
			sshUsername: null,
			sshHostKey: null,
			privateKeyConfigured: false,
			passphraseConfigured: false,
		};
	}

	const resolveField = (yamlKey: string): unknown => {
		const definition = WAREHOUSE_SSH_TUNNEL_FIELDS.find((field) => field.yamlKey === yamlKey);
		const fieldEnvVars = withStoredEnvVarsOf(envVars, storedEnvVars, {
			connectionName,
			provider,
			fieldPath: ['ssh_tunnel', yamlKey],
		});
		return resolveWarehouseConfigValue(tunnel[yamlKey], fieldEnvVars, definition);
	};

	const sshHost = resolveField('ssh_host');
	const sshPort = resolveField('ssh_port');
	const sshUsername = resolveField('ssh_username');
	const sshHostKey = resolveField('ssh_host_key');

	return {
		configured: true,
		sshHost: typeof sshHost === 'string' ? sshHost : null,
		sshPort: typeof sshPort === 'number' ? sshPort : null,
		sshUsername: typeof sshUsername === 'string' ? sshUsername : null,
		sshHostKey: typeof sshHostKey === 'string' ? sshHostKey : null,
		privateKeyConfigured: Object.hasOwn(tunnel, 'ssh_private_key'),
		passphraseConfigured: Object.hasOwn(tunnel, 'ssh_private_key_passphrase'),
	};
}

function getWarehouseConnectionIdentifier(database: Record<string, unknown>, provider: string | null): string | null {
	const field = provider && isWarehouseProvider(provider) ? getWarehouseIdentifierField(provider) : 'database';
	const identifier = normalizeIdentifyingValue(database[field]);
	return identifier && !ENV_REFERENCE_PATTERN.test(identifier) ? identifier : null;
}

function summarizeWarehouseConfigFields(
	database: Record<string, unknown>,
	connectionName: string,
	provider: string | null,
	envVars: Record<string, string>,
	storedEnvVars: Record<string, string>,
): WarehouseConfigSummary['connections'][number]['fields'] {
	if (!provider || !isWarehouseProvider(provider)) {
		return [];
	}
	const definitions: readonly WarehouseCredentialFieldDefinition[] = WAREHOUSE_PROVIDER_CATALOG[provider].fields;
	return definitions
		.filter((definition) => definition.onboarding !== 'hidden')
		.map((definition) => {
			const configured = Object.hasOwn(database, definition.yamlKey);
			return {
				name: definition.yamlKey,
				label: definition.label,
				configured,
				source: configured ? getConfigFieldSource(database[definition.yamlKey]) : null,
				value: configured
					? getWarehouseConfigFormValue(
							database[definition.yamlKey],
							definition,
							withStoredEnvVarsOf(envVars, storedEnvVars, {
								connectionName,
								provider,
								fieldPath: [definition.yamlKey],
							}),
						)
					: null,
			};
		});
}

/** A stored variable resolves only in the field it was created for, so a secret never shows up in a plain field. */
function withStoredEnvVarsOf(
	envVars: Record<string, string>,
	storedEnvVars: Record<string, string>,
	owner: StoredEnvVarOwner,
): Record<string, string> {
	const ownedEnvVars = Object.entries(storedEnvVars).filter(([name]) => isStoredEnvVarOf(name, owner));
	return { ...envVars, ...Object.fromEntries(ownedEnvVars) };
}

/** Matches the names onboarding and the credentials editor give to the variable of one field. */
function isStoredEnvVarOf(name: string, { connectionName, provider, fieldPath }: StoredEnvVarOwner): boolean {
	const fieldSegments = fieldPath.map(normalizeWarehouseEnvSegment);
	const onboardingName = ['NAO_ONBOARDING', normalizeWarehouseEnvSegment(provider), ...fieldSegments].join('_');
	const editorPrefix = `NAO_WAREHOUSE_${normalizeWarehouseEnvSegment(connectionName)}_${fieldSegments.at(-1)}_`;
	return (
		name === onboardingName ||
		(name.startsWith(editorPrefix) && EDITOR_ENV_VAR_SUFFIX_PATTERN.test(name.slice(editorPrefix.length)))
	);
}

function getWarehouseConfigFormValue(
	value: unknown,
	definition: WarehouseCredentialFieldDefinition,
	envVars: Record<string, string>,
): string | null {
	if (definition.secret) {
		return null;
	}
	const resolved = resolveWarehouseConfigValue(value, envVars, definition);
	return typeof resolved === 'string' || typeof resolved === 'number' || typeof resolved === 'boolean'
		? String(resolved)
		: null;
}

function getConfigFieldSource(value: unknown): 'env' | 'literal' | 'mixed' {
	if (typeof value === 'string') {
		if (EXACT_ENV_REFERENCE_PATTERN.test(value)) {
			return 'env';
		}
		return ENV_REFERENCE_PATTERN.test(value) ? 'mixed' : 'literal';
	}
	const children = Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : [];
	if (children.length === 0) {
		return 'literal';
	}
	const sources = children.map(getConfigFieldSource);
	if (sources.every((source) => source === 'env')) {
		return 'env';
	}
	return sources.every((source) => source === 'literal') ? 'literal' : 'mixed';
}

function normalizeWarehouseEnvSegment(value: string): string {
	return value
		.trim()
		.toUpperCase()
		.replace(/[^A-Z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');
}

/** Whether every database of nao_config.yaml sets `allow_listed_only`, so SQL can read only its synced tables. */
export function areAllDatabasesAllowListedOnly(projectFolder: string): boolean {
	const config = loadProjectConfig(projectFolder);
	if (!isRecord(config) || !Array.isArray(config.databases) || config.databases.length === 0) {
		return false;
	}
	return config.databases.every((database) => isRecord(database) && database.allow_listed_only === true);
}

/** The `semantic_layer` section of nao_config.yaml, else its Power BI semantic models, or null when the project declares none. */
export function extractConfiguredSemanticLayer(projectFolder: string): ConfiguredSemanticLayer | null {
	const configPath = path.join(projectFolder, 'nao_config.yaml');
	if (!fs.existsSync(configPath)) {
		return null;
	}

	const config = loadConfig(configPath);
	if (!isRecord(config)) {
		return null;
	}
	if (!isRecord(config.semantic_layer)) {
		return powerbiSemanticLayerFrom(config.powerbi);
	}

	const semanticLayer = config.semantic_layer;
	const manifestPath = normalizeString(semanticLayer.manifest_path);
	if (!manifestPath) {
		return null;
	}
	return {
		type: normalizeString(semanticLayer.type) ?? 'metricflow',
		manifestPath,
		database: normalizeString(semanticLayer.database),
	};
}

function powerbiSemanticLayerFrom(powerbi: unknown): ConfiguredSemanticLayer | null {
	if (!isRecord(powerbi) || !Array.isArray(powerbi.semantic_models) || powerbi.semantic_models.length === 0) {
		return null;
	}
	return { type: POWERBI_SEMANTIC_LAYER, manifestPath: null, database: normalizeString(powerbi.database) };
}

/** The `query_tag` section of nao_config.yaml, or null when the project declares none or an invalid one. */
export function extractConfiguredSqlQueryTag(projectFolder: string): SqlQueryTagConfig | null {
	const config = loadProjectConfig(projectFolder);
	if (!isRecord(config) || !isRecord(config.query_tag)) {
		return null;
	}

	const { template, position = DEFAULT_SQL_QUERY_TAG_POSITION } = config.query_tag;
	const isValidTemplate =
		typeof template === 'string' && template.trim() !== '' && template.length <= SQL_QUERY_TAG_TEMPLATE_MAX_LENGTH;
	return isValidTemplate && isSqlQueryTagPosition(position) ? { template, position } : null;
}

/** The `test` section of nao_config.yaml, read with the same defaults and validation as `nao test`. */
export function extractConfiguredTestSettings(projectFolder: string): ConfiguredTestSettings {
	const config = loadProjectConfig(projectFolder);
	const testConfig = isRecord(config) && isRecord(config.test) ? config.test : {};
	const errors: string[] = [];

	const models = parseTestModels(testConfig.models, errors);
	const attempts = testConfig.k ?? 1;
	const isValidAttempts = isPositiveInteger(attempts);
	if (!isValidAttempts) {
		errors.push(`test.k must be an integer of at least 1, got ${JSON.stringify(attempts)}.`);
	}
	const threads = testConfig.threads ?? null;
	const isValidThreads = threads === null || isPositiveInteger(threads);
	if (!isValidThreads) {
		errors.push(`test.threads must be an integer of at least 1, got ${JSON.stringify(threads)}.`);
	}
	const maxConcurrentThreads = testConfig.max_concurrent_threads ?? null;
	const isValidMaxConcurrentThreads = maxConcurrentThreads === null || isPositiveInteger(maxConcurrentThreads);
	if (!isValidMaxConcurrentThreads) {
		errors.push(
			`test.max_concurrent_threads must be an integer of at least 1, got ${JSON.stringify(maxConcurrentThreads)}.`,
		);
	}
	const tolerances = testComparisonTolerancesSchema.safeParse(testConfig.comparison ?? {});
	if (!tolerances.success) {
		errors.push(`test.comparison is invalid: ${z.prettifyError(tolerances.error)}`);
	}

	return {
		models,
		attempts: isValidAttempts ? attempts : 1,
		threads: isValidThreads ? threads : null,
		maxConcurrentThreads: isValidMaxConcurrentThreads ? maxConcurrentThreads : null,
		tolerances: tolerances.success ? tolerances.data : DEFAULT_TEST_COMPARISON_TOLERANCES,
		schedules: parseTestSchedules(testConfig.schedules, errors),
		errors,
	};
}

/** The valid entries of `test.schedules`, each one a cron with the tags, models and attempts it overrides. */
function parseTestSchedules(schedules: unknown, errors: string[]): TestScheduleSettings[] {
	if (schedules === undefined || schedules === null) {
		return [];
	}
	if (!Array.isArray(schedules)) {
		errors.push('test.schedules must be a list of { cron, tags, models, k } entries.');
		return [];
	}
	return schedules.flatMap((schedule) => {
		const scheduleErrors: string[] = [];
		const parsed = parseTestSchedule(schedule, scheduleErrors);
		errors.push(...scheduleErrors);
		return scheduleErrors.length === 0 ? [parsed] : [];
	});
}

function parseTestSchedule(schedule: unknown, errors: string[]): TestScheduleSettings {
	const entry = isRecord(schedule) ? schedule : {};
	const cron = typeof entry.cron === 'string' ? entry.cron.trim() : '';
	const cronError = cron ? getTestScheduleCronError(cron) : `expected a 'cron', got ${JSON.stringify(schedule)}.`;
	if (cronError) {
		errors.push(`test.schedules has an invalid entry: ${cronError}`);
	}
	const tags = entry.tags ?? [];
	const isValidTags = Array.isArray(tags) && tags.every((tag) => typeof tag === 'string' && tag.trim());
	if (!isValidTags) {
		errors.push(`test.schedules tags must be a list of tags, got ${JSON.stringify(tags)}.`);
	}
	const attempts = entry.k ?? null;
	const isValidAttempts = attempts === null || isPositiveInteger(attempts);
	if (!isValidAttempts) {
		errors.push(`test.schedules k must be an integer of at least 1, got ${JSON.stringify(attempts)}.`);
	}
	return {
		cron,
		tags: isValidTags ? tags.map((tag: string) => tag.trim()) : [],
		models: parseTestModels(entry.models, errors),
		attempts: isValidAttempts ? attempts : null,
	};
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function parseTestModels(models: unknown, errors: string[]): TestModelSelection[] | null {
	if (models === undefined || models === null) {
		return null;
	}
	if (!Array.isArray(models)) {
		errors.push(`test.models must be a list of ${TEST_MODEL_FORMAT} or ${TEST_MODEL_OBJECT_FORMAT} entries.`);
		return null;
	}
	const parsed = models.flatMap((model) => {
		const selection = parseTestModelEntry(model);
		if (typeof selection === 'string') {
			errors.push(selection);
			return [];
		}
		return [selection];
	});
	return parsed.length > 0 ? parsed : null;
}

/** A `provider:model_id` entry, or an object naming its credential and reasoning efforts. */
function parseTestModelEntry(entry: unknown): TestModelSelection | string {
	const invalidEntry = `test.models has an invalid entry ${JSON.stringify(entry)}, expected`;
	if (!isRecord(entry)) {
		return parseTestModel(entry) ?? `${invalidEntry} ${TEST_MODEL_FORMAT}.`;
	}
	const model = parseTestModel(entry.model);
	const unknownKeys = Object.keys(entry).filter(
		(key) => key !== 'model' && key !== 'llm_config_id' && key !== 'reasoning_efforts',
	);
	const llmConfigId =
		entry.llm_config_id === undefined || entry.llm_config_id === null ? null : normalizeString(entry.llm_config_id);
	if (!model || unknownKeys.length > 0 || (entry.llm_config_id != null && !llmConfigId)) {
		return `${invalidEntry} ${TEST_MODEL_OBJECT_FORMAT}.`;
	}
	const selectedModel = llmConfigId ? { ...model, llmConfigId } : model;
	if (entry.reasoning_efforts === undefined || entry.reasoning_efforts === null) {
		return selectedModel;
	}
	const reasoningEfforts = parseReasoningEfforts(selectedModel, entry.reasoning_efforts);
	return typeof reasoningEfforts === 'string' ? reasoningEfforts : { ...selectedModel, reasoningEfforts };
}

function parseTestModel(model: unknown): LlmSelectedModel | null {
	if (typeof model !== 'string') {
		return null;
	}
	const separatorIndex = model.indexOf(':');
	const provider = model.slice(0, separatorIndex);
	const modelId = model.slice(separatorIndex + 1);
	return separatorIndex > 0 && modelId && isLlmProvider(provider) ? { provider, modelId } : null;
}

/** The efforts listed for a model, from the lowest, or the error naming the ones it does not support. */
function parseReasoningEfforts(model: LlmSelectedModel, efforts: unknown): ActiveEffort[] | string {
	const label = `test.models reasoning_efforts of ${model.provider}:${model.modelId}`;
	const supported = getModelReasoningEfforts(model.provider, model.modelId);
	if (supported.length === 0) {
		return `${label}: this model has no reasoning efforts to pick.`;
	}
	if (efforts === 'all') {
		return supported;
	}
	if (!Array.isArray(efforts) || efforts.length === 0) {
		return `${label} must be 'all' or a list of efforts among ${supported.join(', ')}.`;
	}
	const unsupported = efforts.filter((effort: unknown) => {
		return !supported.some((candidate) => candidate === effort);
	});
	if (unsupported.length > 0) {
		return `${label} has unsupported efforts ${unsupported.map((effort) => JSON.stringify(effort)).join(', ')}, expected some of ${supported.join(', ')}.`;
	}
	return supported.filter((effort) => efforts.includes(effort));
}

function deriveDatabaseNameFromPath(databasePath: string): string {
	const trimmedPath = databasePath.trim();
	if (trimmedPath === ':memory:') {
		return 'memory';
	}
	const pathWithoutQuery = stripQueryString(trimmedPath);
	if (/^(?:md|motherduck):/i.test(pathWithoutQuery)) {
		const remainder = pathWithoutQuery.slice(pathWithoutQuery.indexOf(':') + 1);
		return remainder.trim() || 'motherduck';
	}
	return path.parse(pathWithoutQuery).name;
}

function stripQueryString(databasePath: string): string {
	return databasePath.split('?', 1)[0];
}

function normalizeString(value: unknown): string | null {
	return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function normalizeIdentifyingValue(value: unknown): string | null {
	if (typeof value === 'number' && Number.isFinite(value)) {
		return String(value);
	}
	return normalizeString(value);
}

function loadConfig(configPath: string): unknown {
	const configSignature = getStatSignature(configPath);
	if (configSignature === 'missing') {
		parsedConfigCache.delete(configPath);
		return null;
	}

	const cached = parsedConfigCache.get(configPath);
	if (
		cached &&
		cached.configSignature === configSignature &&
		cached.referencedFiles.every((ref) => getEntrySignature(ref.path) === ref.signature)
	) {
		parsedConfigCache.delete(configPath);
		parsedConfigCache.set(configPath, cached);
		return cached.value;
	}

	try {
		const { resolved, referencedFiles } = resolveFileReferencesWithPaths(
			yaml.load(fs.readFileSync(configPath, 'utf-8')),
			path.dirname(configPath),
		);
		parsedConfigCache.delete(configPath);
		if (parsedConfigCache.size >= CONFIG_CACHE_MAX_ENTRIES) {
			parsedConfigCache.delete(parsedConfigCache.keys().next().value ?? configPath);
		}
		parsedConfigCache.set(configPath, {
			configSignature,
			referencedFiles: referencedFiles.map((refPath) => ({
				path: refPath,
				signature: getEntrySignature(refPath),
			})),
			value: resolved,
		});
		return resolved;
	} catch (err) {
		logger.warn(`Failed to read or parse ${configPath}: ${err instanceof Error ? err.message : String(err)}`, {
			source: 'system',
		});
		return null;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseRepoFullName(url: string): { repoFullName: string; provider: RepoProvider } | null {
	const githubRepoFullName = parseGithubRemoteRepoFullName(url);
	if (githubRepoFullName) {
		return { repoFullName: githubRepoFullName, provider: 'github' };
	}

	const gitlabRepoFullName = parseGitlabRepoFullName(url);
	if (gitlabRepoFullName) {
		return { repoFullName: gitlabRepoFullName, provider: 'gitlab' };
	}

	return null;
}

function parseGitlabRepoFullName(url: string): string | null {
	const host = gitlabBaseUrl().replace(/^https?:\/\//, '');
	const match = url.match(new RegExp(`${escapeRegExp(host)}[:/](.+?)(?:\\.git)?(?:[#?].*)?$`, 'i'));
	return match ? match[1] : null;
}

export function createNewConnectionName(content: string, provider: string, storedNames: Iterable<string>): string {
	const configuredNames =
		extractWarehouseConfigSummaryFromYaml(content)?.connections.map((connection) => connection.name) ?? [];
	const names = new Set([...configuredNames, ...storedNames].map((name) => normalizeWarehouseEnvSegment(name)));

	for (let suffix = 1; ; suffix++) {
		const candidate = suffix === 1 ? provider : `${provider}-${suffix}`;
		if (!names.has(normalizeWarehouseEnvSegment(candidate))) {
			return candidate;
		}
	}
}

export function appendWarehouseConnectionToYaml({
	content,
	configHash,
	connectionName,
	provider,
	databaseConfig,
	envVars,
	reservedEnvVarNames,
}: {
	content: string;
	configHash: string;
	connectionName: string;
	provider: string;
	databaseConfig: Record<string, unknown>;
	envVars: Record<string, string>;
	reservedEnvVarNames: Iterable<string>;
}): { yaml: string; envVars: Record<string, string> } {
	const hash = createHash('sha256').update(content).digest('hex');
	if (hash !== configHash) {
		throw new Error('Config file nao_config.yaml has been modified since it was read.');
	}

	const document = parseDocument(content);
	if (document.errors.length > 0) {
		throw new Error(`Failed to parse config file nao_config.yaml: ${document.errors[0].message}`);
	}

	const config = document.toJS();
	if (!isRecord(config) || !Array.isArray(config.databases)) {
		throw new Error('Config file is not a valid Nao_config.yaml file.');
	}

	const existingNames = getWarehouseConnectionNames(config);
	if (existingNames.includes(connectionName)) {
		throw new Error(`Connection name "${connectionName}" already exists in the config file.`);
	}
	assertUniqueWarehouseEnvPrefixes([...existingNames, connectionName]);

	const usedEnvVarNames = new Set(reservedEnvVarNames);
	for (const reference of content.matchAll(NAO_CONFIG_ENV_PATTERN)) {
		usedEnvVarNames.add(reference[1]);
	}

	const onboardingPrefix = `NAO_ONBOARDING_${normalizeWarehouseEnvSegment(provider)}_`;
	const renamedEnvVars: Record<string, string> = {};
	const envVarRenames = new Map<string, string>();

	for (const [oldName, value] of Object.entries(envVars)) {
		if (!oldName.startsWith(onboardingPrefix)) {
			throw new Error(`Unexpected onboarding environment variable: ${oldName}`);
		}
		const fieldName = oldName.slice(onboardingPrefix.length);
		const baseName = toWarehouseEnvVarName(connectionName, fieldName);
		const newName = toFreshWarehouseEnvVarName(baseName, usedEnvVarNames);
		envVarRenames.set(oldName, newName);
		renamedEnvVars[newName] = value;
		usedEnvVarNames.add(newName);
	}

	const remappedConfig = remapWarehouseEnvReferences(databaseConfig, envVarRenames);
	const fields = Object.fromEntries(
		Object.entries(remappedConfig).filter(([name]) => !['name', 'type', 'templates'].includes(name)),
	);

	document.addIn(['databases'], {
		name: connectionName,
		type: provider,
		...fields,
		templates: ['columns', 'preview'],
	});

	return {
		yaml: document.toString(),
		envVars: renamedEnvVars,
	};
}

function remapWarehouseEnvReferences(value: unknown, renames: Map<string, string>): Record<string, unknown> {
	const remap = (item: unknown): unknown => {
		if (typeof item === 'string') {
			return item.replace(NAO_CONFIG_ENV_PATTERN, (reference, oldName: string) => {
				const newName = renames.get(oldName);
				if (!newName) {
					throw new Error(`Missing value for environment variable ${oldName}.`);
				}
				return reference.replace(oldName, newName);
			});
		}
		if (Array.isArray(item)) {
			return item.map(remap);
		}
		if (isRecord(item)) {
			return Object.fromEntries(Object.entries(item).map(([key, child]) => [key, remap(child)]));
		}
		return item;
	};
	return remap(value) as Record<string, unknown>;
}
