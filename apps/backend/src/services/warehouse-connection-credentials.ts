import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { getWarehouseCredentialField, type WarehouseCredentialInputType } from '@nao/shared/warehouse-credentials';

import { warehouseProviderSchema } from '../types/warehouse';
import { HandlerError } from '../utils/error';
import {
	extractWarehouseConfigSummaryFromYaml,
	extractWarehouseConnectionFromYaml,
	rewriteWarehouseConfigYaml,
} from '../utils/nao-config';
import { canonicalizeWriteRoot, writeFileAtomically } from '../utils/safe-file-write';
import { type ContextExplorerFileAccess, readFileContent, writeFileContent } from './context-explorer.service';
import { validateWarehouseCredentials } from './onboarding/warehouse-provisioning';
import { getProjectRuntimeEnvVars } from './project-runtime-env';
import { mergeProjectWarehouseEnvVars, withProjectWarehouseCredentialsLock } from './warehouse-credentials';

type SaveWarehouseConnectionCredentialsInput = {
	projectId: string;
	access: ContextExplorerFileAccess;
	userId: string;
	connectionName: string;
	configHash: string;
	values: Record<string, string>;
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
	userId,
	connectionName,
	configHash,
	values,
}: SaveWarehouseConnectionCredentialsInput): Promise<void> {
	const currentYaml = await readWarehouseConfig(access);
	if (!currentYaml) {
		throw new HandlerError('BAD_REQUEST', 'Project has no nao_config.yaml file.');
	}
	assertConfigHash(currentYaml, configHash);

	const envVars = await getProjectRuntimeEnvVars(projectId);
	const currentConnection = extractWarehouseConnectionFromYaml(currentYaml, connectionName, envVars);
	const provider = warehouseProviderSchema.parse(currentConnection.provider);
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
	const rewrite = rewriteWarehouseConfigYaml(currentYaml, connectionName, configHash, values, Object.keys(envVars));
	const generatedEnvVars = Object.fromEntries(
		Object.entries(rewrite.envVarNames).map(([fieldName, envVarName]) => [
			envVarName,
			JSON.stringify(replacementValues[fieldName]),
		]),
	);
	const connection = extractWarehouseConnectionFromYaml(rewrite.yaml, connectionName, {
		...envVars,
		...generatedEnvVars,
	});

	await validateWarehouseCredentials(userId, { provider, credentials: connection.credentials });
	const latestYaml = await readWarehouseConfig(access);
	if (!latestYaml) {
		throw new HandlerError('CONFLICT', 'nao_config.yaml changed while credentials were being saved.');
	}
	assertConfigHash(latestYaml, configHash);
	await mergeProjectWarehouseEnvVars(projectId, connectionName, provider, generatedEnvVars);
	await writeWarehouseConfig(access, rewrite.yaml, configHash);
	if (canRemoveSupersededEnvVars(access) && rewrite.supersededEnvVarNames.length > 0) {
		await mergeProjectWarehouseEnvVars(projectId, connectionName, provider, {}, rewrite.supersededEnvVarNames);
	}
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
