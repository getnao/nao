import net from 'node:net';

import { getWarehouseCredentialLabel, WAREHOUSE_SSH_TUNNEL_PROVIDERS } from '@nao/shared/warehouse-credentials';
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import { env, isCloud } from '../env';
import {
	type ProjectWarehouseCredentials,
	warehouseCredentialsSchema,
	type WarehouseProvider,
} from '../types/warehouse';
import { assertSafeHost } from '../utils/safe-fetch';

const PREPARATION_TIMEOUT_MS = 30_000;
const VALIDATION_TIMEOUT_MS = 120_000;
const WAREHOUSE_HOST_FIELDS = ['host', 'server_hostname'];
const BARE_HOST_NAME_PATTERN = /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/i;

const preparedWarehouseSchema = z.object({
	database_config: z.record(z.string(), z.unknown()),
	env_vars: z.record(z.string(), z.string()),
});

const preparationErrorSchema = z.object({
	detail: z.union([
		z.string(),
		z.object({
			code: z.literal('invalid_warehouse_credentials'),
			fields: z.array(z.string()),
		}),
	]),
});

const warehouseValidationErrorSchema = z.object({
	detail: z.union([
		z.string(),
		z.object({
			code: z.enum(['invalid_warehouse_credentials', 'warehouse_connection_failed']),
			fields: z.array(z.string()),
		}),
	]),
});

const warehouseValidationResponseSchema = z.object({
	valid: z.literal(true),
	schemas: z.array(
		z.object({
			schema: z.string(),
			tables: z.array(z.string()),
		}),
	),
});

export class WarehouseConnectionPreparationError extends Error {}

export class WarehouseConnectionValidationError extends TRPCError {
	constructor(
		message: string,
		readonly outcome: 'missing_credentials' | 'connection_error',
	) {
		super({ code: 'BAD_REQUEST', message });
	}
}

export async function validateWarehouseConnection(connection: ProjectWarehouseCredentials) {
	const parsedConnection = warehouseCredentialsSchema.parse(connection);
	await assertWarehouseConnectionHostIsSafe(parsedConnection);
	return requestWarehouseValidation(parsedConnection);
}

export async function prepareWarehouseConnection(connection: ProjectWarehouseCredentials): Promise<{
	databaseConfig: Record<string, unknown>;
	envVars: Record<string, string>;
}> {
	const parsedConnection = warehouseCredentialsSchema.parse(connection);
	const response = await fetch(`http://localhost:${env.FASTAPI_PORT}/warehouse/prepare`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'X-Nao-Internal-Secret': env.BETTER_AUTH_SECRET,
		},
		body: JSON.stringify({
			provider: parsedConnection.provider,
			credentials: normalizeWarehouseCredentials(parsedConnection.provider, parsedConnection.credentials),
		}),
		signal: AbortSignal.timeout(PREPARATION_TIMEOUT_MS),
	});

	if (!response.ok) {
		const body = preparationErrorSchema.safeParse(await response.json().catch(() => null));
		if (body.success && typeof body.data.detail !== 'string') {
			const fields = body.data.detail.fields
				.map((field) => field.split('.').at(-1)?.replaceAll('_', ' ') ?? field)
				.join(', ');
			throw new WarehouseConnectionPreparationError(
				fields ? `Some connection details are invalid: ${fields}.` : 'Some connection details are invalid.',
			);
		}
		throw new WarehouseConnectionPreparationError('Some connection details are missing or invalid.');
	}

	const prepared = preparedWarehouseSchema.parse(await response.json());
	return {
		databaseConfig: prepared.database_config,
		envVars: prepared.env_vars,
	};
}

export async function assertWarehouseConnectionHostIsSafe(connection: ProjectWarehouseCredentials): Promise<void> {
	if (!isCloud) {
		return;
	}
	const normalized = normalizeWarehouseCredentials(connection.provider, connection.credentials);
	if (WAREHOUSE_SSH_TUNNEL_PROVIDERS.has(connection.provider) && isRecord(normalized.ssh_tunnel)) {
		const host = normalized.ssh_tunnel.ssh_host;
		if (!(await isPublicBareHost(host))) {
			throw new WarehouseConnectionValidationError(
				`nao cannot connect to "${String(host)}": enter only the public host name or address of the SSH bastion.`,
				'connection_error',
			);
		}
		return;
	}
	for (const field of WAREHOUSE_HOST_FIELDS) {
		const host = normalized[field];
		if (host === undefined || host === null || host === '') {
			continue;
		}
		if (!(await isPublicBareHost(host))) {
			throw new WarehouseConnectionValidationError(
				`nao cannot connect to "${String(host)}": enter only the public host name or address of the warehouse.`,
				'connection_error',
			);
		}
	}
}

async function requestWarehouseValidation(connection: ProjectWarehouseCredentials) {
	let response: Response;
	try {
		response = await fetch(`http://localhost:${env.FASTAPI_PORT}/warehouse/validate`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'X-Nao-Internal-Secret': env.BETTER_AUTH_SECRET,
			},
			body: JSON.stringify({
				provider: connection.provider,
				credentials: normalizeWarehouseCredentials(connection.provider, connection.credentials),
			}),
			signal: AbortSignal.timeout(VALIDATION_TIMEOUT_MS),
		});
	} catch (error) {
		if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
			throw new WarehouseConnectionValidationError(
				'The warehouse connection timed out. Check the host and port, then try again.',
				'connection_error',
			);
		}
		throw error;
	}

	if (!response.ok) {
		const body = warehouseValidationErrorSchema.safeParse(await response.json().catch(() => null));
		const detail = body.success && typeof body.data.detail !== 'string' ? body.data.detail : null;
		const fields = detail
			? [...new Set(detail.fields.map((field) => getWarehouseCredentialLabel(connection.provider, field)))]
			: [];
		throw new WarehouseConnectionValidationError(
			fields.length > 0
				? `Could not connect. Check ${new Intl.ListFormat('en', { type: 'conjunction' }).format(fields)}.`
				: 'The warehouse rejected these credentials. Check them and try again.',
			detail?.code === 'invalid_warehouse_credentials' ? 'missing_credentials' : 'connection_error',
		);
	}

	return warehouseValidationResponseSchema.parse(await response.json());
}

async function isPublicBareHost(host: unknown): Promise<boolean> {
	if (typeof host !== 'string' || !(BARE_HOST_NAME_PATTERN.test(host) || net.isIPv6(host))) {
		return false;
	}
	return assertSafeHost(host).then(
		() => true,
		() => false,
	);
}

function normalizeWarehouseCredentials(provider: WarehouseProvider, credentials: object): Record<string, unknown> {
	const normalized = toSnakeCaseRecord(credentials);

	if (WAREHOUSE_SSH_TUNNEL_PROVIDERS.has(provider) && isRecord(normalized.ssh_tunnel)) {
		normalized.ssh_tunnel = toSnakeCaseRecord(normalized.ssh_tunnel);
	}

	return normalized;
}

function toSnakeCaseRecord(values: object): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(values).map(([key, value]) => [
			key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
			value,
		]),
	);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
