import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	validateRepositoryAccess: vi.fn(),
}));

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

vi.mock('../../src/services/github', () => ({
	authenticatedRepoUrl: (token: string, repoFullName: string) =>
		`https://x-access-token:${token}@github.com/${repoFullName}.git`,
	validateRepositoryAccess: mocks.validateRepositoryAccess,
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
	ONBOARDING_GITHUB_REPOSITORY_URL_ENV,
	saveProjectWarehouseEnvVars,
	updateProjectGithubContextToken,
	updateProjectWarehouseCredentials,
	withProjectWarehouseCredentialsLock,
} from '../../src/services/warehouse-credentials';

const DISABLED_GITHUB_REPOSITORY_URL = '"https://github.invalid/nao-access-revoked.git"';

beforeEach(async () => {
	storage.credentials.clear();
	storage.nextReadGate = null;
	storage.onReadStarted = null;
	mocks.validateRepositoryAccess.mockReset();
	mocks.validateRepositoryAccess.mockResolvedValue(undefined);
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

	it('stores a fine-grained GitHub token instead of the authenticated URL', async () => {
		await saveProjectWarehouseEnvVars(
			'project-1',
			'primary',
			'postgres',
			{
				POSTGRES_PASSWORD: '"warehouse-secret"',
				[ONBOARDING_GITHUB_REPOSITORY_URL_ENV]:
					'"https://x-access-token:github-secret@github.com/acme/analytics.git"',
			},
			{
				githubConnection: {
					repoFullName: 'acme/analytics',
					accessToken: 'github_pat_project-token',
				},
			},
		);

		const encryptedPayload = storage.credentials.get('primary')!.encryptedCredentials;
		expect(JSON.parse(encryptedPayload)).toEqual({
			version: 3,
			envVars: { POSTGRES_PASSWORD: '"warehouse-secret"' },
			githubConnection: {
				repoFullName: 'acme/analytics',
				accessToken: 'github_pat_project-token',
			},
		});
		expect(encryptedPayload).not.toContain('https://x-access-token');
	});

	it('resolves project GitHub tokens and disables legacy or revoked connections', async () => {
		storage.credentials.set('primary', {
			connectionName: 'primary',
			provider: 'postgres',
			updatedAt: new Date(),
			encryptedCredentials: JSON.stringify({
				version: 3,
				envVars: { POSTGRES_PASSWORD: '"warehouse-secret"' },
				githubConnection: {
					repoFullName: 'acme/analytics',
					accessToken: 'github_pat_project-token',
				},
			}),
		});

		await expect(getProjectWarehouseEnvVars('project-1')).resolves.toEqual({
			POSTGRES_PASSWORD: '"warehouse-secret"',
			[ONBOARDING_GITHUB_REPOSITORY_URL_ENV]:
				'"https://x-access-token:github_pat_project-token@github.com/acme/analytics.git"',
		});

		for (const payload of [
			{
				version: 2,
				envVars: { POSTGRES_PASSWORD: '"warehouse-secret"' },
				githubConnection: { userId: 'user-1', repoFullName: 'acme/analytics' },
			},
			{
				version: 3,
				envVars: { POSTGRES_PASSWORD: '"warehouse-secret"' },
				githubConnection: { repoFullName: 'acme/analytics' },
			},
		]) {
			storage.credentials.get('primary')!.encryptedCredentials = JSON.stringify(payload);
			await expect(getProjectWarehouseEnvVars('project-1')).resolves.toEqual({
				POSTGRES_PASSWORD: '"warehouse-secret"',
				[ONBOARDING_GITHUB_REPOSITORY_URL_ENV]: DISABLED_GITHUB_REPOSITORY_URL,
			});
		}
	});

	it('removes embedded GitHub URLs from legacy stored environments', async () => {
		storage.credentials.get('primary')!.encryptedCredentials = JSON.stringify({
			version: 1,
			envVars: {
				POSTGRES_PASSWORD: '"warehouse-secret"',
				[ONBOARDING_GITHUB_REPOSITORY_URL_ENV]:
					'"https://x-access-token:stale-token@github.com/acme/analytics.git"',
			},
		});

		await expect(getProjectWarehouseEnvVars('project-1')).resolves.toEqual({
			POSTGRES_PASSWORD: '"warehouse-secret"',
			[ONBOARDING_GITHUB_REPOSITORY_URL_ENV]: DISABLED_GITHUB_REPOSITORY_URL,
		});
	});

	it('summarizes GitHub context without exposing its token', async () => {
		await saveProjectWarehouseEnvVars(
			'project-1',
			'primary',
			'postgres',
			{ NAO_ONBOARDING_POSTGRES_PASSWORD: '"secret"' },
			{
				githubConnection: {
					repoFullName: 'acme/analytics',
					accessToken: 'github_pat_project-token',
				},
			},
		);

		const [summary] = await getProjectWarehouseCredentialsSummaries('project-1');
		expect(summary.githubConnection).toEqual({
			repoFullName: 'acme/analytics',
			connected: true,
		});
		expect(JSON.stringify(summary)).not.toContain('github_pat_project-token');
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

	it('keeps the GitHub connection reference when credentials are updated', async () => {
		const githubConnection = {
			repoFullName: 'acme/analytics',
			accessToken: 'github_pat_project-token',
		};
		await saveProjectWarehouseEnvVars(
			'project-1',
			'primary',
			'postgres',
			{ NAO_ONBOARDING_POSTGRES_PASSWORD: '"secret"' },
			{ githubConnection },
		);

		await updateProjectWarehouseCredentials('project-1', 'primary', {
			NAO_ONBOARDING_POSTGRES_PASSWORD: 'new-secret',
		});

		expect(JSON.parse(storage.credentials.get('primary')!.encryptedCredentials)).toEqual({
			version: 3,
			envVars: { NAO_ONBOARDING_POSTGRES_PASSWORD: '"new-secret"' },
			githubConnection,
		});
	});

	it('validates replacement GitHub tokens, preserves a working token on failure, and supports revocation', async () => {
		await saveProjectWarehouseEnvVars(
			'project-1',
			'primary',
			'postgres',
			{ NAO_ONBOARDING_POSTGRES_PASSWORD: '"secret"' },
			{
				githubConnection: {
					repoFullName: 'acme/analytics',
					accessToken: 'github_pat_old-token',
				},
			},
		);
		mocks.validateRepositoryAccess.mockRejectedValueOnce(new Error('Forbidden'));

		await expect(
			updateProjectGithubContextToken('project-1', 'primary', 'github_pat_invalid-token'),
		).rejects.toThrow('Could not access this repository');
		expect(await getProjectWarehouseEnvVars('project-1')).toMatchObject({
			[ONBOARDING_GITHUB_REPOSITORY_URL_ENV]:
				'"https://x-access-token:github_pat_old-token@github.com/acme/analytics.git"',
		});

		await updateProjectGithubContextToken('project-1', 'primary', 'github_pat_new-token');
		expect(mocks.validateRepositoryAccess).toHaveBeenCalledWith('github_pat_new-token', 'acme/analytics');

		await updateProjectGithubContextToken('project-1', 'primary', null);
		expect(await getProjectWarehouseEnvVars('project-1')).toMatchObject({
			[ONBOARDING_GITHUB_REPOSITORY_URL_ENV]: DISABLED_GITHUB_REPOSITORY_URL,
		});
		expect(JSON.parse(storage.credentials.get('primary')!.encryptedCredentials).githubConnection).toEqual({
			repoFullName: 'acme/analytics',
		});
	});
});
