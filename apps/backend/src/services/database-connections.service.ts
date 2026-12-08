import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { TRPCError } from '@trpc/server';
import { isMap, parseDocument } from 'yaml';
import { z } from 'zod/v4';

import { env } from '../env';
import * as projectQueries from '../queries/project.queries';
import { validateWarehouseCredentials } from './onboarding/warehouse-provisioning';
import { updateProjectEnvVars } from './project.service';
import { getProjectWarehouseEnvVars } from './warehouse-credentials';
import type { WarehouseProvider } from '../types/warehouse';
import { warehouseProviderSchema } from '../types/warehouse';
import { resolveEnvReferences } from '../utils/nao-config';
import { readProjectFile } from '../utils/project-file';
import { canonicalizeWriteRoot, resolveWritePath, writeFileAtomically } from '../utils/safe-file-write';

const connectionNameSchema = z
	.string()
	.trim()
	.min(1)
	.max(64)
	.regex(
		/^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u,
		'Connection names may use Unicode letters and numbers, hyphens, and underscores.',
	);

export const databaseConnectionInputSchema = z.object({
	name: connectionNameSchema,
	existingName: connectionNameSchema.optional(),
	provider: warehouseProviderSchema,
	credentials: z.record(z.string(), z.unknown()),
});

export const deleteDatabaseConnectionInputSchema = z.object({ name: connectionNameSchema });

type DatabaseConnectionInput = z.infer<typeof databaseConnectionInputSchema>;

type DatabaseConnectionSettingsItem = {
	name: string;
	provider: string;
	database: string | null;
	host: string | null;
	port: number | null;
	credentials: Record<string, unknown>;
	editable: boolean;
};

const SENSITIVE_FIELD = /(password|secret|token|private.?key|passphrase|credential|api.?key|access.?key)/i;
const DATABASE_ENV_PREFIX = 'NAO_DATABASE_';
const SETTINGS_EDITABLE_PROVIDERS = new Set([
	'athena',
	'bigquery',
	'clickhouse',
	'databricks',
	'fabric',
	'motherduck',
	'mssql',
	'mysql',
	'postgres',
	'redshift',
	'snowflake',
	'starrocks',
	'trino',
]);

// 统一读取配置与密钥引用，列表只返回脱敏后的连接信息。
export async function getProjectDatabaseConnections(
	projectId: string,
	projectPath: string | null,
): Promise<DatabaseConnectionSettingsItem[]> {
	const document = readDatabaseConfig(projectPath, false);
	if (!document) {
		return [];
	}
	const config = document.toJS();
	if (!isRecord(config) || !Array.isArray(config.databases)) {
		return [];
	}

	const storedEnvVars = await getResolvedProjectConfigEnvVars(projectId);
	const connections: DatabaseConnectionSettingsItem[] = [];
	for (const entry of config.databases) {
		if (!isRecord(entry) || typeof entry.name !== 'string' || typeof entry.type !== 'string') {
			continue;
		}
		const resolved = resolveEnvReferences(entry, storedEnvVars);
		if (!isRecord(resolved)) {
			continue;
		}
		const credentials = databaseConfigToWarehouseCredentials(entry.type, resolved);
		connections.push({
			name: entry.name,
			provider: entry.type,
			database: firstString(resolved.database, resolved.schema_name, resolved.dataset_id, resolved.catalog),
			host: firstString(resolved.host, resolved.server_hostname),
			port: getNumericPort(resolved.port),
			credentials: maskSensitiveFields(credentials),
			editable: isSettingsEditableProvider(entry.type, resolved),
		});
	}
	return connections.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }));
}

export async function testProjectDatabaseConnection(
	userId: string,
	projectId: string,
	projectPath: string | null,
	input: DatabaseConnectionInput,
) {
	const credentials = await mergeExistingCredentials(projectId, projectPath, input);
	return validateWarehouseCredentials(userId, { provider: input.provider, credentials });
}

export async function saveProjectDatabaseConnection(
	userId: string,
	projectId: string,
	projectPath: string | null,
	input: DatabaseConnectionInput,
): Promise<{ name: string; provider: WarehouseProvider }> {
	const projectRoot = requireProjectPath(projectPath);
	const document = readDatabaseConfig(projectRoot, true)!;
	const existingEntries = getDatabaseEntries(document);
	const collision = existingEntries.find(
		(entry) => entry.name.toLowerCase() === input.name.toLowerCase() && entry.name !== input.existingName,
	);
	if (collision) {
		throw new TRPCError({ code: 'CONFLICT', message: `A database named “${input.name}” already exists.` });
	}

	const previousEntry = input.existingName
		? existingEntries.find((entry) => entry.name === input.existingName)
		: undefined;
	if (input.existingName && !previousEntry) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'The database connection no longer exists.' });
	}

	const credentials = await mergeExistingCredentials(projectId, projectRoot, input, previousEntry);
	await validateWarehouseCredentials(userId, { provider: input.provider, credentials });
	const prepared = await prepareDatabaseConfig(input.name, input.provider, credentials);
	const nextEntry = {
		...(previousEntry ?? { templates: ['columns', 'preview'] }),
		...prepared.database_config,
		name: input.name,
		type: input.provider,
	};
	const nextEntries = existingEntries.filter(
		(entry) => entry.name !== input.existingName && entry.name !== input.name,
	);
	nextEntries.push(nextEntry);
	document.set('databases', nextEntries);

	const oldEnvVars = await projectQueries.getEnvVars(projectId);
	const nextEnvVars = { ...oldEnvVars, ...prepared.env_vars };
	removeUnusedManagedDatabaseEnvVars(nextEnvVars, oldEnvVars, input.existingName, nextEntries);
	await updateConfigAndEnvVars(projectId, projectRoot, document, oldEnvVars, nextEnvVars);
	return { name: input.name, provider: input.provider };
}

export async function deleteProjectDatabaseConnection(
	projectId: string,
	projectPath: string | null,
	name: string,
): Promise<{ deleted: true }> {
	const projectRoot = requireProjectPath(projectPath);
	const document = readDatabaseConfig(projectRoot, false);
	if (!document) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'The database connection no longer exists.' });
	}
	const existingEntries = getDatabaseEntries(document);
	if (!existingEntries.some((entry) => entry.name === name)) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'The database connection no longer exists.' });
	}
	const nextEntries = existingEntries.filter((entry) => entry.name !== name);
	document.set('databases', nextEntries);
	const oldEnvVars = await projectQueries.getEnvVars(projectId);
	const nextEnvVars = { ...oldEnvVars };
	removeUnusedManagedDatabaseEnvVars(nextEnvVars, oldEnvVars, name, nextEntries);
	await updateConfigAndEnvVars(projectId, projectRoot, document, oldEnvVars, nextEnvVars);
	return { deleted: true };
}

async function mergeExistingCredentials(
	projectId: string,
	projectPath: string | null,
	input: DatabaseConnectionInput,
	knownEntry?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	if (!input.existingName) {
		return input.credentials;
	}
	const entry = knownEntry ?? findDatabaseEntry(readDatabaseConfig(projectPath, false), input.existingName);
	if (!entry) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'The database connection no longer exists.' });
	}
	if (entry.type !== input.provider) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'The database type cannot be changed while editing.' });
	}
	const storedEnvVars = await getResolvedProjectConfigEnvVars(projectId);
	const resolved = resolveEnvReferences(entry, storedEnvVars);
	if (!isRecord(resolved)) {
		return input.credentials;
	}
	const oldCredentials = databaseConfigToWarehouseCredentials(input.provider, resolved);
	return mergeEmptySensitiveValues(input.credentials, oldCredentials);
}

async function prepareDatabaseConfig(
	name: string,
	provider: WarehouseProvider,
	credentials: Record<string, unknown>,
): Promise<{ database_config: Record<string, unknown>; env_vars: Record<string, string> }> {
	const response = await fetch(`http://localhost:${env.FASTAPI_PORT}/warehouse/prepare`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'X-Nao-Internal-Secret': env.BETTER_AUTH_SECRET,
		},
		body: JSON.stringify({
			provider,
			credentials: toSnakeCaseRecord(credentials),
			connection_name: name,
		}),
		signal: AbortSignal.timeout(30_000),
	});
	if (!response.ok) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'Could not prepare the database configuration.' });
	}
	const result = await response.json();
	if (!isRecord(result) || !isRecord(result.database_config) || !isRecord(result.env_vars)) {
		throw new TRPCError({
			code: 'INTERNAL_SERVER_ERROR',
			message: 'The database configuration service returned an invalid response.',
		});
	}
	return {
		database_config: result.database_config,
		env_vars: Object.fromEntries(
			Object.entries(result.env_vars).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
		),
	};
}

async function updateConfigAndEnvVars(
	projectId: string,
	projectRoot: string,
	document: ReturnType<typeof parseDocument>,
	oldEnvVars: Record<string, string>,
	nextEnvVars: Record<string, string>,
): Promise<void> {
	const root = canonicalizeWriteRoot(projectRoot);
	const target = resolveWritePath(root, 'nao_config.yaml');
	const content = document.toString({ indent: 2, lineWidth: 0 });
	// 先保存环境变量，再原子更新 YAML；文件写入失败时回滚环境变量。
	await updateProjectEnvVars(projectId, nextEnvVars);
	try {
		writeFileAtomically({ root, target, displayPath: 'nao_config.yaml', content });
	} catch (error) {
		await updateProjectEnvVars(projectId, oldEnvVars);
		throw error;
	}
}

function readDatabaseConfig(projectPath: string | null, createIfMissing: boolean) {
	if (!projectPath) {
		if (createIfMissing) {
			throw new TRPCError({ code: 'BAD_REQUEST', message: 'This project has no configured folder.' });
		}
		return null;
	}
	const configPath = path.join(projectPath, 'nao_config.yaml');
	const source = fs.existsSync(configPath)
		? readProjectFile(projectPath, 'nao_config.yaml')
		: createIfMissing
			? 'databases: []\n'
			: null;
	if (source === null) {
		return null;
	}
	const document = parseDocument(source, { uniqueKeys: true });
	if (document.errors.length > 0) {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: 'nao_config.yaml contains invalid YAML and cannot be updated.',
		});
	}
	if (!isMap(document.contents)) {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: 'nao_config.yaml must contain a YAML object at its root.',
		});
	}
	return document;
}

function getDatabaseEntries(document: ReturnType<typeof parseDocument>): Record<string, unknown>[] {
	const config = document.toJS();
	if (!isRecord(config)) {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: 'nao_config.yaml must contain a YAML object at its root.',
		});
	}
	if (config.databases === undefined) {
		return [];
	}
	if (!Array.isArray(config.databases) || !config.databases.every(isRecord)) {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: 'The databases section in nao_config.yaml must be a list of objects.',
		});
	}
	return config.databases;
}

function findDatabaseEntry(
	document: ReturnType<typeof parseDocument> | null,
	name: string,
): Record<string, unknown> | undefined {
	return document ? getDatabaseEntries(document).find((entry) => entry.name === name) : undefined;
}

function databaseConfigToWarehouseCredentials(
	provider: string,
	config: Record<string, unknown>,
): Record<string, unknown> {
	const sshTunnel = toCamelCaseRecord(config.ssh_tunnel);
	switch (provider) {
		case 'athena':
			return {
				regionName: config.region_name,
				s3StagingDir: config.s3_staging_dir,
				workGroup: config.work_group,
				schemaName: config.schema_name,
				awsAccessKeyId: config.aws_access_key_id,
				awsSecretAccessKey: config.aws_secret_access_key,
				awsSessionToken: config.aws_session_token,
			};
		case 'bigquery':
			return {
				projectId: config.project_id,
				datasetId: config.dataset_id,
				credentialsJson: config.credentials_json,
				location: config.location,
			};
		case 'databricks':
			return {
				serverHostname: config.server_hostname,
				httpPath: config.http_path,
				accessToken: config.access_token,
				catalog: config.catalog,
				schemaName: config.schema_name,
			};
		case 'fabric':
			return {
				host: config.host,
				port: config.port,
				database: config.database,
				clientId: config.client_id,
				clientSecret: config.client_secret,
				tenantId: config.tenant_id,
			};
		case 'motherduck':
			return { database: config.database, token: config.token };
		case 'snowflake':
			return {
				database: config.database,
				schemaName: config.schema_name,
				warehouse: config.warehouse,
				accountId: config.account_id,
				username: config.username,
				authMode:
					firstString(config.auth_mode, config.authenticator) ??
					(config.token ? 'programmatic_access_token' : config.private_key ? 'private_key' : 'password'),
				password: config.password,
				privateKey: config.private_key,
				passphrase: config.passphrase,
				token: config.token,
				role: config.role,
			};
		case 'trino':
			return {
				host: config.host,
				port: config.port,
				user: config.user,
				catalog: config.catalog,
				httpScheme: config.http_scheme,
				password: config.password,
				schemaName: config.schema_name,
			};
		case 'clickhouse':
			return {
				host: config.host,
				port: config.port,
				user: config.user,
				database: config.database,
				password: config.password,
				protocol: config.protocol,
				secure: config.secure,
			};
		case 'mssql':
		case 'mysql':
		case 'postgres':
		case 'redshift':
		case 'starrocks':
			return {
				host: config.host,
				port: config.port,
				user: config.user,
				database: config.database,
				password: config.password,
				schemaName: config.schema_name,
				...(provider === 'mssql' && { driver: config.driver }),
				...(provider === 'redshift' && { authMode: config.auth_mode }),
				...(provider === 'starrocks' && { catalog: config.catalog }),
				...(sshTunnel && { sshTunnel }),
			};
		default:
			return {};
	}
}

function removeUnusedManagedDatabaseEnvVars(
	nextEnvVars: Record<string, string>,
	oldEnvVars: Record<string, string>,
	oldName: string | undefined,
	remainingEntries: Record<string, unknown>[],
): void {
	if (!oldName) {
		return;
	}
	const stillReferenced = new Set(collectEnvironmentReferences(remainingEntries));
	const oldPrefixes = getDatabaseEnvPrefixes(oldName);
	for (const name of Object.keys(oldEnvVars)) {
		if (oldPrefixes.some((prefix) => name.startsWith(prefix)) && !stillReferenced.has(name)) {
			delete nextEnvVars[name];
		}
	}
}

function collectEnvironmentReferences(value: unknown, names = new Set<string>()): string[] {
	if (typeof value === 'string') {
		for (const match of value.matchAll(/\$?\{\{\s*env\(\s*['"]([^'"]+)['"]\s*\)\s*\}\}/g)) {
			names.add(match[1]);
		}
	} else if (Array.isArray(value)) {
		value.forEach((item) => collectEnvironmentReferences(item, names));
	} else if (isRecord(value)) {
		Object.values(value).forEach((item) => collectEnvironmentReferences(item, names));
	}
	return [...names];
}

// 用完整哈希隔离各连接的密钥变量，避免中文名称归一化后发生重名。
function getDatabaseEnvPrefix(name: string): string {
	return `${DATABASE_ENV_PREFIX}${createHash('sha256').update(name).digest('hex').toUpperCase()}_`;
}

// 同时识别旧版名称前缀，以便编辑或删除旧配置时清理未再引用的变量。
function getDatabaseEnvPrefixes(name: string): string[] {
	const legacyPrefix = `${DATABASE_ENV_PREFIX}${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_`;
	return [legacyPrefix, getDatabaseEnvPrefix(name)];
}

function toDatabaseConfigEnvVars(envVars: Record<string, string>): Record<string, string> {
	return Object.fromEntries(
		Object.entries(envVars).map(([name, value]) => {
			if (!name.startsWith(DATABASE_ENV_PREFIX) && !name.startsWith('NAO_ONBOARDING_')) {
				return [name, value];
			}
			try {
				const decoded: unknown = JSON.parse(value);
				return [
					name,
					typeof decoded === 'string' || typeof decoded === 'number' || typeof decoded === 'boolean'
						? String(decoded)
						: value,
				];
			} catch {
				return [name, value];
			}
		}),
	);
}

async function getResolvedProjectConfigEnvVars(projectId: string): Promise<Record<string, string>> {
	const [projectEnvVars, warehouseEnvVars] = await Promise.all([
		projectQueries.getEnvVars(projectId),
		getProjectWarehouseEnvVars(projectId),
	]);
	return toDatabaseConfigEnvVars({ ...projectEnvVars, ...warehouseEnvVars });
}

function mergeEmptySensitiveValues(
	credentials: Record<string, unknown>,
	existingCredentials: Record<string, unknown>,
): Record<string, unknown> {
	const merged: Record<string, unknown> = { ...credentials };
	for (const [key, value] of Object.entries(credentials)) {
		const oldValue = existingCredentials[key];
		if (isRecord(value) && isRecord(oldValue)) {
			merged[key] = mergeEmptySensitiveValues(value, oldValue);
		} else if (SENSITIVE_FIELD.test(key) && (value === undefined || value === '') && oldValue !== undefined) {
			merged[key] = oldValue;
		}
	}
	return merged;
}

function maskSensitiveFields(credentials: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(credentials).map(([key, value]) => [
			key,
			SENSITIVE_FIELD.test(key)
				? ''
				: isRecord(value)
					? maskSensitiveFields(value)
					: Array.isArray(value)
						? value.map((item) => (isRecord(item) ? maskSensitiveFields(item) : item))
						: value,
		]),
	);
}

function toSnakeCaseRecord(value: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(value)
			.filter(([, item]) => item !== undefined)
			.map(([key, item]) => [
				key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
				isRecord(item) ? toSnakeCaseRecord(item) : item,
			]),
	);
}

function toCamelCaseRecord(value: unknown): Record<string, unknown> | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	return Object.fromEntries(
		Object.entries(value).map(([key, item]) => [
			key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase()),
			isRecord(item) ? toCamelCaseRecord(item) : item,
		]),
	);
}

function firstString(...values: unknown[]): string | null {
	return values.find((value): value is string => typeof value === 'string' && value.length > 0) ?? null;
}

function getNumericPort(value: unknown): number | null {
	if (typeof value === 'number' && Number.isFinite(value)) {
		return value;
	}
	if (typeof value === 'string' && /^\d+$/.test(value)) {
		return Number(value);
	}
	return null;
}

function isSettingsEditableProvider(provider: string, config: Record<string, unknown>): boolean {
	if (!SETTINGS_EDITABLE_PROVIDERS.has(provider)) {
		return false;
	}
	if (provider === 'snowflake') {
		const authMode =
			firstString(config.auth_mode, config.authenticator) ??
			(config.token ? 'programmatic_access_token' : config.private_key ? 'private_key' : 'password');
		if (!['password', 'private_key', 'programmatic_access_token'].includes(authMode)) {
			return false;
		}
	}
	if (provider === 'mssql' && config.auth_mode !== undefined && config.auth_mode !== 'sql_password') {
		return false;
	}
	if (provider === 'redshift' && config.auth_mode !== undefined && config.auth_mode !== 'password') {
		return false;
	}
	if (provider === 'fabric' && config.auth_mode !== undefined && config.auth_mode !== 'azure_service_principal') {
		return false;
	}
	return true;
}

function requireProjectPath(projectPath: string | null): string {
	if (!projectPath) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'This project has no configured folder.' });
	}
	return projectPath;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
