import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useTemporaryFolders } from '../helpers/temporary-folders';

const mocks = vi.hoisted(() => ({
	getProjectEnvVars: vi.fn(),
	getWarehouseEnvVars: vi.fn(),
	mergeWarehouseEnvVars: vi.fn(),
	validateWarehouseCredentials: vi.fn(),
}));

vi.mock('../../src/queries/project.queries', () => ({
	getEnvVars: mocks.getProjectEnvVars,
}));
vi.mock('../../src/utils/keyed-lock', () => ({
	withKeyedLock: async (_key: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('../../src/services/onboarding/warehouse-provisioning', () => ({
	validateWarehouseCredentials: mocks.validateWarehouseCredentials,
}));
vi.mock('../../src/services/warehouse-credentials', () => ({
	getProjectWarehouseEnvVars: mocks.getWarehouseEnvVars,
	mergeProjectWarehouseEnvVars: mocks.mergeWarehouseEnvVars,
}));

import { saveWarehouseConnectionCredentials } from '../../src/services/warehouse-connection-credentials';

const createTemporaryFolder = useTemporaryFolders();

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getProjectEnvVars.mockResolvedValue({});
	mocks.getWarehouseEnvVars.mockResolvedValue({});
	mocks.validateWarehouseCredentials.mockResolvedValue({ valid: true });
	mocks.mergeWarehouseEnvVars.mockResolvedValue(undefined);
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
			projectFolder,
			userId: 'user-1',
			connectionName: 'analytics',
			configHash: hash(originalYaml),
			values: { password: 'new-secret', port: '5433' },
		});

		expect(mocks.validateWarehouseCredentials).toHaveBeenCalledWith('user-1', {
			provider: 'postgres',
			credentials: {
				host: 'db.example.com',
				password: 'new-secret',
				port: 5433,
				user: 'analytics',
			},
		});
		expect(mocks.mergeWarehouseEnvVars).toHaveBeenCalledWith('project-1', 'analytics', 'postgres', {
			NAO_WAREHOUSE_ANALYTICS_PASSWORD: '"new-secret"',
			NAO_WAREHOUSE_ANALYTICS_PORT: '5433',
		});

		const updatedYaml = fs.readFileSync(configPath, 'utf8');
		expect(updatedYaml).toContain('# retained project comment');
		expect(updatedYaml).toContain("env('NAO_WAREHOUSE_ANALYTICS_PASSWORD')");
		expect(updatedYaml).toContain("env('NAO_WAREHOUSE_ANALYTICS_PORT')");
		expect(updatedYaml).not.toContain('new-secret');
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
			projectFolder,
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
			projectFolder,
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
		expect(mocks.mergeWarehouseEnvVars).toHaveBeenCalledWith('project-1', 'analytics', 'bigquery', {
			NAO_WAREHOUSE_ANALYTICS_CREDENTIALS_JSON: '{"type":"service_account"}',
		});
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
				projectFolder,
				userId: 'user-1',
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
		mocks.validateWarehouseCredentials.mockImplementationOnce(async () => {
			fs.writeFileSync(configPath, concurrentYaml);
			return { valid: true };
		});

		await expect(
			saveWarehouseConnectionCredentials({
				projectId: 'project-1',
				projectFolder,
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
			projectFolder,
			userId: 'user-1',
			connectionName: 'analytics',
			configHash,
			values: { password: 'new-secret' },
		});

		const versionedEnvVar = `${currentEnvVar}_${configHash.slice(0, 12).toUpperCase()}`;
		expect(mocks.mergeWarehouseEnvVars).toHaveBeenCalledWith('project-1', 'analytics', 'postgres', {
			[versionedEnvVar]: '"new-secret"',
		});
		expect(fs.readFileSync(configPath, 'utf8')).toContain(`env('${versionedEnvVar}')`);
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
