import { z } from 'zod/v4';

import * as credentialsQueries from '../queries/project-warehouse-credentials.queries';
import { githubFineGrainedAccessTokenSchema } from '../types/onboarding/warehouse-provisioning';
import { type WarehouseProvider, warehouseProviderSchema } from '../types/warehouse';
import { HandlerError } from '../utils/error';
import { withKeyedLock } from '../utils/keyed-lock';
import { openCredential, sealCredential } from '../utils/secret-vault';
import { authenticatedRepoUrl, validateRepositoryAccess } from './github';

export const ONBOARDING_GITHUB_REPOSITORY_URL_ENV = 'NAO_ONBOARDING_GITHUB_REPOSITORY_URL';
const DISABLED_GITHUB_REPOSITORY_URL = JSON.stringify('https://github.invalid/nao-access-revoked.git');

const storedWarehouseEnvSchema = z.discriminatedUnion('version', [
	z.object({
		version: z.literal(1),
		envVars: z.record(z.string(), z.string()),
	}),
	z.object({
		version: z.literal(2),
		envVars: z.record(z.string(), z.string()),
		githubConnection: z
			.object({
				userId: z.string().min(1),
				repoFullName: z.string().min(1),
			})
			.optional(),
	}),
	z.object({
		version: z.literal(3),
		envVars: z.record(z.string(), z.string()),
		githubConnection: z
			.object({
				repoFullName: z.string().min(1),
				accessToken: githubFineGrainedAccessTokenSchema.optional(),
			})
			.optional(),
	}),
]);

type StoredWarehouseEnv = z.infer<typeof storedWarehouseEnvSchema>;

type ProjectWarehouseCredentialReferences = {
	githubConnection?: {
		repoFullName: string;
		accessToken?: string;
	};
};

export type ProjectWarehouseCredentialsSummary = {
	connectionName: string;
	provider: WarehouseProvider;
	updatedAt: Date;
	fields: { name: string; label: string }[];
	githubConnection: {
		repoFullName: string;
		connected: boolean;
	} | null;
};

export function withProjectWarehouseCredentialsLock<T>(projectId: string, task: () => Promise<T>): Promise<T> {
	return withKeyedLock(`warehouse-connection-credentials:${projectId}`, task);
}

export async function saveProjectWarehouseEnvVars(
	projectId: string,
	connectionName: string,
	provider: WarehouseProvider,
	envVars: Record<string, string>,
	references: ProjectWarehouseCredentialReferences = {},
): Promise<void> {
	const validatedProvider = warehouseProviderSchema.parse(provider);
	const payload = storedWarehouseEnvSchema.parse({
		version: 3,
		envVars: withoutStoredGithubToken(envVars),
		...references,
	});
	const encryptedPayload = await sealCredential({ projectId }, JSON.stringify(payload));

	await credentialsQueries.upsertProjectWarehouseCredentials(
		projectId,
		connectionName,
		validatedProvider,
		encryptedPayload,
	);
}

export async function getProjectWarehouseEnvVars(projectId: string): Promise<Record<string, string>> {
	const storedConnections = await credentialsQueries.listProjectWarehouseCredentials(projectId);
	return mergeStoredConnectionEnvVars(projectId, storedConnections);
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
	return storedConnections.length > 0 ? mergeStoredConnectionEnvVars(projectId, storedConnections) : null;
}

/** Describes the stored warehouse credentials of a project without revealing their values. */
export async function getProjectWarehouseCredentialsSummaries(
	projectId: string,
): Promise<ProjectWarehouseCredentialsSummary[]> {
	const storedConnections = await credentialsQueries.listProjectWarehouseCredentials(projectId);

	const summaries = await Promise.all(
		storedConnections.map(async (storedCredentials) => {
			const payload = await decryptStoredWarehouseEnv(projectId, storedCredentials.encryptedCredentials);
			const envVars = withoutStoredGithubToken(payload.envVars);
			const githubConnection =
				payload.version === 1 || !payload.githubConnection
					? null
					: {
							repoFullName: payload.githubConnection.repoFullName,
							connected: payload.version === 3 && Boolean(payload.githubConnection.accessToken),
						};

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
				githubConnection,
			};
		}),
	);
	return summaries.sort((left, right) => left.connectionName.localeCompare(right.connectionName));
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

	const payload = await decryptStoredWarehouseEnv(projectId, storedCredentials.encryptedCredentials);
	const envVars = withoutStoredGithubToken(payload.envVars);
	const updatedEnvVars = { ...envVars };
	for (const [name, value] of Object.entries(values)) {
		if (!(name in envVars)) {
			throw new HandlerError('BAD_REQUEST', `Unknown warehouse credential: ${name}`);
		}
		updatedEnvVars[name] = encodeLikeStoredValue(envVars[name], value, name);
	}

	await saveProjectWarehouseEnvVars(projectId, connectionName, storedCredentials.provider, updatedEnvVars, {
		githubConnection:
			payload.version === 3
				? payload.githubConnection
				: payload.version === 2 && payload.githubConnection
					? { repoFullName: payload.githubConnection.repoFullName }
					: undefined,
	});
}

export async function mergeProjectWarehouseEnvVars(
	projectId: string,
	connectionName: string,
	provider: WarehouseProvider,
	envVars: Record<string, string>,
	removedNames: Iterable<string> = [],
): Promise<void> {
	const storedCredentials = await credentialsQueries.getProjectWarehouseCredentials(projectId, connectionName);
	if (storedCredentials && storedCredentials.provider !== provider) {
		throw new HandlerError('CONFLICT', 'The stored warehouse provider does not match nao_config.yaml.');
	}
	const payload = storedCredentials
		? await decryptStoredWarehouseEnv(projectId, storedCredentials.encryptedCredentials)
		: { version: 3 as const, envVars: {} };
	const existingEnvVars = withoutStoredGithubToken(payload.envVars);
	for (const name of removedNames) {
		delete existingEnvVars[name];
	}
	await saveProjectWarehouseEnvVars(
		projectId,
		connectionName,
		provider,
		{
			...existingEnvVars,
			...envVars,
		},
		{
			githubConnection:
				payload.version === 3
					? payload.githubConnection
					: payload.version === 2 && payload.githubConnection
						? { repoFullName: payload.githubConnection.repoFullName }
						: undefined,
		},
	);
}

export async function updateProjectGithubContextToken(
	projectId: string,
	connectionName: string,
	accessToken: string | null,
): Promise<void> {
	return withProjectWarehouseCredentialsLock(projectId, () =>
		updateProjectGithubContextTokenLocked(projectId, connectionName, accessToken),
	);
}

async function updateProjectGithubContextTokenLocked(
	projectId: string,
	connectionName: string,
	accessToken: string | null,
): Promise<void> {
	const storedCredentials = await credentialsQueries.getProjectWarehouseCredentials(projectId, connectionName);
	if (!storedCredentials) {
		throw new HandlerError('NOT_FOUND', 'This project has no stored warehouse credentials.');
	}

	const payload = await decryptStoredWarehouseEnv(projectId, storedCredentials.encryptedCredentials);
	const githubConnection = payload.version === 1 ? undefined : payload.githubConnection;
	if (!githubConnection) {
		throw new HandlerError('NOT_FOUND', 'This project has no GitHub context source.');
	}

	const validatedToken = accessToken ? githubFineGrainedAccessTokenSchema.parse(accessToken) : undefined;
	if (validatedToken) {
		try {
			await validateRepositoryAccess(validatedToken, githubConnection.repoFullName);
		} catch {
			throw new HandlerError(
				'BAD_REQUEST',
				'Could not access this repository. Check the token and its Contents permission.',
			);
		}
	}

	await saveProjectWarehouseEnvVars(
		projectId,
		connectionName,
		storedCredentials.provider,
		withoutStoredGithubToken(payload.envVars),
		{
			githubConnection: {
				repoFullName: githubConnection.repoFullName,
				accessToken: validatedToken,
			},
		},
	);
}

async function resolveStoredEnvVars(projectId: string, encryptedCredentials: string): Promise<Record<string, string>> {
	const payload = await decryptStoredWarehouseEnv(projectId, encryptedCredentials);
	const hadStoredGithubToken = ONBOARDING_GITHUB_REPOSITORY_URL_ENV in payload.envVars;
	const envVars = withoutStoredGithubToken(payload.envVars);
	if (payload.version === 1) {
		return hadStoredGithubToken ? withDisabledGithubRepository(envVars) : envVars;
	}
	if (payload.version === 2) {
		return payload.githubConnection ? withDisabledGithubRepository(envVars) : envVars;
	}
	if (!payload.githubConnection) {
		return envVars;
	}
	if (!payload.githubConnection.accessToken) {
		return withDisabledGithubRepository(envVars);
	}

	return {
		...envVars,
		[ONBOARDING_GITHUB_REPOSITORY_URL_ENV]: JSON.stringify(
			authenticatedRepoUrl(payload.githubConnection.accessToken, payload.githubConnection.repoFullName),
		),
	};
}

async function decryptStoredWarehouseEnv(projectId: string, encryptedCredentials: string): Promise<StoredWarehouseEnv> {
	const payload = await openCredential({ projectId }, encryptedCredentials);
	try {
		return storedWarehouseEnvSchema.parse(JSON.parse(payload));
	} catch {
		throw new Error('Invalid warehouse environment');
	}
}

async function mergeStoredConnectionEnvVars(
	projectId: string,
	storedConnections: readonly { encryptedCredentials: string }[],
): Promise<Record<string, string>> {
	const envVars: Record<string, string> = {};
	for (const connection of storedConnections) {
		for (const [name, value] of Object.entries(
			await resolveStoredEnvVars(projectId, connection.encryptedCredentials),
		)) {
			if (Object.hasOwn(envVars, name)) {
				throw new Error(`Duplicate warehouse environment variable: ${name}`);
			}
			envVars[name] = value;
		}
	}
	return envVars;
}

function withDisabledGithubRepository(envVars: Record<string, string>): Record<string, string> {
	return {
		...envVars,
		[ONBOARDING_GITHUB_REPOSITORY_URL_ENV]: DISABLED_GITHUB_REPOSITORY_URL,
	};
}

function withoutStoredGithubToken(envVars: Record<string, string>): Record<string, string> {
	const { [ONBOARDING_GITHUB_REPOSITORY_URL_ENV]: _githubRepositoryUrl, ...safeEnvVars } = envVars;
	return safeEnvVars;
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
	const fieldName = prefix ? name.slice(prefix.length) : name;
	const displayName = prefix === connectionPrefix ? fieldName.replace(/_[A-F0-9]{16}$/, '') : fieldName;
	const words = displayName.toLowerCase().replace(/_/g, ' ');
	return words.charAt(0).toUpperCase() + words.slice(1);
}
