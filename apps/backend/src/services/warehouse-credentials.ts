import { z } from 'zod/v4';

import * as credentialsQueries from '../queries/project-warehouse-credentials.queries';
import { type WarehouseProvider, warehouseProviderSchema } from '../types/warehouse';
import { decryptSecret, encryptSecret } from '../utils/encryption';
import { HandlerError } from '../utils/error';
import { withKeyedLock } from '../utils/keyed-lock';

const storedWarehouseEnvSchema = z.object({
	version: z.literal(1),
	envVars: z.record(z.string(), z.string()),
});

export type ProjectWarehouseCredentialsSummary = {
	connectionName: string;
	provider: WarehouseProvider;
	updatedAt: Date;
	fields: { name: string; label: string }[];
};

export function withProjectWarehouseCredentialsLock<T>(projectId: string, task: () => Promise<T>): Promise<T> {
	return withKeyedLock(`warehouse-connection-credentials:${projectId}`, task);
}

export async function saveProjectWarehouseEnvVars(
	projectId: string,
	connectionName: string,
	provider: WarehouseProvider,
	envVars: Record<string, string>,
): Promise<void> {
	const validatedProvider = warehouseProviderSchema.parse(provider);
	const payload = storedWarehouseEnvSchema.parse({ version: 1, envVars });
	const encryptedPayload = encryptSecret(JSON.stringify(payload));

	await credentialsQueries.upsertProjectWarehouseCredentials(
		projectId,
		connectionName,
		validatedProvider,
		encryptedPayload,
	);
}

export async function getProjectWarehouseEnvVars(projectId: string): Promise<Record<string, string>> {
	const storedConnections = await credentialsQueries.listProjectWarehouseCredentials(projectId);
	return mergeStoredConnectionEnvVars(storedConnections);
}

export async function getStoredWarehouseConnectionNames(projectId: string): Promise<string[]> {
	const storedConnections = await credentialsQueries.listProjectWarehouseCredentials(projectId);
	return storedConnections.map(({ connectionName }) => connectionName);
}

export async function deleteProjectWarehouseCredentials(projectId: string, connectionName: string): Promise<void> {
	await credentialsQueries.deleteProjectWarehouseCredentials(projectId, connectionName);
}

export async function getProjectWarehouseEnvVarsByIdentity(
	projectId: string,
	orgId: string | null,
): Promise<Record<string, string> | null> {
	const storedConnections = await credentialsQueries.listProjectWarehouseCredentialsByIdentity(projectId, orgId);
	return storedConnections.length > 0 ? mergeStoredConnectionEnvVars(storedConnections) : null;
}

/** Describes the stored warehouse credentials of a project without revealing their values. */
export async function getProjectWarehouseCredentialsSummaries(
	projectId: string,
): Promise<ProjectWarehouseCredentialsSummary[]> {
	const storedConnections = await credentialsQueries.listProjectWarehouseCredentials(projectId);

	return storedConnections
		.map((storedCredentials) => {
			const envVars = decryptStoredEnvVars(storedCredentials.encryptedCredentials);

			return {
				connectionName: storedCredentials.connectionName,
				provider: storedCredentials.provider,
				updatedAt: storedCredentials.updatedAt,
				fields: Object.keys(envVars)
					.sort()
					.map((name) => ({
						name,
						label: toFieldLabel(name, storedCredentials.provider, storedCredentials.connectionName),
					})),
			};
		})
		.sort((left, right) => left.connectionName.localeCompare(right.connectionName));
}

/** Replaces some of the stored warehouse credentials, keeping the type each value was stored with. */
export async function updateProjectWarehouseCredentials(
	projectId: string,
	connectionName: string,
	values: Record<string, string>,
): Promise<void> {
	return withProjectWarehouseCredentialsLock(projectId, () =>
		updateProjectWarehouseCredentialsLocked(projectId, connectionName, values),
	);
}

async function updateProjectWarehouseCredentialsLocked(
	projectId: string,
	connectionName: string,
	values: Record<string, string>,
): Promise<void> {
	const storedCredentials = await credentialsQueries.getProjectWarehouseCredentials(projectId, connectionName);
	if (!storedCredentials) {
		throw new HandlerError('NOT_FOUND', 'This project has no stored warehouse credentials.');
	}

	const envVars = decryptStoredEnvVars(storedCredentials.encryptedCredentials);
	const updatedEnvVars = { ...envVars };
	for (const [name, value] of Object.entries(values)) {
		if (!(name in envVars)) {
			throw new HandlerError('BAD_REQUEST', `Unknown warehouse credential: ${name}`);
		}
		updatedEnvVars[name] = encodeLikeStoredValue(envVars[name], value, name);
	}

	await saveProjectWarehouseEnvVars(projectId, connectionName, storedCredentials.provider, updatedEnvVars);
}

export async function mergeProjectWarehouseEnvVars(
	projectId: string,
	connectionName: string,
	provider: WarehouseProvider,
	envVars: Record<string, string>,
): Promise<void> {
	const storedCredentials = await credentialsQueries.getProjectWarehouseCredentials(projectId, connectionName);
	if (storedCredentials && storedCredentials.provider !== provider) {
		throw new HandlerError('CONFLICT', 'The stored warehouse provider does not match nao_config.yaml.');
	}
	const existingEnvVars = storedCredentials ? decryptStoredEnvVars(storedCredentials.encryptedCredentials) : {};
	await saveProjectWarehouseEnvVars(projectId, connectionName, provider, {
		...existingEnvVars,
		...envVars,
	});
}

function decryptStoredEnvVars(encryptedCredentials: string): Record<string, string> {
	try {
		const payload = storedWarehouseEnvSchema.parse(JSON.parse(decryptSecret(encryptedCredentials)));
		return payload.envVars;
	} catch {
		throw new Error('Invalid warehouse environment');
	}
}

function mergeStoredConnectionEnvVars(
	storedConnections: readonly { encryptedCredentials: string }[],
): Record<string, string> {
	const envVars: Record<string, string> = {};
	for (const connection of storedConnections) {
		for (const [name, value] of Object.entries(decryptStoredEnvVars(connection.encryptedCredentials))) {
			if (Object.hasOwn(envVars, name)) {
				throw new Error(`Duplicate warehouse environment variable: ${name}`);
			}
			envVars[name] = value;
		}
	}
	return envVars;
}

function encodeLikeStoredValue(storedValue: string, value: string, name: string): string {
	const storedType = typeof parseStoredValue(storedValue);
	if (storedType === 'number') {
		const number = Number(value);
		if (value.trim() === '' || !Number.isFinite(number)) {
			throw new HandlerError('BAD_REQUEST', `${name} must be a number.`);
		}
		return JSON.stringify(number);
	}
	if (storedType === 'boolean') {
		if (value !== 'true' && value !== 'false') {
			throw new HandlerError('BAD_REQUEST', `${name} must be true or false.`);
		}
		return value;
	}
	return JSON.stringify(value);
}

function parseStoredValue(storedValue: string): unknown {
	try {
		return JSON.parse(storedValue);
	} catch {
		return storedValue;
	}
}

function toFieldLabel(name: string, provider: WarehouseProvider, connectionName: string): string {
	const connectionPrefix = `NAO_WAREHOUSE_${connectionName.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_`;
	const onboardingPrefix = `NAO_ONBOARDING_${provider.toUpperCase().replace(/-/g, '_')}_`;
	const prefix = [connectionPrefix, onboardingPrefix].find((candidate) => name.startsWith(candidate));
	const words = (prefix ? name.slice(prefix.length) : name).toLowerCase().replace(/_/g, ' ');
	return words.charAt(0).toUpperCase() + words.slice(1);
}
