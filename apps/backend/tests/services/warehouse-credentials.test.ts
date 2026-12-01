import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => ({
	credentials: new Map<
		string,
		{ connectionName: string; provider: string; encryptedCredentials: string; updatedAt: Date }
	>(),
	nextReadGate: null as Promise<void> | null,
	onReadStarted: null as (() => void) | null,
}));

vi.mock('../../src/utils/encryption', () => ({
	encryptSecret: (value: string) => value,
	decryptSecret: (value: string) => value,
}));

vi.mock('../../src/queries/project-warehouse-credentials.queries', () => ({
	getProjectWarehouseCredentials: vi.fn(async (_projectId: string, connectionName: string) => {
		const credentials = storage.credentials.get(connectionName) ?? null;
		const gate = storage.nextReadGate;
		storage.nextReadGate = null;
		storage.onReadStarted?.();
		storage.onReadStarted = null;
		if (gate) {
			await gate;
		}
		return credentials;
	}),
	listProjectWarehouseCredentials: vi.fn(async () => [...storage.credentials.values()]),
	listProjectWarehouseCredentialsByIdentity: vi.fn(async () => [...storage.credentials.values()]),
	upsertProjectWarehouseCredentials: vi.fn(
		async (_projectId: string, connectionName: string, provider: string, encryptedCredentials: string) => {
			storage.credentials.set(connectionName, {
				connectionName,
				provider,
				encryptedCredentials,
				updatedAt: new Date(),
			});
		},
	),
}));

import {
	getProjectWarehouseCredentialsSummaries,
	getProjectWarehouseEnvVars,
	getProjectWarehouseEnvVarsByIdentity,
	mergeProjectWarehouseEnvVars,
	saveProjectWarehouseEnvVars,
	updateProjectWarehouseCredentials,
	withProjectWarehouseCredentialsLock,
} from '../../src/services/warehouse-credentials';

beforeEach(async () => {
	storage.credentials.clear();
	storage.nextReadGate = null;
	storage.onReadStarted = null;
	await saveProjectWarehouseEnvVars('project-1', 'primary', 'postgres', {
		NAO_ONBOARDING_POSTGRES_PASSWORD: '"secret"',
		NAO_ONBOARDING_POSTGRES_PORT: '5432',
	});
});

describe('warehouse credentials', () => {
	it('summarizes stored credentials without their values', async () => {
		const summaries = await getProjectWarehouseCredentialsSummaries('project-1');

		expect(summaries).toMatchObject([
			{
				connectionName: 'primary',
				provider: 'postgres',
				fields: [
					{ name: 'NAO_ONBOARDING_POSTGRES_PASSWORD', label: 'Password' },
					{ name: 'NAO_ONBOARDING_POSTGRES_PORT', label: 'Port' },
				],
			},
		]);
		expect(JSON.stringify(summaries)).not.toContain('secret');
	});

	it('replaces values while keeping the type they were stored with', async () => {
		await updateProjectWarehouseCredentials('project-1', 'primary', {
			NAO_ONBOARDING_POSTGRES_PASSWORD: 'new-secret',
			NAO_ONBOARDING_POSTGRES_PORT: '5433',
		});

		expect(await getProjectWarehouseEnvVars('project-1')).toEqual({
			NAO_ONBOARDING_POSTGRES_PASSWORD: '"new-secret"',
			NAO_ONBOARDING_POSTGRES_PORT: '5433',
		});
	});

	it('rejects unknown credentials and values of the wrong type', async () => {
		await expect(
			updateProjectWarehouseCredentials('project-1', 'primary', {
				NAO_ONBOARDING_POSTGRES_HOST: 'db.example.com',
			}),
		).rejects.toThrow('Unknown warehouse credential');
		await expect(
			updateProjectWarehouseCredentials('project-1', 'primary', {
				NAO_ONBOARDING_POSTGRES_PORT: 'not-a-port',
			}),
		).rejects.toThrow('must be a number');
	});

	it('merges environment variables from every stored connection', async () => {
		await saveProjectWarehouseEnvVars('project-1', 'analytics', 'snowflake', {
			NAO_WAREHOUSE_ANALYTICS_TOKEN_A1B2C3D4E5F60708: '"snowflake-token"',
		});

		expect(await getProjectWarehouseEnvVars('project-1')).toEqual({
			NAO_ONBOARDING_POSTGRES_PASSWORD: '"secret"',
			NAO_ONBOARDING_POSTGRES_PORT: '5432',
			NAO_WAREHOUSE_ANALYTICS_TOKEN_A1B2C3D4E5F60708: '"snowflake-token"',
		});
		await expect(getProjectWarehouseEnvVarsByIdentity('project-1', 'org-1')).resolves.toEqual({
			NAO_ONBOARDING_POSTGRES_PASSWORD: '"secret"',
			NAO_ONBOARDING_POSTGRES_PORT: '5432',
			NAO_WAREHOUSE_ANALYTICS_TOKEN_A1B2C3D4E5F60708: '"snowflake-token"',
		});
		expect(await getProjectWarehouseCredentialsSummaries('project-1')).toMatchObject([
			{ connectionName: 'analytics', fields: [{ label: 'Token' }] },
			{ connectionName: 'primary' },
		]);
	});

	it('adds generated variables without dropping existing credentials for the connection', async () => {
		await mergeProjectWarehouseEnvVars('project-1', 'primary', 'postgres', {
			NAO_WAREHOUSE_PRIMARY_HOST: '"db.example.com"',
		});

		expect(await getProjectWarehouseEnvVars('project-1')).toEqual({
			NAO_ONBOARDING_POSTGRES_PASSWORD: '"secret"',
			NAO_ONBOARDING_POSTGRES_PORT: '5432',
			NAO_WAREHOUSE_PRIMARY_HOST: '"db.example.com"',
		});
	});

	it('removes superseded variables while merging their replacements', async () => {
		await mergeProjectWarehouseEnvVars(
			'project-1',
			'primary',
			'postgres',
			{ NAO_WAREHOUSE_PRIMARY_PASSWORD_NEW: '"new-secret"' },
			['NAO_ONBOARDING_POSTGRES_PASSWORD'],
		);

		expect(await getProjectWarehouseEnvVars('project-1')).toEqual({
			NAO_ONBOARDING_POSTGRES_PORT: '5432',
			NAO_WAREHOUSE_PRIMARY_PASSWORD_NEW: '"new-secret"',
		});
	});

	it('serializes Settings updates with Context Hub credential merges', async () => {
		let releaseRead: () => void = () => undefined;
		let markReadStarted: () => void = () => undefined;
		const readStarted = new Promise<void>((resolve) => {
			markReadStarted = resolve;
		});
		storage.nextReadGate = new Promise<void>((resolve) => {
			releaseRead = resolve;
		});
		storage.onReadStarted = markReadStarted;

		const settingsSave = updateProjectWarehouseCredentials('project-1', 'primary', {
			NAO_ONBOARDING_POSTGRES_PASSWORD: 'new-secret',
		});
		await readStarted;
		const contextHubSave = withProjectWarehouseCredentialsLock('project-1', () =>
			mergeProjectWarehouseEnvVars('project-1', 'primary', 'postgres', {
				NAO_WAREHOUSE_PRIMARY_HOST: '"db.example.com"',
			}),
		);

		releaseRead();
		await Promise.all([settingsSave, contextHubSave]);

		expect(await getProjectWarehouseEnvVars('project-1')).toEqual({
			NAO_ONBOARDING_POSTGRES_PASSWORD: '"new-secret"',
			NAO_ONBOARDING_POSTGRES_PORT: '5432',
			NAO_WAREHOUSE_PRIMARY_HOST: '"db.example.com"',
		});
	});

	it('rejects duplicate environment variable names across connections', async () => {
		await saveProjectWarehouseEnvVars('project-1', 'secondary', 'postgres', {
			NAO_ONBOARDING_POSTGRES_PASSWORD: '"other-secret"',
		});

		await expect(getProjectWarehouseEnvVars('project-1')).rejects.toThrow(
			'Duplicate warehouse environment variable: NAO_ONBOARDING_POSTGRES_PASSWORD',
		);
	});
});
