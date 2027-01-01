import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ContextExplorerFileAccess } from '../../src/services/context-explorer.service';
import { useTemporaryFolders } from '../helpers/temporary-folders';

const mocks = vi.hoisted(() => ({
	getProjectEnvVars: vi.fn(),
	getWarehouseEnvVars: vi.fn(),
	getStoredWarehouseConnectionNames: vi.fn(),
	mergeWarehouseEnvVars: vi.fn(),
	saveProjectWarehouseEnvVars: vi.fn(),
	deleteProjectWarehouseCredentials: vi.fn(),
	prepareWarehouseConnection: vi.fn(),
	validateWarehouseConnection: vi.fn(),
	readFileContent: vi.fn(),
	writeFileContent: vi.fn(),
}));

vi.mock('../../src/queries/project.queries', () => ({
	getEnvVars: mocks.getProjectEnvVars,
}));
vi.mock('../../src/services/warehouse-connection-preparation', () => ({
	prepareWarehouseConnection: mocks.prepareWarehouseConnection,
	validateWarehouseConnection: mocks.validateWarehouseConnection,
}));
vi.mock('../../src/services/warehouse-credentials', () => ({
	deleteProjectWarehouseCredentials: mocks.deleteProjectWarehouseCredentials,
	getProjectWarehouseEnvVars: mocks.getWarehouseEnvVars,
	getStoredWarehouseConnectionNames: mocks.getStoredWarehouseConnectionNames,
	mergeProjectWarehouseEnvVars: mocks.mergeWarehouseEnvVars,
	saveProjectWarehouseEnvVars: mocks.saveProjectWarehouseEnvVars,
	withProjectWarehouseCredentialsLock: async (_projectId: string, task: () => Promise<unknown>) => task(),
}));
vi.mock('../../src/services/context-explorer.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/context-explorer.service')>()),
	readFileContent: mocks.readFileContent,
	writeFileContent: mocks.writeFileContent,
}));

import {
	createWarehouseConnection,
	getWarehouseConfigSummary,
	saveWarehouseConnectionCredentials,
} from '../../src/services/warehouse-connection-credentials';

const createTemporaryFolder = useTemporaryFolders();

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getProjectEnvVars.mockResolvedValue({});
	mocks.getWarehouseEnvVars.mockResolvedValue({});
	mocks.getStoredWarehouseConnectionNames.mockResolvedValue([]);
	mocks.validateWarehouseConnection.mockResolvedValue(undefined);
	mocks.prepareWarehouseConnection.mockResolvedValue({
		databaseConfig: {
			type: 'postgres',
			name: 'postgres',
			host: "${{ env('NAO_ONBOARDING_POSTGRES_HOST') }}",
		},
		envVars: { NAO_ONBOARDING_POSTGRES_HOST: '"db.example.com"' },
	});
	mocks.mergeWarehouseEnvVars.mockResolvedValue(undefined);
	mocks.saveProjectWarehouseEnvVars.mockResolvedValue(undefined);
	mocks.deleteProjectWarehouseCredentials.mockResolvedValue(undefined);
	mocks.readFileContent.mockImplementation(async (_filePath: string, access: ContextExplorerFileAccess) => {
		const content = fs.readFileSync(path.join(access.projectFolder, 'nao_config.yaml'), 'utf8');
		return { content, hash: hash(content), isEditable: true, reason: null };
	});
	mocks.writeFileContent.mockImplementation(
		async (_filePath: string, content: string, _expectedHash: string, access: ContextExplorerFileAccess) => {
			fs.writeFileSync(path.join(access.projectFolder, 'nao_config.yaml'), content);
			return { hash: hash(content) };
		},
	);
});

describe('saveWarehouseConnectionCredentials', () => {
	it('enables and validates a complete SSH tunnel', async () => {
		const projectFolder = createProject();
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access: localAccess(projectFolder),
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: {},
			sshTunnel: {
				action: 'update',
				values: {
					sshHost: 'bastion.example.com',
					sshPort: 22,
					sshUsername: 'tunnel-user',
					sshPrivateKey: 'private-key',
					sshPrivateKeyPassphrase: 'key-passphrase',
					sshHostKey: 'bastion.example.com ssh-ed25519 public-key',
				},
			},
		});

		expect(mocks.validateWarehouseConnection).toHaveBeenCalledWith({
			provider: 'postgres',
			credentials: {
				host: 'db.example.com',
				port: 5432,
				user: 'analytics',
				password: 'old-secret',
				ssh_tunnel: {
					ssh_host: 'bastion.example.com',
					ssh_port: 22,
					ssh_username: 'tunnel-user',
					ssh_private_key: 'private-key',
					ssh_private_key_passphrase: 'key-passphrase',
					ssh_host_key: 'bastion.example.com ssh-ed25519 public-key',
				},
			},
		});
		const mergedEnvVars = getMergedEnvVars(0);
		expect(Object.values(mergedEnvVars)).toEqual(['"key-passphrase"', '"private-key"']);
		const updatedYaml = fs.readFileSync(configPath, 'utf8');
		expect(updatedYaml).toContain('ssh_host: bastion.example.com');
		expect(updatedYaml).toContain('ssh_port: 22');
		expect(updatedYaml).not.toContain('private-key');
		expect(updatedYaml).not.toContain('key-passphrase');
	});

	it('patches an existing SSH tunnel and removes only its superseded secret', async () => {
		const oldPrivateKey = 'OLD_PRIVATE_KEY';
		const oldPassphrase = 'OLD_PASSPHRASE';
		const projectFolder = createProjectWithDatabase([
			'  - name: analytics',
			'    type: postgres',
			'    host: private-db.internal',
			'    user: analytics',
			'    password: old-secret',
			'    ssh_tunnel:',
			'      ssh_host: old-bastion.example.com',
			'      ssh_port: 22',
			'      ssh_username: tunnel-user',
			`      ssh_private_key: "\${{ env('${oldPrivateKey}') }}"`,
			`      ssh_private_key_passphrase: "\${{ env('${oldPassphrase}') }}"`,
			'      ssh_host_key: old-bastion.example.com ssh-ed25519 public-key',
		]);
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');
		mocks.getProjectEnvVars.mockResolvedValue({
			[oldPrivateKey]: '"old-private-key"',
			[oldPassphrase]: '"old-passphrase"',
		});

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access: localAccess(projectFolder),
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: {},
			sshTunnel: {
				action: 'update',
				values: {
					sshHost: 'new-bastion.example.com',
					sshPrivateKey: 'new-private-key',
				},
			},
		});

		expect(mocks.validateWarehouseConnection).toHaveBeenCalledWith(
			expect.objectContaining({
				credentials: expect.objectContaining({
					ssh_tunnel: {
						ssh_host: 'new-bastion.example.com',
						ssh_port: 22,
						ssh_username: 'tunnel-user',
						ssh_private_key: 'new-private-key',
						ssh_private_key_passphrase: 'old-passphrase',
						ssh_host_key: 'old-bastion.example.com ssh-ed25519 public-key',
					},
				}),
			}),
		);
		expect(mocks.mergeWarehouseEnvVars).toHaveBeenLastCalledWith('project-1', 'analytics', 'postgres', {}, [
			oldPrivateKey,
		]);
		expect(fs.readFileSync(configPath, 'utf8')).toContain(`env('${oldPassphrase}')`);
	});

	it('removes an optional SSH tunnel field with its superseded secret', async () => {
		const passphraseEnvVar = 'OLD_PASSPHRASE';
		const projectFolder = createProjectWithDatabase([
			'  - name: analytics',
			'    type: postgres',
			'    host: private-db.internal',
			'    user: analytics',
			'    password: old-secret',
			'    ssh_tunnel:',
			'      ssh_host: bastion.example.com',
			'      ssh_port: 22',
			'      ssh_username: tunnel-user',
			'      ssh_private_key: private-key',
			`      ssh_private_key_passphrase: "\${{ env('${passphraseEnvVar}') }}"`,
			'      ssh_host_key: bastion.example.com ssh-ed25519 public-key',
		]);
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');
		mocks.getProjectEnvVars.mockResolvedValue({
			[passphraseEnvVar]: '"old-passphrase"',
		});

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access: localAccess(projectFolder),
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: {},
			sshTunnel: {
				action: 'update',
				values: {},
				removeFields: ['sshPrivateKeyPassphrase'],
			},
		});

		expect(mocks.validateWarehouseConnection).toHaveBeenCalledWith({
			provider: 'postgres',
			credentials: {
				host: 'private-db.internal',
				user: 'analytics',
				password: 'old-secret',
				ssh_tunnel: {
					ssh_host: 'bastion.example.com',
					ssh_port: 22,
					ssh_username: 'tunnel-user',
					ssh_private_key: 'private-key',
					ssh_host_key: 'bastion.example.com ssh-ed25519 public-key',
				},
			},
		});
		expect(mocks.mergeWarehouseEnvVars).toHaveBeenLastCalledWith('project-1', 'analytics', 'postgres', {}, [
			passphraseEnvVar,
		]);
		const updatedYaml = fs.readFileSync(configPath, 'utf8');
		expect(updatedYaml).not.toContain('ssh_private_key_passphrase:');
	});

	it.each([
		{ provider: 'bigquery', field: 'dataset_id', value: 'finance', label: 'Dataset ID' },
		{ provider: 'postgres', field: 'schema_name', value: 'private', label: 'Default Schema' },
	])('rejects updating the $label data scope', async ({ provider, field, value, label }) => {
		const projectFolder = createProjectWithDatabase([
			'  - name: analytics',
			`    type: ${provider}`,
			`    ${field}: analytics`,
		]);
		const originalYaml = fs.readFileSync(path.join(projectFolder, 'nao_config.yaml'), 'utf8');

		await expect(
			saveWarehouseConnectionCredentials({
				projectId: 'project-1',
				access: localAccess(projectFolder),
				connectionName: 'analytics',
				configHash: hash(originalYaml),
				values: { [field]: value },
			}),
		).rejects.toThrow(`${label} is data scope and cannot be edited as a credential`);
		expect(mocks.validateWarehouseConnection).not.toHaveBeenCalled();
	});

	it('rejects removing data scope', async () => {
		const projectFolder = createProjectWithDatabase([
			'  - name: analytics',
			'    type: postgres',
			'    schema_name: private',
		]);
		const originalYaml = fs.readFileSync(path.join(projectFolder, 'nao_config.yaml'), 'utf8');

		await expect(
			saveWarehouseConnectionCredentials({
				projectId: 'project-1',
				access: localAccess(projectFolder),
				connectionName: 'analytics',
				configHash: hash(originalYaml),
				values: {},
				removeFields: ['schema_name'],
			}),
		).rejects.toThrow('Default Schema is data scope and cannot be edited as a credential');
		expect(mocks.validateWarehouseConnection).not.toHaveBeenCalled();
	});

	it('rejects removing required warehouse fields', async () => {
		const projectFolder = createProject();
		const originalYaml = fs.readFileSync(path.join(projectFolder, 'nao_config.yaml'), 'utf8');

		await expect(
			saveWarehouseConnectionCredentials({
				projectId: 'project-1',
				access: localAccess(projectFolder),
				connectionName: 'analytics',
				configHash: hash(originalYaml),
				values: {},
				removeFields: ['host'],
			}),
		).rejects.toThrow('Host cannot be removed');
		expect(mocks.validateWarehouseConnection).not.toHaveBeenCalled();
	});

	it('removes an SSH tunnel and its superseded secrets', async () => {
		const projectFolder = createProjectWithDatabase([
			'  - name: analytics',
			'    type: postgres',
			'    host: db.example.com',
			'    user: analytics',
			'    password: old-secret',
			'    ssh_tunnel:',
			'      ssh_host: bastion.example.com',
			'      ssh_port: 22',
			'      ssh_username: tunnel-user',
			`      ssh_private_key: "\${{ env('OLD_PRIVATE_KEY') }}"`,
			`      ssh_private_key_passphrase: "\${{ env('OLD_PASSPHRASE') }}"`,
			'      ssh_host_key: bastion.example.com ssh-ed25519 public-key',
		]);
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access: localAccess(projectFolder),
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: {},
			sshTunnel: { action: 'remove' },
		});

		expect(mocks.validateWarehouseConnection).toHaveBeenCalledWith({
			provider: 'postgres',
			credentials: {
				host: 'db.example.com',
				user: 'analytics',
				password: 'old-secret',
			},
		});
		expect(fs.readFileSync(configPath, 'utf8')).not.toContain('ssh_tunnel:');
		expect(mocks.mergeWarehouseEnvVars).toHaveBeenLastCalledWith('project-1', 'analytics', 'postgres', {}, [
			'OLD_PRIVATE_KEY',
			'OLD_PASSPHRASE',
		]);
	});

	it('requires complete new tunnels and rejects unsupported providers', async () => {
		const postgresFolder = createProject();
		const postgresYaml = fs.readFileSync(path.join(postgresFolder, 'nao_config.yaml'), 'utf8');
		await expect(
			saveWarehouseConnectionCredentials({
				projectId: 'project-1',
				access: localAccess(postgresFolder),
				connectionName: 'analytics',
				configHash: hash(postgresYaml),
				values: {},
				sshTunnel: { action: 'update', values: { sshHost: 'bastion.example.com' } },
			}),
		).rejects.toThrow('Bastion Port is required to enable an SSH tunnel');

		const bigQueryFolder = createProjectWithDatabase([
			'  - name: analytics',
			'    type: bigquery',
			'    project_id: analytics',
		]);
		const bigQueryYaml = fs.readFileSync(path.join(bigQueryFolder, 'nao_config.yaml'), 'utf8');
		await expect(
			saveWarehouseConnectionCredentials({
				projectId: 'project-1',
				access: localAccess(bigQueryFolder),
				connectionName: 'analytics',
				configHash: hash(bigQueryYaml),
				values: {},
				sshTunnel: { action: 'remove' },
			}),
		).rejects.toThrow('SSH tunnels are not supported by bigquery');
		expect(mocks.validateWarehouseConnection).not.toHaveBeenCalled();
	});

	it('switches Snowflake from password to key-pair authentication', async () => {
		const currentPasswordEnvVar = 'SNOWFLAKE_PASSWORD';
		const projectFolder = createProjectWithDatabase([
			'  - name: snowflake-prod',
			'    type: snowflake',
			'    account_id: org-account',
			'    username: nao',
			`    password: "\${{ env('${currentPasswordEnvVar}') }}"`,
			'    database: analytics',
		]);
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');
		mocks.getWarehouseEnvVars.mockResolvedValue({ [currentPasswordEnvVar]: '"old-secret"' });

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access: localAccess(projectFolder),
			connectionName: 'snowflake-prod',
			configHash: hash(originalYaml),
			values: {
				private_key: 'private-key',
				passphrase: 'key-passphrase',
			},
			authenticationMethod: 'private_key',
		});

		expect(mocks.validateWarehouseConnection).toHaveBeenCalledWith({
			provider: 'snowflake',
			credentials: {
				account_id: 'org-account',
				username: 'nao',
				private_key: 'private-key',
				passphrase: 'key-passphrase',
				database: 'analytics',
			},
		});
		const updatedYaml = fs.readFileSync(configPath, 'utf8');
		expect(updatedYaml).not.toContain('password:');
		expect(updatedYaml).not.toContain('authenticator:');
		expect(updatedYaml).toContain("private_key: ${{ env('NAO_WAREHOUSE_SNOWFLAKE_PROD_PRIVATE_KEY_");
		expect(updatedYaml).toContain("passphrase: ${{ env('NAO_WAREHOUSE_SNOWFLAKE_PROD_PASSPHRASE_");
		expect(mocks.mergeWarehouseEnvVars).toHaveBeenLastCalledWith('project-1', 'snowflake-prod', 'snowflake', {}, [
			currentPasswordEnvVar,
		]);
	});

	it('switches Snowflake to programmatic access token authentication', async () => {
		const projectFolder = createProjectWithDatabase([
			'  - name: snowflake-prod',
			'    type: snowflake',
			'    account_id: org-account',
			'    username: nao',
			'    private_key: old-key',
			'    passphrase: old-passphrase',
			'    database: analytics',
		]);
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access: localAccess(projectFolder),
			connectionName: 'snowflake-prod',
			configHash: hash(originalYaml),
			values: { token: 'new-token' },
			authenticationMethod: 'programmatic_access_token',
		});

		const updatedYaml = fs.readFileSync(configPath, 'utf8');
		expect(updatedYaml).toContain('authenticator: programmatic_access_token');
		expect(updatedYaml).toContain("token: ${{ env('NAO_WAREHOUSE_SNOWFLAKE_PROD_TOKEN_");
		expect(updatedYaml).not.toContain('private_key:');
		expect(updatedYaml).not.toContain('passphrase:');
		expect(updatedYaml).not.toContain('password:');
	});

	it('switches Snowflake from programmatic access token to password authentication', async () => {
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
			connectionName: 'snowflake-prod',
			configHash: hash(originalYaml),
			values: { password: 'new-password' },
			authenticationMethod: 'password',
		});

		const updatedYaml = fs.readFileSync(configPath, 'utf8');
		expect(updatedYaml).toContain("password: ${{ env('NAO_WAREHOUSE_SNOWFLAKE_PROD_PASSWORD_");
		expect(updatedYaml).not.toContain('token:');
		expect(updatedYaml).not.toContain('authenticator:');
	});

	it('requires complete credentials when changing Snowflake authentication method', async () => {
		const projectFolder = createProjectWithDatabase([
			'  - name: snowflake-prod',
			'    type: snowflake',
			'    account_id: org-account',
			'    username: nao',
			'    password: old-secret',
			'    database: analytics',
		]);
		const originalYaml = fs.readFileSync(path.join(projectFolder, 'nao_config.yaml'), 'utf8');

		await expect(
			saveWarehouseConnectionCredentials({
				projectId: 'project-1',
				access: localAccess(projectFolder),
				connectionName: 'snowflake-prod',
				configHash: hash(originalYaml),
				values: {},
				authenticationMethod: 'private_key',
			}),
		).rejects.toThrow('private_key is required for Key pair authentication');
		expect(mocks.validateWarehouseConnection).not.toHaveBeenCalled();
	});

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
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: { password: 'new-secret', port: '5433' },
		});

		expect(mocks.validateWarehouseConnection).toHaveBeenCalledWith({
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

	it('delegates the YAML update to the nao-managed repository writer', async () => {
		const projectFolder = createProject();
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');
		const access = managedAccess(projectFolder);
		mocks.readFileContent.mockResolvedValue({
			content: originalYaml,
			hash: hash(originalYaml),
			isEditable: true,
			reason: null,
		});
		mocks.writeFileContent.mockResolvedValueOnce({ hash: 'updated-hash' });

		await saveWarehouseConnectionCredentials({
			projectId: 'project-1',
			access,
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

	it('summarizes the effective nao-managed repository config', async () => {
		const projectFolder = createProject();
		const access = managedAccess(projectFolder);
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
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: { port: '9440', secure: 'false' },
		});

		expect(mocks.validateWarehouseConnection).toHaveBeenCalledWith({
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
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: { credentials_json: '{"type":"service_account"}' },
		});

		expect(mocks.validateWarehouseConnection).toHaveBeenCalledWith({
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
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: { location: 'EU' },
		});

		expect(mocks.validateWarehouseConnection).toHaveBeenCalledWith({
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
			connectionName: 'snowflake-prod',
			configHash: hash(originalYaml),
			values: { token: 'new-token' },
		});

		expect(mocks.validateWarehouseConnection).toHaveBeenCalledWith({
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
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: { password: 'new-secret' },
		});

		expect(mocks.validateWarehouseConnection).toHaveBeenCalledWith({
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
		mocks.validateWarehouseConnection.mockImplementationOnce(async () => {
			fs.writeFileSync(configPath, concurrentYaml);
			return { valid: true };
		});

		await expect(
			saveWarehouseConnectionCredentials({
				projectId: 'project-1',
				access: localAccess(projectFolder),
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

	it('removes the generated variable when writing the rewritten config fails', async () => {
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
				connectionName: 'analytics',
				configHash: hash(content),
				values: { password: 'new-secret' },
			}),
		).rejects.toThrow('write failed');

		expect(mocks.mergeWarehouseEnvVars).toHaveBeenCalledTimes(2);
		const mergedEnvVars = getMergedEnvVars(0);
		const newEnvVar = findEnvVar(mergedEnvVars, 'NAO_WAREHOUSE_ANALYTICS_PASSWORD');
		expect(mergedEnvVars).toEqual({ [newEnvVar]: '"new-secret"' });
		expect(mocks.mergeWarehouseEnvVars).toHaveBeenNthCalledWith(2, 'project-1', 'analytics', 'postgres', {}, [
			newEnvVar,
		]);
	});

	it('removes the generated variable when a concurrent config replaces the failed rewrite', async () => {
		const currentEnvVar = 'NAO_WAREHOUSE_ANALYTICS_PASSWORD';
		const projectFolder = createProject(`"\${{ env('${currentEnvVar}') }}"`);
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const content = fs.readFileSync(configPath, 'utf8');
		const access = managedAccess(projectFolder);
		mocks.getWarehouseEnvVars.mockResolvedValue({ [currentEnvVar]: '"old-secret"' });
		mocks.writeFileContent.mockImplementationOnce(async () => {
			fs.writeFileSync(configPath, content.replace('project_name: demo', 'project_name: concurrent'));
			throw new Error('write conflict');
		});

		await expect(
			saveWarehouseConnectionCredentials({
				projectId: 'project-1',
				access,
				connectionName: 'analytics',
				configHash: hash(content),
				values: { password: 'new-secret' },
			}),
		).rejects.toThrow('write conflict');

		const newEnvVar = findEnvVar(getMergedEnvVars(0), currentEnvVar);
		expect(mocks.mergeWarehouseEnvVars).toHaveBeenNthCalledWith(2, 'project-1', 'analytics', 'postgres', {}, [
			newEnvVar,
		]);
		expect(fs.readFileSync(configPath, 'utf8')).toContain('project_name: concurrent');
	});

	it('assigns distinct environment variables to saves from the same stale managed checkout', async () => {
		const projectFolder = createProject();
		const originalYaml = fs.readFileSync(path.join(projectFolder, 'nao_config.yaml'), 'utf8');
		const access = managedAccess(projectFolder);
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

describe('createWarehouseConnection', () => {
	it('validates, prepares and appends a uniquely named connection', async () => {
		const projectFolder = createProject();
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');
		mocks.getStoredWarehouseConnectionNames.mockResolvedValue(['postgres']);
		mocks.saveProjectWarehouseEnvVars.mockImplementationOnce(async () => {
			expect(fs.readFileSync(configPath, 'utf8')).toBe(originalYaml);
		});

		const connectionName = await createWarehouseConnection({
			projectId: 'project-1',
			userId: 'user-1',
			access: localAccess(projectFolder),
			configHash: hash(originalYaml),
			provider: 'postgres',
			credentials: { host: 'db.example.com' },
		});

		expect(connectionName).toBe('postgres-2');
		expect(mocks.validateWarehouseConnection).toHaveBeenCalledWith({
			provider: 'postgres',
			credentials: { host: 'db.example.com' },
		});
		expect(mocks.prepareWarehouseConnection).toHaveBeenCalledWith({
			provider: 'postgres',
			credentials: { host: 'db.example.com' },
		});
		const storedEnvVars = mocks.saveProjectWarehouseEnvVars.mock.calls[0]?.[3] as Record<string, string>;
		const hostEnvVar = findEnvVar(storedEnvVars, 'NAO_WAREHOUSE_POSTGRES_2_HOST');
		expect(storedEnvVars[hostEnvVar]).toBe('"db.example.com"');
		expect(fs.readFileSync(configPath, 'utf8')).toContain('name: postgres-2');
		expect(fs.readFileSync(configPath, 'utf8')).toContain(`env('${hostEnvVar}')`);
	});

	it('does not prepare or write anything when validation fails', async () => {
		const projectFolder = createProject();
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');
		const validationError = new Error('Invalid credentials');
		mocks.validateWarehouseConnection.mockRejectedValueOnce(validationError);

		await expect(
			createWarehouseConnection({
				projectId: 'project-1',
				userId: 'user-1',
				access: localAccess(projectFolder),
				configHash: hash(originalYaml),
				provider: 'postgres',
				credentials: { host: 'db.example.com' },
			}),
		).rejects.toBe(validationError);

		expect(mocks.prepareWarehouseConnection).not.toHaveBeenCalled();
		expect(mocks.saveProjectWarehouseEnvVars).not.toHaveBeenCalled();
		expect(fs.readFileSync(configPath, 'utf8')).toBe(originalYaml);
	});

	it('deletes newly stored credentials when writing YAML fails', async () => {
		const projectFolder = createProject();
		const currentYaml = fs.readFileSync(path.join(projectFolder, 'nao_config.yaml'), 'utf8');
		const access = managedAccess(projectFolder);
		const writeError = new Error('Repository write failed');
		mocks.readFileContent.mockResolvedValue({
			content: currentYaml,
			hash: hash(currentYaml),
			isEditable: true,
			reason: null,
		});
		mocks.writeFileContent.mockRejectedValueOnce(writeError);

		await expect(
			createWarehouseConnection({
				projectId: 'project-1',
				userId: 'user-1',
				access,
				configHash: hash(currentYaml),
				provider: 'postgres',
				credentials: { host: 'db.example.com' },
			}),
		).rejects.toBe(writeError);

		expect(mocks.saveProjectWarehouseEnvVars).toHaveBeenCalledWith(
			'project-1',
			'postgres',
			'postgres',
			expect.any(Object),
		);
		expect(mocks.deleteProjectWarehouseCredentials).toHaveBeenCalledWith('project-1', 'postgres');
	});

	it('deletes newly stored credentials when a concurrent config replaces the failed rewrite', async () => {
		const projectFolder = createProject();
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const currentYaml = fs.readFileSync(configPath, 'utf8');
		const access = managedAccess(projectFolder);
		mocks.writeFileContent.mockImplementationOnce(async () => {
			fs.writeFileSync(configPath, currentYaml.replace('project_name: demo', 'project_name: concurrent'));
			throw new Error('write conflict');
		});

		await expect(
			createWarehouseConnection({
				projectId: 'project-1',
				userId: 'user-1',
				access,
				configHash: hash(currentYaml),
				provider: 'postgres',
				credentials: { host: 'db.example.com' },
			}),
		).rejects.toThrow('write conflict');

		expect(mocks.deleteProjectWarehouseCredentials).toHaveBeenCalledWith('project-1', 'postgres');
		expect(fs.readFileSync(configPath, 'utf8')).toContain('project_name: concurrent');
	});

	it('keeps newly stored credentials when a write error leaves the new YAML in place', async () => {
		const projectFolder = createProject();
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const currentYaml = fs.readFileSync(configPath, 'utf8');
		const access = managedAccess(projectFolder);
		const writeError = new Error('GitHub did not confirm the publish');
		mocks.writeFileContent.mockImplementationOnce(
			async (
				_filePath: string,
				content: string,
				_expectedHash: string,
				fileAccess: ContextExplorerFileAccess,
			) => {
				fs.writeFileSync(path.join(fileAccess.projectFolder, 'nao_config.yaml'), content);
				throw writeError;
			},
		);

		await expect(
			createWarehouseConnection({
				projectId: 'project-1',
				userId: 'user-1',
				access,
				configHash: hash(currentYaml),
				provider: 'postgres',
				credentials: { host: 'db.example.com' },
			}),
		).rejects.toBe(writeError);

		expect(fs.readFileSync(configPath, 'utf8')).toContain('name: postgres');
		expect(mocks.deleteProjectWarehouseCredentials).not.toHaveBeenCalled();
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
