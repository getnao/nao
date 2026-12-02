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
	mocks.writeFileContent.mockResolvedValue({ hash: 'updated-hash' });
});

describe('saveWarehouseConnectionCredentials', () => {
	it('validates and stores the complete connection before atomically rewriting YAML', async () => {
		const projectFolder = createProject();
		const configPath = path.join(projectFolder, 'nao_config.yaml');
		const originalYaml = fs.readFileSync(configPath, 'utf8');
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
				host: 'db.example.com',
				password: 'new-secret',
				port: 5433,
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
			.replace('name: analytics', 'name: worktree-analytics');
		mocks.readFileContent.mockResolvedValue({
			content,
			hash: hash(content),
			isEditable: true,
			reason: null,
		});

		const summary = await getWarehouseConfigSummary(access);

		expect(summary?.connections[0]?.name).toBe('worktree-analytics');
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
	])('rejects an invalid catalogue-typed replacement: $message', async ({ databaseLines, values, message }) => {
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
	});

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
		expect(fs.readFileSync(configPath, 'utf8')).toContain(`env('${versionedEnvVar}')`);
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
		const access = userConnectedAccess(projectFolder);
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
