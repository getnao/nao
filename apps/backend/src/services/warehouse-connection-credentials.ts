import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
	getWarehouseCredentialField,
	SNOWFLAKE_AUTH_MODES,
	type SnowflakeAuthMode,
	WAREHOUSE_SSH_TUNNEL_FIELDS,
	WAREHOUSE_SSH_TUNNEL_PROVIDERS,
	type WarehouseCredentialInputType,
} from '@nao/shared/warehouse-credentials';

import {
	type WarehouseConnectionCredentialsUpdate,
	type WarehouseProvider,
	warehouseProviderSchema,
} from '../types/warehouse';
import { HandlerError } from '../utils/error';
import { logger, serializeError } from '../utils/logger';
import {
	appendWarehouseConnectionToYaml,
	createNewConnectionName,
	extractWarehouseConfigSummaryFromYaml,
	extractWarehouseConnectionFromYaml,
	rewriteWarehouseConfigYaml,
} from '../utils/nao-config';
import { canonicalizeWriteRoot, writeFileAtomically } from '../utils/safe-file-write';
import { type ContextExplorerFileAccess, readFileContent, writeFileContent } from './context-explorer.service';
import { prepareWarehouseConnection, validateWarehouseConnection } from './warehouse-connection-preparation';
import { getProjectRuntimeEnvVars } from './project-runtime-env';
import {
	deleteProjectWarehouseCredentials,
	getStoredWarehouseConnectionNames,
	mergeProjectWarehouseEnvVars,
	saveProjectWarehouseEnvVars,
	withProjectWarehouseCredentialsLock,
} from './warehouse-credentials';

type SaveWarehouseConnectionCredentialsInput = WarehouseConnectionCredentialsUpdate & {
	projectId: string;
	access: ContextExplorerFileAccess;
};

type CreateWarehouseConnectionInput = {
	projectId: string;
	userId: string;
	access: ContextExplorerFileAccess;
	configHash: string;
	provider: WarehouseProvider;
	credentials: Record<string, unknown>;
};

const CONFIG_PATH = '/nao_config.yaml';

export async function getWarehouseConfigSummary(projectId: string, access: ContextExplorerFileAccess) {
	const [content, envVars] = await Promise.all([readWarehouseConfig(access), getProjectRuntimeEnvVars(projectId)]);
	return content ? extractWarehouseConfigSummaryFromYaml(content, undefined, envVars) : null;
}

export async function saveWarehouseConnectionCredentials({
	projectId,
	...input
}: SaveWarehouseConnectionCredentialsInput): Promise<void> {
	return withProjectWarehouseCredentialsLock(projectId, () =>
		saveWarehouseConnectionCredentialsLocked({ projectId, ...input }),
	);
}

async function saveWarehouseConnectionCredentialsLocked({
	projectId,
	access,
	connectionName,
	configHash,
	values,
	authenticationMethod,
	removeFields = [],
	sshTunnel,
}: SaveWarehouseConnectionCredentialsInput): Promise<void> {
	const currentYaml = await readWarehouseConfig(access);
	if (!currentYaml) {
		throw new HandlerError('BAD_REQUEST', 'Project has no nao_config.yaml file.');
	}
	assertConfigHash(currentYaml, configHash);

	const envVars = await getProjectRuntimeEnvVars(projectId);
	const currentConnection = extractWarehouseConnectionFromYaml(currentYaml, connectionName, envVars);
	const provider = warehouseProviderSchema.parse(currentConnection.provider);
	assertRemovableWarehouseFields(provider, removeFields, values);
	if (authenticationMethod) {
		assertSnowflakeAuthenticationMethod(provider, authenticationMethod, currentConnection.credentials, values);
	}
	if (sshTunnel) {
		assertWarehouseSshTunnelOperation(provider, sshTunnel, currentConnection.credentials);
	}
	const replacementValues = Object.fromEntries(
		Object.entries(values).map(([fieldName, value]) => [
			fieldName,
			parseReplacementValue(
				currentConnection.credentials[fieldName],
				value,
				fieldName,
				getWarehouseCredentialField(provider, fieldName)?.input,
			),
		]),
	);
	const rewrite = rewriteWarehouseConfigYaml(currentYaml, connectionName, configHash, values, {
		authenticationMethod,
		removeFields,
		reservedEnvVarNames: Object.keys(envVars),
		sshTunnel,
	});
	const generatedEnvVars = Object.fromEntries(
		Object.entries(rewrite.envVarNames).map(([fieldName, envVarName]) => [
			envVarName,
			JSON.stringify(getRewriteValue(fieldName, replacementValues, sshTunnel)),
		]),
	);
	const connection = extractWarehouseConnectionFromYaml(rewrite.yaml, connectionName, {
		...envVars,
		...generatedEnvVars,
	});

	await validateWarehouseConnection({ provider, credentials: connection.credentials });
	const latestYaml = await readWarehouseConfig(access);
	if (!latestYaml) {
		throw new HandlerError('CONFLICT', 'nao_config.yaml changed while credentials were being saved.');
	}
	assertConfigHash(latestYaml, configHash);
	await mergeProjectWarehouseEnvVars(projectId, connectionName, provider, generatedEnvVars);
	try {
		await writeWarehouseConfig(access, rewrite.yaml, configHash);
	} catch (writeError) {
		const yamlAfterFailure = await readWarehouseConfig(access).catch(() => null);
		const yamlWasNotWritten =
			yamlAfterFailure !== null && createHash('sha256').update(yamlAfterFailure).digest('hex') === configHash;
		if (yamlWasNotWritten) {
			try {
				await mergeProjectWarehouseEnvVars(
					projectId,
					connectionName,
					provider,
					{},
					Object.keys(generatedEnvVars),
				);
			} catch (cleanupError) {
				throw new AggregateError(
					[writeError, cleanupError],
					'Failed to write warehouse configuration and clean up its generated credentials.',
				);
			}
		}
		throw writeError;
	}

	if (canRemoveSupersededEnvVars(access) && rewrite.supersededEnvVarNames.length > 0) {
		await mergeProjectWarehouseEnvVars(projectId, connectionName, provider, {}, rewrite.supersededEnvVarNames);
	}
}

function assertRemovableWarehouseFields(
	provider: WarehouseProvider,
	removeFields: readonly string[],
	replacements: Record<string, string>,
): void {
	for (const fieldName of removeFields) {
		const definition = getWarehouseCredentialField(provider, fieldName);
		if (!definition || definition.onboarding === 'hidden') {
			throw new HandlerError('BAD_REQUEST', `Warehouse field cannot be removed: ${fieldName}`);
		}
		if (definition.required !== false) {
			throw new HandlerError('BAD_REQUEST', `${definition.label} cannot be removed.`);
		}
		if (Object.hasOwn(replacements, fieldName)) {
			throw new HandlerError('BAD_REQUEST', `${definition.label} cannot be updated and removed together.`);
		}
	}
}

function assertWarehouseSshTunnelOperation(
	provider: WarehouseProvider,
	operation: NonNullable<WarehouseConnectionCredentialsUpdate['sshTunnel']>,
	currentCredentials: Record<string, unknown>,
): void {
	if (!WAREHOUSE_SSH_TUNNEL_PROVIDERS.has(provider)) {
		throw new HandlerError('BAD_REQUEST', `SSH tunnels are not supported by ${provider}.`);
	}
	if (operation.action === 'remove' || isRecord(currentCredentials.ssh_tunnel)) {
		return;
	}
	for (const definition of WAREHOUSE_SSH_TUNNEL_FIELDS) {
		if (definition.required && operation.values[definition.formKey] === undefined) {
			throw new HandlerError('BAD_REQUEST', `${definition.label} is required to enable an SSH tunnel.`);
		}
	}
}

function getRewriteValue(
	fieldPath: string,
	replacementValues: Record<string, unknown>,
	sshTunnel: WarehouseConnectionCredentialsUpdate['sshTunnel'],
): unknown {
	if (!fieldPath.startsWith('ssh_tunnel.')) {
		return replacementValues[fieldPath];
	}
	const yamlKey = fieldPath.slice('ssh_tunnel.'.length);
	const definition = WAREHOUSE_SSH_TUNNEL_FIELDS.find((field) => field.yamlKey === yamlKey);
	const value = definition && sshTunnel?.action === 'update' ? sshTunnel.values[definition.formKey] : undefined;
	if (value === undefined) {
		throw new Error(`Missing rewritten SSH tunnel value: ${yamlKey}`);
	}
	return value;
}

function assertSnowflakeAuthenticationMethod(
	provider: string,
	authenticationMethod: SnowflakeAuthMode,
	currentCredentials: Record<string, unknown>,
	replacements: Record<string, string>,
): void {
	if (provider !== 'snowflake') {
		throw new HandlerError('BAD_REQUEST', 'Authentication methods can only be changed for Snowflake connections.');
	}
	const method = SNOWFLAKE_AUTH_MODES.find((candidate) => candidate.value === authenticationMethod);
	if (!method) {
		throw new HandlerError('BAD_REQUEST', `Unsupported Snowflake authentication method: ${authenticationMethod}`);
	}
	for (const fieldName of method.requiredFields) {
		if (!Object.hasOwn(currentCredentials, fieldName) && !Object.hasOwn(replacements, fieldName)) {
			throw new HandlerError('BAD_REQUEST', `${fieldName} is required for ${method.label} authentication.`);
		}
	}
}

export async function createWarehouseConnection(input: CreateWarehouseConnectionInput): Promise<string> {
	const connection = {
		provider: input.provider,
		credentials: input.credentials,
	};

	await validateWarehouseConnection(connection);
	const prepared = await prepareWarehouseConnection(connection);

	return withProjectWarehouseCredentialsLock(input.projectId, async () => {
		const currentYaml = await readWarehouseConfig(input.access);
		if (!currentYaml) {
			throw new HandlerError('BAD_REQUEST', 'Project has no nao_config.yaml file.');
		}
		assertConfigHash(currentYaml, input.configHash);

		const [envVars, storedConnectionNames] = await Promise.all([
			getProjectRuntimeEnvVars(input.projectId),
			getStoredWarehouseConnectionNames(input.projectId),
		]);
		const newName = createNewConnectionName(currentYaml, input.provider, storedConnectionNames);

		const rewrite = appendWarehouseConnectionToYaml({
			content: currentYaml,
			configHash: input.configHash,
			connectionName: newName,
			provider: input.provider,
			databaseConfig: prepared.databaseConfig,
			envVars: prepared.envVars,
			reservedEnvVarNames: Object.keys(envVars),
		});

		await saveProjectWarehouseEnvVars(input.projectId, newName, input.provider, rewrite.envVars);
		try {
			await writeWarehouseConfig(input.access, rewrite.yaml, input.configHash);
		} catch (error) {
			try {
				await deleteProjectWarehouseCredentials(input.projectId, newName);
			} catch (cleanupError) {
				logger.error('Could not delete warehouse credentials after config write failed', {
					source: 'system',
					context: {
						projectId: input.projectId,
						connectionName: newName,
						error: serializeError(cleanupError),
					},
				});
			}
			throw error;
		}

		return newName;
	});
}

async function readWarehouseConfig(access: ContextExplorerFileAccess): Promise<string | null> {
	if (usesLocalProjectFile(access)) {
		const configPath = path.join(canonicalizeWriteRoot(access.projectFolder), 'nao_config.yaml');
		return fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null;
	}
	return (await readFileContent(CONFIG_PATH, access)).content;
}

async function writeWarehouseConfig(
	access: ContextExplorerFileAccess,
	content: string,
	expectedHash: string,
): Promise<void> {
	if (!usesLocalProjectFile(access)) {
		await writeFileContent(CONFIG_PATH, content, expectedHash, access);
		return;
	}
	const root = canonicalizeWriteRoot(access.projectFolder);
	const target = path.join(root, 'nao_config.yaml');
	writeFileAtomically({
		content,
		displayPath: 'nao_config.yaml',
		root,
		target,
		beforeRename: () => {
			assertConfigHash(fs.readFileSync(target, 'utf8'), expectedHash);
		},
	});
}

function usesLocalProjectFile(access: ContextExplorerFileAccess): boolean {
	return !access.managedRepository && access.git.status === 'unavailable' && access.git.reason === 'no-repo';
}

function canRemoveSupersededEnvVars(access: ContextExplorerFileAccess): boolean {
	return usesLocalProjectFile(access) || access.managedRepository != null;
}

function parseReplacementValue(
	currentValue: unknown,
	replacement: string,
	fieldName: string,
	inputType?: WarehouseCredentialInputType,
): unknown {
	if (inputType === 'number' || (inputType === undefined && typeof currentValue === 'number')) {
		const number = Number(replacement);
		if (replacement.trim() === '' || !Number.isFinite(number)) {
			throw new HandlerError('BAD_REQUEST', `${fieldName} must be a number.`);
		}
		return number;
	}
	if (inputType === 'boolean' || (inputType === undefined && typeof currentValue === 'boolean')) {
		if (replacement !== 'true' && replacement !== 'false') {
			throw new HandlerError('BAD_REQUEST', `${fieldName} must be true or false.`);
		}
		return replacement === 'true';
	}
	if (inputType === 'json') {
		const parsed = parseJson(replacement);
		if (parsed === undefined) {
			throw new HandlerError('BAD_REQUEST', `${fieldName} must be valid JSON.`);
		}
		return parsed;
	}
	if (inputType === undefined && (Array.isArray(currentValue) || isRecord(currentValue))) {
		const parsed = parseJson(replacement);
		if (Array.isArray(currentValue) ? Array.isArray(parsed) : isRecord(parsed)) {
			return parsed;
		}
		throw new HandlerError('BAD_REQUEST', `${fieldName} must be valid JSON.`);
	}
	return replacement;
}

function parseJson(value: string): unknown {
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}

function assertConfigHash(content: string, expectedHash: string): void {
	const currentHash = createHash('sha256').update(content).digest('hex');
	if (currentHash !== expectedHash) {
		throw new HandlerError('CONFLICT', 'nao_config.yaml changed while credentials were being saved.');
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
