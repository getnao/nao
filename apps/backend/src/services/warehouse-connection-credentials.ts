import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { getWarehouseCredentialField, type WarehouseCredentialInputType } from '@nao/shared/warehouse-credentials';

import * as projectQueries from '../queries/project.queries';
import { warehouseProviderSchema } from '../types/warehouse';
import { HandlerError } from '../utils/error';
import { withKeyedLock } from '../utils/keyed-lock';
import { extractWarehouseConnectionFromYaml, rewriteWarehouseConfig } from '../utils/nao-config';
import { canonicalizeWriteRoot, writeFileAtomically } from '../utils/safe-file-write';
import { validateWarehouseCredentials } from './onboarding/warehouse-provisioning';
import { getProjectWarehouseEnvVars, mergeProjectWarehouseEnvVars } from './warehouse-credentials';

type SaveWarehouseConnectionCredentialsInput = {
	projectId: string;
	projectFolder: string;
	userId: string;
	connectionName: string;
	configHash: string;
	values: Record<string, string>;
};

export async function saveWarehouseConnectionCredentials({
	projectId,
	...input
}: SaveWarehouseConnectionCredentialsInput): Promise<void> {
	return withKeyedLock(`warehouse-connection-credentials:${projectId}`, () =>
		saveWarehouseConnectionCredentialsLocked({ projectId, ...input }),
	);
}

async function saveWarehouseConnectionCredentialsLocked({
	projectId,
	projectFolder,
	userId,
	connectionName,
	configHash,
	values,
}: SaveWarehouseConnectionCredentialsInput): Promise<void> {
	const root = canonicalizeWriteRoot(projectFolder);
	const target = path.join(root, 'nao_config.yaml');
	const currentYaml = fs.readFileSync(target, 'utf8');
	assertConfigHash(currentYaml, configHash);

	const [projectEnvVars, warehouseEnvVars] = await Promise.all([
		projectQueries.getEnvVars(projectId),
		getProjectWarehouseEnvVars(projectId),
	]);
	const currentConnection = extractWarehouseConnectionFromYaml(currentYaml, connectionName, {
		...projectEnvVars,
		...warehouseEnvVars,
	});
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
	const rewrite = rewriteWarehouseConfig(projectFolder, connectionName, configHash, values);
	const generatedEnvVars = Object.fromEntries(
		Object.entries(rewrite.envVarNames).map(([fieldName, envVarName]) => [
			envVarName,
			JSON.stringify(replacementValues[fieldName]),
		]),
	);
	const connection = extractWarehouseConnectionFromYaml(rewrite.yaml, connectionName, {
		...projectEnvVars,
		...warehouseEnvVars,
		...generatedEnvVars,
	});

	await validateWarehouseCredentials(userId, { provider, credentials: connection.credentials });
	assertConfigHash(fs.readFileSync(target, 'utf8'), configHash);
	await mergeProjectWarehouseEnvVars(projectId, connectionName, provider, generatedEnvVars);

	writeFileAtomically({
		content: rewrite.yaml,
		displayPath: 'nao_config.yaml',
		root,
		target,
		beforeRename: () => {
			assertConfigHash(fs.readFileSync(target, 'utf8'), configHash);
		},
	});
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
