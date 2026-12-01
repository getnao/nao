import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ContextExplorerFileAccess } from '../../src/services/context-explorer.service';
import { useTemporaryFolders } from '../helpers/temporary-folders';

const mocks = vi.hoisted(() => ({
	getProjectEnvVars: vi.fn(),
	getWarehouseEnvVars: vi.fn(),
	mergeWarehouseEnvVars: vi.fn(),
	validateWarehouseCredentials: vi.fn(),
	readFileContent: vi.fn(),
	writeFileContent: vi.fn(),
}));

vi.mock('../../src/queries/project.queries', () => ({
	getEnvVars: mocks.getProjectEnvVars,
}));
vi.mock('../../src/services/onboarding/warehouse-provisioning', () => ({
	validateWarehouseCredentials: mocks.validateWarehouseCredentials,
}));
vi.mock('../../src/services/warehouse-credentials', () => ({
	getProjectWarehouseEnvVars: mocks.getWarehouseEnvVars,
	mergeProjectWarehouseEnvVars: mocks.mergeWarehouseEnvVars,
	withProjectWarehouseCredentialsLock: async (_projectId: string, task: () => Promise<unknown>) => task(),
}));
vi.mock('../../src/services/context-explorer.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/context-explorer.service')>()),
	readFileContent: mocks.readFileContent,
	writeFileContent: mocks.writeFileContent,
}));

import {
	getWarehouseConfigSummary,
	saveWarehouseConnectionCredentials,
} from '../../src/services/warehouse-connection-credentials';

const createTemporaryFolder = useTemporaryFolders();

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getProjectEnvVars.mockResolvedValue({});
	mocks.getWarehouseEnvVars.mockResolvedValue({});
	mocks.validateWarehouseCredentials.mockResolvedValue({ valid: true });
	mocks.mergeWarehouseEnvVars.mockResolvedValue(undefined);
	mocks.writeFileContent.mockResolvedValue({ hash: 'updated-hash' });
});

describe('saveWarehouseConnectionCredentials', () => {
	it('validates and stores the complete connection before atomically rewriting YAML', async () => {
		const projectFolder = createProjectWithDatabase([
			'  - name: analytics',
			'    type: postgres',
			'    host: private-db.internal',
			'    port: 5432',
			'    user: analytics',
			'    password: old-secret',
			'    ssh_tunnel:',
			'      ssh_host: bastion.example.com',
			'      ssh_port: 22',
			'      ssh_username: nao',
			`      ssh_private_key: "\${{ env('SSH_PRIVATE_KEY') }}"`,
			'    templates: [columns, preview]',
		]);
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');
		mocks.getProjectEnvVars.mockResolvedValue({ SSH_PRIVATE_KEY: 'null' });
		mocks.mergeWarehouseEnvVars.mockImplementationOnce(async () => {
			expect(fs.readFileSync(configPath, 'utf8')).toBe(originalYaml);
		});

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access: localAccess(projectFolder),
			userId: 'user-1',
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: { password: 'new-secret', port: '5433' },
		});

		expect(mocks.validateWarehouseCredentials).toHaveBeenCalledWith('user-1', {
			provider: 'postgres',
			credentials: {
				host: 'private-db.internal',
				password: 'new-secret',
				port: 5433,
				ssh_tunnel: {
					ssh_host: 'bastion.example.com',
					ssh_port: 22,
					ssh_private_key: 'null',
					ssh_username: 'nao',
				},
				user: 'analytics',
			},
		});
		const mergedEnvVars = getMergedEnvVars(0);
		const passwordEnvVar = findEnvVar(mergedEnvVars, 'NAO_WAREHOUSE_ANALYTICS_PASSWORD');
		const portEnvVar = findEnvVar(mergedEnvVars, 'NAO_WAREHOUSE_ANALYTICS_PORT');
		expect(mocks.mergeWarehouseEnvVars).toHaveBeenCalledWith('project-1', 'analytics', 'postgres', {
			[passwordEnvVar]: '"new-secret"',
			[portEnvVar]: '5433',
		});

		const updatedYaml = fs.readFileSync(configPath, 'utf8');
		expect(updatedYaml).toContain('# retained project comment');
		expect(updatedYaml).toContain(`env('${passwordEnvVar}')`);
		expect(updatedYaml).toContain(`env('${portEnvVar}')`);
		expect(updatedYaml).toContain(`ssh_private_key: "\${{ env('SSH_PRIVATE_KEY') }}"`);
		expect(updatedYaml).not.toContain('new-secret');
	});

	it.each([
		['a user-connected repository', userConnectedAccess],
		['a nao-managed repository', managedAccess],
	])('delegates the YAML update for %s', async (_label, createAccess) => {
		const projectFolder = createProject();
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');
		const access = createAccess(projectFolder);
		mocks.readFileContent.mockResolvedValue({
			content: originalYaml,
			hash: hash(originalYaml),
			isEditable: true,
			reason: null,
		});

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access,
			userId: 'user-1',
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: { password: 'new-secret' },
		});

		expect(mocks.writeFileContent).toHaveBeenCalledWith(
			'/nao_config.yaml',
			expect.stringContaining("env('NAO_WAREHOUSE_ANALYTICS_PASSWORD_"),
			hash(originalYaml),
			access,
		);
		expect(fs.readFileSync(configPath, 'utf8')).toBe(originalYaml);
	});

	it('summarizes the effective repository config', async () => {
		const projectFolder = createProject();
		const access = userConnectedAccess(projectFolder);
		const content = fs
			.readFileSync(path.join(projectFolder, 'nao_config.yaml'), 'utf8')
			.replace('name: analytics', 'name: worktree-analytics')
			.replace('host: db.example.com', `host: "\${{ env('WAREHOUSE_HOST') }}"`);
		mocks.getProjectEnvVars.mockResolvedValue({ WAREHOUSE_HOST: 'worktree-db.example.com' });
		mocks.readFileContent.mockResolvedValue({
			content,
			hash: hash(content),
			isEditable: true,
			reason: null,
		});

		const summary = await getWarehouseConfigSummary('project-1', access);

		expect(summary?.connections[0]?.name).toBe('worktree-analytics');
		expect(summary?.connections[0]?.fields.find((field) => field.name === 'host')?.value).toBe(
			'worktree-db.example.com',
		);
		expect(mocks.readFileContent).toHaveBeenCalledWith('/nao_config.yaml', access);
	});

	it('uses catalogue types for missing number and boolean fields', async () => {
		const projectFolder = createProjectWithDatabase([
			'  - name: analytics',
			'    type: clickhouse',
			'    host: db.example.com',
			'    database: analytics',
			'    user: analytics',
		]);
		const originalYaml = fs.readFileSync(path.join(projectFolder, 'nao_config.yaml'), 'utf8');

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access: localAccess(projectFolder),
			userId: 'user-1',
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: { port: '9440', secure: 'false' },
		});

		expect(mocks.validateWarehouseCredentials).toHaveBeenCalledWith('user-1', {
			provider: 'clickhouse',
			credentials: {
				host: 'db.example.com',
				database: 'analytics',
				user: 'analytics',
				port: 9440,
				secure: false,
			},
		});
	});

	it('uses the catalogue type for a missing JSON field', async () => {
		const projectFolder = createProjectWithDatabase([
			'  - name: analytics',
			'    type: bigquery',
			'    project_id: analytics-project',
		]);
		const originalYaml = fs.readFileSync(path.join(projectFolder, 'nao_config.yaml'), 'utf8');

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access: localAccess(projectFolder),
			userId: 'user-1',
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: { credentials_json: '{"type":"service_account"}' },
		});

		expect(mocks.validateWarehouseCredentials).toHaveBeenCalledWith('user-1', {
			provider: 'bigquery',
			credentials: {
				project_id: 'analytics-project',
				credentials_json: { type: 'service_account' },
			},
		});
		const credentialsEnvVar = findEnvVar(getMergedEnvVars(0), 'NAO_WAREHOUSE_ANALYTICS_CREDENTIALS_JSON');
		expect(mocks.mergeWarehouseEnvVars).toHaveBeenCalledWith('project-1', 'analytics', 'bigquery', {
			[credentialsEnvVar]: '{"type":"service_account"}',
		});
	});

	it('preserves BigQuery settings without forwarding them to credential validation', async () => {
		const projectFolder = createProjectWithDatabase([
			'  - name: analytics',
			'    type: bigquery',
			'    project_id: analytics-project',
			'    credentials_json:',
			'      type: service_account',
			'    sso: false',
			'    partition_filters:',
			'      events: event_date = CURRENT_DATE()',
		]);
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access: localAccess(projectFolder),
			userId: 'user-1',
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: { location: 'EU' },
		});

		expect(mocks.validateWarehouseCredentials).toHaveBeenCalledWith('user-1', {
			provider: 'bigquery',
			credentials: {
				project_id: 'analytics-project',
				credentials_json: { type: 'service_account' },
				location: 'EU',
			},
		});
		const updatedYaml = fs.readFileSync(configPath, 'utf8');
		expect(updatedYaml).toContain('sso: false');
		expect(updatedYaml).toContain('partition_filters:');
		expect(updatedYaml).toContain('events: event_date = CURRENT_DATE()');
	});

	it('validates Snowflake PAT connections without forwarding the derived authenticator', async () => {
		const projectFolder = createProjectWithDatabase([
			'  - name: snowflake-prod',
			'    type: snowflake',
			'    account_id: org-account',
			'    username: nao',
			'    token: old-token',
			'    authenticator: programmatic_access_token',
			'    database: analytics',
		]);
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access: localAccess(projectFolder),
			userId: 'user-1',
			connectionName: 'snowflake-prod',
			configHash: hash(originalYaml),
			values: { token: 'new-token' },
		});

		expect(mocks.validateWarehouseCredentials).toHaveBeenCalledWith('user-1', {
			provider: 'snowflake',
			credentials: {
				account_id: 'org-account',
				username: 'nao',
				token: 'new-token',
				database: 'analytics',
			},
		});
		expect(fs.readFileSync(configPath, 'utf8')).toContain('authenticator: programmatic_access_token');
	});

	it('preserves profiling settings without forwarding them to credential validation', async () => {
		const projectFolder = createProjectWithDatabase([
			'  - name: analytics',
			'    type: postgres',
			'    host: db.example.com',
			'    user: analytics',
			'    password: old-secret',
			'    profiling:',
			'      refresh_policy: once',
			'    ai_summary:',
			'      refresh_policy: interval',
			'      interval_days: 7',
		]);
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access: localAccess(projectFolder),
			userId: 'user-1',
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: { password: 'new-secret' },
		});

		expect(mocks.validateWarehouseCredentials).toHaveBeenCalledWith('user-1', {
			provider: 'postgres',
			credentials: {
				host: 'db.example.com',
				user: 'analytics',
				password: 'new-secret',
			},
		});
		const updatedYaml = fs.readFileSync(configPath, 'utf8');
		expect(updatedYaml).toContain('profiling:\n      refresh_policy: once');
		expect(updatedYaml).toContain('ai_summary:\n      refresh_policy: interval\n      interval_days: 7');
	});

	it.each([
		{
			databaseLines: ['  - name: analytics', '    type: clickhouse'],
			values: { port: 'not-a-number' },
			message: 'port must be a number',
		},
		{
			databaseLines: ['  - name: analytics', '    type: clickhouse'],
			values: { secure: 'yes' },
			message: 'secure must be true or false',
		},
		{
			databaseLines: ['  - name: analytics', '    type: bigquery'],
			values: { credentials_json: '{' },
			message: 'credentials_json must be valid JSON',
		},
	] satisfies { databaseLines: string[]; values: Record<string, string>; message: string }[])(
		'rejects an invalid catalogue-typed replacement: $message',
		async ({ databaseLines, values, message }) => {
			const projectFolder = createProjectWithDatabase(databaseLines);
			const originalYaml = fs.readFileSync(path.join(projectFolder, 'nao_config.yaml'), 'utf8');

			await expect(
				saveWarehouseConnectionCredentials({
					projectId: 'project-1',
					access: localAccess(projectFolder),
					userId: 'user-1',
					connectionName: 'analytics',
					configHash: hash(originalYaml),
					values,
				}),
			).rejects.toThrow(message);
			expect(mocks.mergeWarehouseEnvVars).not.toHaveBeenCalled();
		},
	);

	it('does not store values when YAML changes during connection validation', async () => {
		const projectFolder = createProject();
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');
		const concurrentYaml = originalYaml.replace('db.example.com', 'changed.example.com');
		mocks.validateWarehouseCredentials.mockImplementationOnce(async () => {
			fs.writeFileSync(configPath, concurrentYaml);
			return { valid: true };
		});

		await expect(
			saveWarehouseConnectionCredentials({
				projectId: 'project-1',
				access: localAccess(projectFolder),
				userId: 'user-1',
				connectionName: 'analytics',
				configHash: hash(originalYaml),
				values: { password: 'new-secret' },
			}),
		).rejects.toThrow('nao_config.yaml changed while credentials were being saved');

		expect(mocks.mergeWarehouseEnvVars).not.toHaveBeenCalled();
		expect(fs.readFileSync(configPath, 'utf8')).toBe(concurrentYaml);
	});

	it('uses a new environment variable instead of changing one referenced by current YAML', async () => {
		const currentEnvVar = 'NAO_WAREHOUSE_ANALYTICS_PASSWORD';
		const projectFolder = createProject(`"\${{ env('${currentEnvVar}') }}"`);
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');
		const configHash = hash(originalYaml);
		mocks.getWarehouseEnvVars.mockResolvedValue({ [currentEnvVar]: '"old-secret"' });

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access: localAccess(projectFolder),
			userId: 'user-1',
			connectionName: 'analytics',
			configHash,
			values: { password: 'new-secret' },
		});

		const versionedEnvVar = findEnvVar(getMergedEnvVars(0), currentEnvVar);
		expect(mocks.mergeWarehouseEnvVars).toHaveBeenCalledWith('project-1', 'analytics', 'postgres', {
			[versionedEnvVar]: '"new-secret"',
		});
		expect(mocks.mergeWarehouseEnvVars).toHaveBeenNthCalledWith(2, 'project-1', 'analytics', 'postgres', {}, [
			currentEnvVar,
		]);
		expect(fs.readFileSync(configPath, 'utf8')).toContain(`env('${versionedEnvVar}')`);
	});

	it('keeps the superseded variable when writing the rewritten config fails', async () => {
		const currentEnvVar = 'NAO_WAREHOUSE_ANALYTICS_PASSWORD';
		const projectFolder = createProject(`"\${{ env('${currentEnvVar}') }}"`);
		const content = fs.readFileSync(path.join(projectFolder, 'nao_config.yaml'), 'utf8');
		const access = managedAccess(projectFolder);
		mocks.getWarehouseEnvVars.mockResolvedValue({ [currentEnvVar]: '"old-secret"' });
		mocks.readFileContent.mockResolvedValue({
			content,
			hash: hash(content),
			isEditable: true,
			reason: null,
		});
		mocks.writeFileContent.mockRejectedValueOnce(new Error('write failed'));

		await expect(
			saveWarehouseConnectionCredentials({
				projectId: 'project-1',
				access,
				userId: 'user-1',
				connectionName: 'analytics',
				configHash: hash(content),
				values: { password: 'new-secret' },
			}),
		).rejects.toThrow('write failed');

		expect(mocks.mergeWarehouseEnvVars).toHaveBeenCalledTimes(1);
		const mergedEnvVars = getMergedEnvVars(0);
		const newEnvVar = findEnvVar(mergedEnvVars, 'NAO_WAREHOUSE_ANALYTICS_PASSWORD');
		expect(mergedEnvVars).toEqual({ [newEnvVar]: '"new-secret"' });
	});

	it('assigns distinct environment variables to saves from the same stale worktree', async () => {
		const projectFolder = createProject();
		const originalYaml = fs.readFileSync(path.join(projectFolder, 'nao_config.yaml'), 'utf8');
		const access = userConnectedAccess(projectFolder);
		mocks.readFileContent.mockResolvedValue({
			content: originalYaml,
			hash: hash(originalYaml),
			isEditable: true,
			reason: null,
		});

		for (const password of ['first-secret', 'second-secret']) {
			await saveWarehouseConnectionCredentials({
				projectId: 'project-1',
				access,
				userId: 'user-1',
				connectionName: 'analytics',
				configHash: hash(originalYaml),
				values: { password },
			});
		}

		const firstEnvVar = findEnvVar(getMergedEnvVars(0), 'NAO_WAREHOUSE_ANALYTICS_PASSWORD');
		const secondEnvVar = findEnvVar(getMergedEnvVars(1), 'NAO_WAREHOUSE_ANALYTICS_PASSWORD');
		expect(firstEnvVar).not.toBe(secondEnvVar);
	});
});

function createProject(password = 'old-secret'): string {
	return createProjectWithDatabase([
		'  - name: analytics',
		'    type: postgres',
		'    host: db.example.com',
		'    port: 5432',
		'    user: analytics',
		`    password: ${password}`,
		'    templates: [columns, preview]',
	]);
}

function getMergedEnvVars(callIndex: number): Record<string, string> {
	const envVars = mocks.mergeWarehouseEnvVars.mock.calls[callIndex]?.[3];
	expect(envVars).toBeDefined();
	return envVars as Record<string, string>;
}

function findEnvVar(envVars: Record<string, string>, baseName: string): string {
	const name = Object.keys(envVars).find((candidate) => candidate.startsWith(`${baseName}_`));
	expect(name).toMatch(new RegExp(`^${baseName}_[A-F0-9]{16}$`));
	return name!;
}

function localAccess(projectFolder: string): ContextExplorerFileAccess {
	return {
		projectFolder,
		git: {
			status: 'unavailable',
			reason: 'no-repo',
			message: 'No context repository is connected.',
			repo: null,
		},
		draftOwner: { projectId: 'project-1', userId: 'user-1' },
	};
}

function userConnectedAccess(projectFolder: string): ContextExplorerFileAccess {
	return {
		projectFolder,
		git: {
			status: 'available',
			repo: {
				provider: 'github',
				repoFullName: 'nao/example',
				branch: 'nao/context-edits',
				source: 'settings',
				worktreeRoot: projectFolder,
				projectPrefix: '',
			},
			context: {
				projectId: 'project-1',
				projectFolder,
				userId: 'user-1',
				user: { name: 'User', email: 'user@example.com' },
				token: 'token',
			},
		},
		draftOwner: { projectId: 'project-1', userId: 'user-1' },
	};
}

function managedAccess(projectFolder: string): ContextExplorerFileAccess {
	return {
		...localAccess(projectFolder),
		managedRepository: {
			repoFullName: 'nao-projects/example',
			author: { name: 'User', email: 'user@example.com' },
		},
	};
}

function createProjectWithDatabase(databaseLines: string[]): string {
	const projectFolder = createTemporaryFolder('warehouse-connection-');
	fs.writeFileSync(
		path.join(projectFolder, 'nao_config.yaml'),
		['# retained project comment', 'project_name: demo', 'databases:', ...databaseLines, ''].join('\n'),
	);
	return projectFolder;
}

function hash(content: string): string {
	return createHash('sha256').update(content).digest('hex');
}
