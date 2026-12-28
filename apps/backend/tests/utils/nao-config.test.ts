import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
	assertUniqueWarehouseEnvPrefixes,
	extractConfiguredRepos,
	extractContextPresence,
	extractRequiredEnvVars,
	extractRequiredSyncEnvVars,
	extractRulesFile,
	extractWarehouseConfigSummary,
	extractWarehouseConfigSummaryFromYaml,
	extractWarehouseConnectionFromYaml,
	resolveEnvReferences,
	rewriteWarehouseConfig,
	toWarehouseEnvVarName,
} from '../../src/utils/nao-config';
import { restoreProcessEnvAfterEach } from '../helpers/process-env-snapshot';
import { useTemporaryFolders } from '../helpers/temporary-folders';

vi.mock('../../src/utils/logger', () => import('../helpers/logger-mock'));

const createTemporaryFolder = useTemporaryFolders();

restoreProcessEnvAfterEach();

describe('warehouse environment variable names', () => {
	it.each([
		['analytics', 'private_key', 'NAO_WAREHOUSE_ANALYTICS_PRIVATE_KEY'],
		[' Analytics-East ', 'private key', 'NAO_WAREHOUSE_ANALYTICS_EAST_PRIVATE_KEY'],
	])('normalizes connection %s and field %s', (connectionName, fieldName, expected) => {
		expect(toWarehouseEnvVarName(connectionName, fieldName)).toBe(expected);
	});

	it.each([
		['---', 'private_key'],
		['analytics', '---'],
	])('rejects an empty normalized segment', (connectionName, fieldName) => {
		expect(() => toWarehouseEnvVarName(connectionName, fieldName)).toThrow(
			'Warehouse connection and field names must contain letters or numbers.',
		);
	});

	it('rejects connection names that normalize to the same prefix', () => {
		expect(() => assertUniqueWarehouseEnvPrefixes(['analytics-east', 'analytics_east'])).toThrow(
			'Warehouse connection name "analytics_east" conflicts with another connection.',
		);
	});
});

describe('extractWarehouseConfigSummary', () => {
	it('returns non-secret values while omitting secrets', () => {
		const dir = createProject({
			naoConfig: [
				'project_name: demo',
				'databases:',
				'  - name: analytics',
				'    type: snowflake',
				'    database: ANALYTICS',
				'    account_id: xy12345',
				`    token: "\${{ env('SNOWFLAKE_TOKEN') }}"`,
				'    custom_option: retained',
				'    templates: [columns, preview]',
				'  - name: reporting',
				'    type: bigquery',
				'    project_id: reporting-project',
				'    credentials_json:',
				`      client_email: "\${{ env('BIGQUERY_CLIENT_EMAIL') }}"`,
				'      private_key: literal-private-key',
				'    sso: false',
				'    partition_filters:',
				'      events: event_date = CURRENT_DATE()',
				'  - type: postgres',
				'    password: ignored-without-a-name',
			],
		});

		const summary = extractWarehouseConfigSummary(dir);

		expect(summary?.configHash).toMatch(/^[a-f0-9]{64}$/);
		expect(summary?.connections).toEqual([
			{
				name: 'analytics',
				provider: 'snowflake',
				database: 'ANALYTICS',
				authenticationMethod: 'programmatic_access_token',
				fields: [
					{
						name: 'database',
						label: 'Database Name',
						configured: true,
						source: 'literal',
						value: 'ANALYTICS',
					},
					{ name: 'username', label: 'Username', configured: false, source: null, value: null },
					{ name: 'schema_name', label: 'Default Schema', configured: false, source: null, value: null },
					{ name: 'warehouse', label: 'Warehouse', configured: false, source: null, value: null },
					{
						name: 'account_id',
						label: 'Account Identifier',
						configured: true,
						source: 'literal',
						value: 'xy12345',
					},
					{ name: 'role', label: 'Role', configured: false, source: null, value: null },
					{ name: 'password', label: 'Password', configured: false, source: null, value: null },
					{ name: 'private_key', label: 'Private Key', configured: false, source: null, value: null },
					{
						name: 'passphrase',
						label: 'Private Key Passphrase',
						configured: false,
						source: null,
						value: null,
					},
					{
						name: 'token',
						label: 'Programmatic Access Token',
						configured: true,
						source: 'env',
						value: null,
					},
				],
			},
			{
				name: 'reporting',
				provider: 'bigquery',
				database: 'reporting-project',
				fields: [
					{
						name: 'project_id',
						label: 'GCP Project ID',
						configured: true,
						source: 'literal',
						value: 'reporting-project',
					},
					{ name: 'dataset_id', label: 'Dataset ID', configured: false, source: null, value: null },
					{
						name: 'credentials_json',
						label: 'Service Account JSON',
						configured: true,
						source: 'mixed',
						value: null,
					},
					{ name: 'location', label: 'Location', configured: false, source: null, value: null },
				],
			},
		]);
		expect(JSON.stringify(summary)).not.toContain('literal-private-key');
		expect(JSON.stringify(summary)).not.toContain('retained');
		expect(JSON.stringify(summary)).not.toContain('ignored-without-a-name');
		expect(JSON.stringify(summary)).not.toContain('SNOWFLAKE_TOKEN');
		expect(JSON.stringify(summary)).not.toContain('BIGQUERY_CLIENT_EMAIL');
		expect(JSON.stringify(summary)).not.toContain('partition_filters');
		expect(JSON.stringify(summary)).not.toContain('"sso"');
	});

	it.each([
		['password', ['    password: secret'], 'password'],
		['private key', ['    private_key: private-key'], 'private_key'],
		[
			'programmatic access token',
			['    authenticator: programmatic_access_token', '    token: token'],
			'programmatic_access_token',
		],
	] as const)('identifies Snowflake %s authentication', (_label, authentication, expected) => {
		const summary = extractWarehouseConfigSummaryFromYaml(
			['databases:', '  - name: analytics', '    type: snowflake', ...authentication].join('\n'),
		);

		expect(summary?.connections[0]?.authenticationMethod).toBe(expected);
	});

	it('resolves a stored variable only in the field it was created for', () => {
		const summary = extractWarehouseConfigSummaryFromYaml(
			[
				'databases:',
				'  - name: analytics',
				'    type: postgres',
				`    host: "\${{ env('NAO_WAREHOUSE_ANALYTICS_HOST_0123456789ABCDEF') }}"`,
				`    user: "\${{ env('NAO_ONBOARDING_POSTGRES_USER') }}"`,
				`    database: "\${{ env('NAO_ONBOARDING_POSTGRES_PASSWORD') }}"`,
				`    schema_name: "\${{ env('NAO_ONBOARDING_GITHUB_REPOSITORY_URL') }}"`,
				'    ssh_tunnel:',
				`      ssh_host: "\${{ env('NAO_WAREHOUSE_ANALYTICS_PASSWORD_0123456789ABCDEF') }}"`,
				`      ssh_username: "\${{ env('NAO_ONBOARDING_POSTGRES_SSH_TUNNEL_SSH_USERNAME') }}"`,
			].join('\n'),
			'nao_config.yaml',
			{},
			{
				NAO_WAREHOUSE_ANALYTICS_HOST_0123456789ABCDEF: '"db.example.com"',
				NAO_ONBOARDING_POSTGRES_USER: '"analyst"',
				NAO_ONBOARDING_POSTGRES_PASSWORD: '"stored-password"',
				NAO_ONBOARDING_GITHUB_REPOSITORY_URL: '"https://token@github.com/acme/context.git"',
				NAO_WAREHOUSE_ANALYTICS_PASSWORD_0123456789ABCDEF: '"edited-password"',
				NAO_ONBOARDING_POSTGRES_SSH_TUNNEL_SSH_USERNAME: '"tunnel-user"',
			},
		);
		const connection = summary?.connections[0];
		const valueOf = (name: string) => connection?.fields.find((field) => field.name === name)?.value;

		expect([valueOf('host'), valueOf('user'), connection?.sshTunnel?.sshUsername]).toEqual([
			'db.example.com',
			'analyst',
			'tunnel-user',
		]);
		expect(JSON.stringify(summary)).not.toMatch(/stored-password|edited-password|token@/);
	});

	it('summarizes SSH tunnels without returning their secrets', () => {
		const summary = extractWarehouseConfigSummaryFromYaml(
			[
				'databases:',
				'  - name: tunneled',
				'    type: postgres',
				'    ssh_tunnel:',
				`      ssh_host: "\${{ env('SSH_HOST') }}"`,
				`      ssh_port: "\${{ env('SSH_PORT') }}"`,
				'      ssh_username: nao',
				`      ssh_private_key: "\${{ env('SSH_PRIVATE_KEY') }}"`,
				'      ssh_private_key_passphrase: literal-passphrase',
				`      ssh_host_key: "\${{ env('SSH_HOST_KEY') }}"`,
				'  - name: direct',
				'    type: mysql',
				'  - name: unsupported',
				'    type: bigquery',
				'    ssh_tunnel:',
				'      ssh_host: ignored.example.com',
			].join('\n'),
			'nao_config.yaml',
			{
				SSH_HOST: 'bastion.example.com',
				SSH_PORT: '22',
				SSH_PRIVATE_KEY: 'private-key-material',
				SSH_HOST_KEY: 'bastion.example.com ssh-ed25519 public-host-key',
			},
		);

		expect(summary?.connections[0]?.sshTunnel).toEqual({
			configured: true,
			sshHost: 'bastion.example.com',
			sshPort: 22,
			sshUsername: 'nao',
			sshHostKey: 'bastion.example.com ssh-ed25519 public-host-key',
			privateKeyConfigured: true,
			passphraseConfigured: true,
		});
		expect(summary?.connections[1]?.sshTunnel).toEqual({
			configured: false,
			sshHost: null,
			sshPort: null,
			sshUsername: null,
			sshHostKey: null,
			privateKeyConfigured: false,
			passphraseConfigured: false,
		});
		expect(summary?.connections[2]?.sshTunnel).toBeUndefined();
		expect(JSON.stringify(summary)).not.toContain('private-key-material');
		expect(JSON.stringify(summary)).not.toContain('literal-passphrase');
	});

	it('returns null when nao_config.yaml is absent', () => {
		expect(extractWarehouseConfigSummary(createProject({}))).toBeNull();
	});

	it('keeps connections with the same provider and database distinct by name', () => {
		const dir = createProject({
			naoConfig: [
				'databases:',
				'  - name: primary',
				'    type: postgres',
				'    database: analytics',
				'  - name: replica',
				'    type: postgres',
				'    database: analytics',
			],
		});

		expect(extractWarehouseConfigSummary(dir)?.connections.map(({ name }) => name)).toEqual(['primary', 'replica']);
	});

	it('omits hidden provider fields from editable summaries', () => {
		const dir = createProject({
			naoConfig: [
				'databases:',
				'  - name: analytics',
				'    type: redshift',
				'    host: db.example.com',
				'    auth_mode: password',
				'    sslmode: require',
			],
		});

		const fields = extractWarehouseConfigSummary(dir)?.connections[0]?.fields;

		expect(fields?.some((field) => field.name === 'host')).toBe(true);
		expect(fields?.some((field) => field.name === 'auth_mode')).toBe(false);
		expect(fields?.some((field) => field.name === 'sslmode')).toBe(false);
	});
});

describe('extractWarehouseConnectionFromYaml', () => {
	it.each(['true', '123', 'null'])('keeps the raw string value of an environment-backed password: %s', (password) => {
		const connection = extractWarehouseConnectionFromYaml(
			['databases:', '  - name: analytics', '    type: postgres', `    password: "\${{ env('PASSWORD') }}"`].join(
				'\n',
			),
			'analytics',
			{ PASSWORD: password },
		);

		expect(connection.credentials.password).toBe(password);
	});

	it('coerces environment-backed number and boolean fields using their catalog types', () => {
		const connection = extractWarehouseConnectionFromYaml(
			[
				'databases:',
				'  - name: analytics',
				'    type: clickhouse',
				`    port: "\${{ env('PORT') }}"`,
				`    secure: "\${{ env('SECURE') }}"`,
			].join('\n'),
			'analytics',
			{ PORT: '9440', SECURE: 'true' },
		);

		expect(connection.credentials).toEqual({ port: 9440, secure: true });
	});

	it('parses a complete JSON credential while preserving environment-backed strings nested inside it', () => {
		const content = [
			'databases:',
			'  - name: complete',
			'    type: bigquery',
			`    credentials_json: "\${{ env('CREDENTIALS_JSON') }}"`,
			'  - name: nested',
			'    type: bigquery',
			'    credentials_json:',
			`      private_key: "\${{ env('PRIVATE_KEY') }}"`,
		].join('\n');
		const envVars = {
			CREDENTIALS_JSON: '{"type":"service_account","private_key":"null"}',
			PRIVATE_KEY: 'null',
		};

		expect(extractWarehouseConnectionFromYaml(content, 'complete', envVars).credentials.credentials_json).toEqual({
			type: 'service_account',
			private_key: 'null',
		});
		expect(extractWarehouseConnectionFromYaml(content, 'nested', envVars).credentials.credentials_json).toEqual({
			private_key: 'null',
		});
	});

	it('omits provider settings that are not credential fields', () => {
		const connection = extractWarehouseConnectionFromYaml(
			[
				'databases:',
				'  - name: analytics',
				'    type: bigquery',
				'    project_id: analytics-project',
				'    credentials_json:',
				'      type: service_account',
				'    sso: false',
				'    partition_filters:',
				'      events: event_date = CURRENT_DATE()',
			].join('\n'),
			'analytics',
			{},
		);

		expect(connection.credentials).toEqual({
			project_id: 'analytics-project',
			credentials_json: { type: 'service_account' },
		});
	});
});

describe('rewriteWarehouseConfig', () => {
	it('replaces editable fields with environment references without exposing submitted values', () => {
		const dir = createProject({
			naoConfig: [
				'# project comment',
				'project_name: demo',
				'databases:',
				'  - name: analytics',
				'    type: postgres',
				'    host: db.example.com',
				'    port: 5432',
				'    password: old-secret',
				'    templates: [columns, preview]',
			],
		});
		const configHash = extractWarehouseConfigSummary(dir)!.configHash;

		const result = rewriteWarehouseConfig(dir, 'analytics', configHash, {
			password: 'new-secret',
			port: '5433',
		});

		expectFreshEnvVarName(result.envVarNames.password, 'NAO_WAREHOUSE_ANALYTICS_PASSWORD');
		expectFreshEnvVarName(result.envVarNames.port, 'NAO_WAREHOUSE_ANALYTICS_PORT');
		expect(result.yaml).toContain('# project comment');
		expect(result.yaml).toContain(`password: \${{ env('${result.envVarNames.password}') }}`);
		expect(result.yaml).toContain(`port: \${{ env('${result.envVarNames.port}') }}`);
		expect(result.yaml).toContain('templates: [ columns, preview ]');
		expect(result.yaml).not.toContain('new-secret');

		expect(
			extractWarehouseConnectionFromYaml(result.yaml, 'analytics', {
				[result.envVarNames.password]: '"new-secret"',
				[result.envVarNames.port]: '5433',
			}),
		).toEqual({
			provider: 'postgres',
			credentials: {
				host: 'db.example.com',
				port: 5433,
				password: 'new-secret',
			},
		});
	});

	it.each(['"old-secret"', "'old-secret'", '|\n      old-secret'])(
		'writes an unquoted environment reference over a %s value',
		(oldValue) => {
			const dir = createProject({
				naoConfig: ['databases:', '  - name: analytics', '    type: postgres', `    password: ${oldValue}`],
			});
			const configHash = extractWarehouseConfigSummary(dir)!.configHash;

			const result = rewriteWarehouseConfig(dir, 'analytics', configHash, { password: 'new-secret' });

			expect(result.yaml).toContain(`password: \${{ env('${result.envVarNames.password}') }}\n`);
		},
	);

	it('reports environment variables no longer referenced after a rewrite', () => {
		const oldPassword = 'OLD_PASSWORD';
		const sharedHost = 'SHARED_HOST';
		const dir = createProject({
			naoConfig: [
				'databases:',
				'  - name: analytics',
				'    type: postgres',
				`    host: "\${{ env('${sharedHost}') }}"`,
				`    user: "prefix-\${{ env('${sharedHost}') }}"`,
				`    password: "\${{ env('${oldPassword}') }}"`,
			],
		});
		const configHash = extractWarehouseConfigSummary(dir)!.configHash;

		const result = rewriteWarehouseConfig(dir, 'analytics', configHash, { password: 'new-secret' });

		expect(result.supersededEnvVarNames).toEqual([oldPassword]);
		expect(result.supersededEnvVarNames).not.toContain(sharedHost);
	});

	it('removes optional connection and SSH tunnel fields', () => {
		const schemaEnvVar = 'OLD_SCHEMA';
		const passphraseEnvVar = 'OLD_PASSPHRASE';
		const dir = createProject({
			naoConfig: [
				'databases:',
				'  - name: analytics',
				'    type: postgres',
				`    schema_name: "\${{ env('${schemaEnvVar}') }}"`,
				'    ssh_tunnel:',
				'      ssh_host: bastion.example.com',
				'      ssh_port: 22',
				'      ssh_username: nao',
				'      ssh_private_key: private-key',
				`      ssh_private_key_passphrase: "\${{ env('${passphraseEnvVar}') }}"`,
				'      ssh_host_key: bastion.example.com ssh-ed25519 public-key',
			],
		});
		const configHash = extractWarehouseConfigSummary(dir)!.configHash;

		const result = rewriteWarehouseConfig(
			dir,
			'analytics',
			configHash,
			{},
			{
				removeFields: ['schema_name'],
				sshTunnel: {
					action: 'update',
					values: {},
					removeFields: ['sshPrivateKeyPassphrase'],
				},
			},
		);

		expect(result.yaml).not.toContain('schema_name:');
		expect(result.yaml).not.toContain('ssh_private_key_passphrase:');
		expect(result.supersededEnvVarNames).toEqual([schemaEnvVar, passphraseEnvVar]);
	});

	it('creates an SSH tunnel while keeping its secrets out of YAML', () => {
		const dir = createProject({
			naoConfig: [
				'databases:',
				'  - name: analytics',
				'    type: postgres',
				'    host: private-db.internal',
				'    user: nao',
				'    password: secret',
			],
		});
		const configHash = extractWarehouseConfigSummary(dir)!.configHash;

		const result = rewriteWarehouseConfig(
			dir,
			'analytics',
			configHash,
			{},
			{
				sshTunnel: {
					action: 'update',
					values: {
						sshHost: 'bastion.example.com',
						sshPort: 22,
						sshUsername: 'tunnel-user',
						sshPrivateKey: 'private-key-material',
						sshPrivateKeyPassphrase: 'key-passphrase',
						sshHostKey: 'bastion.example.com ssh-ed25519 public-key',
					},
				},
			},
		);

		const privateKeyEnvVar = result.envVarNames['ssh_tunnel.ssh_private_key'];
		const passphraseEnvVar = result.envVarNames['ssh_tunnel.ssh_private_key_passphrase'];
		expectFreshEnvVarName(privateKeyEnvVar, 'NAO_WAREHOUSE_ANALYTICS_SSH_PRIVATE_KEY');
		expectFreshEnvVarName(passphraseEnvVar, 'NAO_WAREHOUSE_ANALYTICS_SSH_PRIVATE_KEY_PASSPHRASE');
		expect(result.yaml).toContain('ssh_host: bastion.example.com');
		expect(result.yaml).toContain('ssh_port: 22');
		expect(result.yaml).toContain('ssh_username: tunnel-user');
		expect(result.yaml).toContain('ssh_host_key: bastion.example.com ssh-ed25519 public-key');
		expect(result.yaml).toContain(`ssh_private_key: \${{ env('${privateKeyEnvVar}') }}`);
		expect(result.yaml).toContain(passphraseEnvVar);
		expect(result.yaml).not.toContain('private-key-material');
		expect(result.yaml).not.toContain('key-passphrase');
		expect(
			extractWarehouseConnectionFromYaml(result.yaml, 'analytics', {
				[privateKeyEnvVar]: '"private-key-material"',
				[passphraseEnvVar]: '"key-passphrase"',
			}).credentials.ssh_tunnel,
		).toEqual({
			ssh_host: 'bastion.example.com',
			ssh_port: 22,
			ssh_username: 'tunnel-user',
			ssh_private_key: 'private-key-material',
			ssh_private_key_passphrase: 'key-passphrase',
			ssh_host_key: 'bastion.example.com ssh-ed25519 public-key',
		});
	});

	it('patches and removes SSH tunnels without changing omitted fields', () => {
		const oldPrivateKey = 'OLD_PRIVATE_KEY';
		const oldPassphrase = 'OLD_PASSPHRASE';
		const dir = createProject({
			naoConfig: [
				'databases:',
				'  - name: analytics',
				'    type: postgres',
				'    ssh_tunnel:',
				'      ssh_host: old-bastion.example.com',
				'      ssh_port: 22',
				'      ssh_username: tunnel-user',
				`      ssh_private_key: "\${{ env('${oldPrivateKey}') }}"`,
				`      ssh_private_key_passphrase: "\${{ env('${oldPassphrase}') }}"`,
				'      ssh_host_key: old-bastion.example.com ssh-ed25519 public-key',
			],
		});
		const configHash = extractWarehouseConfigSummary(dir)!.configHash;
		const updated = rewriteWarehouseConfig(
			dir,
			'analytics',
			configHash,
			{},
			{
				sshTunnel: {
					action: 'update',
					values: {
						sshHost: 'new-bastion.example.com',
						sshPrivateKey: 'new-private-key',
					},
				},
			},
		);

		expect(updated.yaml).toContain('ssh_host: new-bastion.example.com');
		expect(updated.yaml).toContain('ssh_port: 22');
		expect(updated.yaml).toContain('ssh_username: tunnel-user');
		expect(updated.yaml).toContain(`ssh_private_key_passphrase: "\${{ env('${oldPassphrase}') }}"`);
		expect(updated.yaml).toContain('ssh_host_key: old-bastion.example.com ssh-ed25519 public-key');
		expect(updated.supersededEnvVarNames).toContain(oldPrivateKey);
		expect(updated.supersededEnvVarNames).not.toContain(oldPassphrase);

		const removed = rewriteWarehouseConfig(
			dir,
			'analytics',
			configHash,
			{},
			{
				sshTunnel: { action: 'remove' },
			},
		);
		expect(removed.yaml).not.toContain('ssh_tunnel:');
		expect(removed.supersededEnvVarNames).toEqual([oldPrivateKey, oldPassphrase]);
	});

	it('rejects SSH tunnel operations for unsupported providers', () => {
		const dir = createProject({
			naoConfig: ['databases:', '  - name: analytics', '    type: bigquery'],
		});
		const configHash = extractWarehouseConfigSummary(dir)!.configHash;

		expect(() =>
			rewriteWarehouseConfig(dir, 'analytics', configHash, {}, { sshTunnel: { action: 'remove' } }),
		).toThrow('SSH tunnels are not supported by bigquery');
	});

	it('adds catalogued fields and rejects existing custom fields', () => {
		const dir = createProject({
			naoConfig: ['databases:', '  - name: analytics', '    type: postgres', '    custom_option: old-value'],
		});
		const configHash = extractWarehouseConfigSummary(dir)!.configHash;

		const result = rewriteWarehouseConfig(dir, 'analytics', configHash, { schema_name: 'private' });

		expectFreshEnvVarName(result.envVarNames.schema_name, 'NAO_WAREHOUSE_ANALYTICS_SCHEMA_NAME');
		expect(result.yaml).toContain(`schema_name: \${{ env('${result.envVarNames.schema_name}') }}`);
		expect(result.yaml).not.toContain('private');
		expect(() => rewriteWarehouseConfig(dir, 'analytics', configHash, { custom_option: 'new-value' })).toThrow(
			'Warehouse field is not supported by postgres: custom_option',
		);
	});

	it('rejects edits to hidden provider fields whether or not they are configured', () => {
		const configuredDir = createProject({
			naoConfig: [
				'databases:',
				'  - name: analytics',
				'    type: redshift',
				'    auth_mode: password',
				'    sslmode: require',
			],
		});
		const configuredHash = extractWarehouseConfigSummary(configuredDir)!.configHash;

		for (const fieldName of ['auth_mode', 'sslmode']) {
			expect(() =>
				rewriteWarehouseConfig(configuredDir, 'analytics', configuredHash, { [fieldName]: 'value' }),
			).toThrow(`Warehouse field cannot be edited: ${fieldName}`);
		}

		const unconfiguredDir = createProject({
			naoConfig: ['databases:', '  - name: analytics', '    type: redshift'],
		});
		const unconfiguredHash = extractWarehouseConfigSummary(unconfiguredDir)!.configHash;
		expect(() =>
			rewriteWarehouseConfig(unconfiguredDir, 'analytics', unconfiguredHash, { auth_mode: 'password' }),
		).toThrow('Warehouse field cannot be edited: auth_mode');
	});

	it('edits configured Snowflake authentication fields but rejects adding another method', () => {
		const dir = createProject({
			naoConfig: ['databases:', '  - name: analytics', '    type: snowflake', '    password: old-secret'],
		});
		const configHash = extractWarehouseConfigSummary(dir)!.configHash;

		const result = rewriteWarehouseConfig(dir, 'analytics', configHash, { password: 'new-secret' });
		expect(result.yaml).toContain(`password: \${{ env('${result.envVarNames.password}') }}`);

		for (const fieldName of ['private_key', 'passphrase', 'token']) {
			expect(() => rewriteWarehouseConfig(dir, 'analytics', configHash, { [fieldName]: 'value' })).toThrow(
				`Warehouse authentication field cannot be added: ${fieldName}`,
			);
		}
	});

	it('rejects stale hashes, unknown fields, and non-editable fields', () => {
		const dir = createProject({
			naoConfig: ['databases:', '  - name: analytics', '    type: postgres', '    password: old-secret'],
		});
		const configHash = extractWarehouseConfigSummary(dir)!.configHash;

		expect(() => rewriteWarehouseConfig(dir, 'analytics', '0'.repeat(64), { password: 'secret' })).toThrow(
			'modified since it was read',
		);
		expect(() => rewriteWarehouseConfig(dir, 'analytics', configHash, { missing: 'secret' })).toThrow(
			'Warehouse field is not supported by postgres: missing',
		);
		for (const fieldName of ['name', 'type', 'templates']) {
			expect(() => rewriteWarehouseConfig(dir, 'analytics', configHash, { [fieldName]: 'value' })).toThrow(
				`Warehouse field cannot be edited: ${fieldName}`,
			);
		}
	});

	it('uses a fresh environment variable name instead of one the current config references', () => {
		const dir = createProject({
			naoConfig: [
				'databases:',
				'  - name: analytics',
				'    type: postgres',
				`    password: "\${{ env('NAO_WAREHOUSE_ANALYTICS_PASSWORD') }}"`,
			],
		});
		const configHash = extractWarehouseConfigSummary(dir)!.configHash;

		const result = rewriteWarehouseConfig(dir, 'analytics', configHash, { password: 'new-secret' });

		expectFreshEnvVarName(result.envVarNames.password, 'NAO_WAREHOUSE_ANALYTICS_PASSWORD');
		expect(result.envVarNames.password).not.toBe('NAO_WAREHOUSE_ANALYTICS_PASSWORD');
		expect(result.yaml).toContain(`env('${result.envVarNames.password}')`);
	});

	it('rejects connection names with colliding environment-variable prefixes', () => {
		const dir = createProject({
			naoConfig: [
				'databases:',
				'  - name: analytics-east',
				'    type: postgres',
				'    password: first',
				'  - name: analytics_east',
				'    type: postgres',
				'    password: second',
			],
		});
		const configHash = extractWarehouseConfigSummary(dir)!.configHash;

		expect(() => rewriteWarehouseConfig(dir, 'analytics-east', configHash, { password: 'secret' })).toThrow(
			'Warehouse connection name "analytics_east" conflicts with another connection.',
		);
	});
});

describe('extractRequiredEnvVars', () => {
	it('returns env vars declared in nao_config.yaml', () => {
		const dir = createProject({
			naoConfig: [
				'project_name: demo',
				'databases:',
				'  - name: warehouse',
				'    type: postgres',
				'    password: "{{ env(\'DB_PASSWORD\') }}"',
			],
		});

		expect(extractRequiredEnvVars(dir)).toEqual(['DB_PASSWORD']);
	});

	it('returns env vars declared in mcp.json', () => {
		const dir = createProject({
			mcpServers: {
				dbt: {
					command: 'npx',
					args: ['-y', '@example/dbt-mcp'],
					env: {
						DBT_TOKEN: '${DBT_TOKEN}',
					},
				},
			},
		});

		expect(extractRequiredEnvVars(dir)).toEqual(['DBT_TOKEN']);
	});

	it('deduplicates env vars across nao_config.yaml and mcp.json', () => {
		const dir = createProject({
			naoConfig: ['password: "{{ env(\'DB_PASSWORD\') }}"', ''],
			mcpServers: {
				warehouse: {
					command: 'npx',
					env: {
						DB_PASSWORD: '${DB_PASSWORD}',
						DBT_TOKEN: '${DBT_TOKEN}',
					},
				},
			},
		});

		expect(extractRequiredEnvVars(dir)).toEqual(['DB_PASSWORD', 'DBT_TOKEN']);
	});

	it('skips config files that cannot be read', () => {
		const dir = createProject({});
		fs.mkdirSync(path.join(dir, 'agent', 'mcps', 'mcp.json'), { recursive: true });

		expect(extractRequiredEnvVars(dir)).toEqual([]);
	});
});

describe('extractRequiredSyncEnvVars', () => {
	it('includes only active sync and rendered-template variables', () => {
		const dir = createProject({
			naoConfig: [
				'project_name: demo',
				'databases:',
				'  - name: warehouse',
				'    type: postgres',
				'    host: "{{ env(\'DB_HOST\') }}"',
				'    password: "{{ env(\'DB_PASSWORD\') }}"',
				'repos:',
				'  - name: app',
				'    url: "{{ env(\'REPO_URL\') }}"',
				'llm:',
				'  provider: anthropic',
				'  api_key: "{{ env(\'ANTHROPIC_API_KEY\') }}"',
				'slack:',
				'  bot_token: "{{ env(\'SLACK_BOT_TOKEN\') }}"',
			],
			mcpServers: { dbt: { env: { DBT_TOKEN: '${DBT_TOKEN}' } } },
		});
		fs.mkdirSync(path.join(dir, 'reports'));
		fs.writeFileSync(path.join(dir, 'reports', 'summary.md.j2'), "{{ env('TEMPLATE_VALUE') }}");

		expect(extractRequiredSyncEnvVars(dir)).toEqual(['DB_HOST', 'DB_PASSWORD', 'REPO_URL', 'TEMPLATE_VALUE']);
	});

	it('does not read nao_config.yaml through a symlink outside the project', () => {
		const outside = createTemporaryFolder('outside-nao-config-');
		const secret = 'host-file-secret';
		const outsideConfig = path.join(outside, 'nao_config.yaml');
		fs.writeFileSync(outsideConfig, `project_name: ${secret}\n`);
		const dir = createProject({});
		fs.symlinkSync(outsideConfig, path.join(dir, 'nao_config.yaml'));

		expect(() => extractRequiredSyncEnvVars(dir)).toThrow("'nao_config.yaml' resolves outside the project folder");
		try {
			extractRequiredSyncEnvVars(dir);
		} catch (error) {
			expect(error instanceof Error ? error.message : String(error)).not.toContain(secret);
		}
	});

	it('does not expose malformed YAML in its error', () => {
		const secret = 'host-file-secret';
		const dir = createProject({
			naoConfig: [`project_name: ${secret}`, 'databases: ['],
		});

		expect(() => extractRequiredSyncEnvVars(dir)).toThrow(
			'Cannot determine sync credentials because nao_config.yaml could not be parsed.',
		);
		try {
			extractRequiredSyncEnvVars(dir);
		} catch (error) {
			expect(error instanceof Error ? error.message : String(error)).not.toContain(secret);
		}
	});

	it('includes ambient provider credentials only when the active sync needs them', () => {
		const dir = createProject({
			naoConfig: [
				'project_name: demo',
				'databases:',
				'  - name: warehouse',
				'    type: athena',
				'    templates: [columns, ai_summary]',
				'    password: "{{ aws(\'warehouse/password\') }}"',
				'llm:',
				'  provider: vertex',
				'  service_account_json: "{{ env(\'VERTEX_GOOGLE_SERVICE_ACCOUNT_JSON\') }}"',
			],
		});

		expect(extractRequiredSyncEnvVars(dir)).toEqual(
			expect.arrayContaining([
				'AWS_ACCESS_KEY_ID',
				'AWS_SECRET_ACCESS_KEY',
				'AWS_SESSION_TOKEN',
				'GOOGLE_VERTEX_PROJECT',
				'VERTEX_GOOGLE_SERVICE_ACCOUNT_JSON',
			]),
		);
	});

	it.each([
		{ token: undefined, expected: ['MOTHERDUCK_TOKEN', 'motherduck_token'] },
		{ token: 'configured-token', expected: [] },
	])('includes ambient MotherDuck tokens only when token is omitted', ({ token, expected }) => {
		const dir = createProject({
			naoConfig: [
				'project_name: demo',
				'databases:',
				'  - name: analytics',
				'    type: motherduck',
				'    database: production',
				...(token ? [`    token: ${token}`] : []),
			],
		});

		expect(extractRequiredSyncEnvVars(dir)).toEqual(expected);
	});

	it('includes LLM credentials when a selected template override calls prompt', () => {
		const dir = createSelectedTemplateProject();
		const templateDirectory = path.join(dir, 'templates', 'databases');
		fs.mkdirSync(templateDirectory, { recursive: true });
		fs.writeFileSync(path.join(templateDirectory, 'columns.md.j2'), "{{ prompt('Summarize these columns') }}");

		expect(extractRequiredSyncEnvVars(dir)).toContain('ANTHROPIC_API_KEY');
	});

	it('rejects a selected template override that is a symbolic link', () => {
		const dir = createSelectedTemplateProject();
		const templateDirectory = path.join(dir, 'templates', 'databases');
		fs.mkdirSync(templateDirectory, { recursive: true });
		fs.symlinkSync('/dev/zero', path.join(templateDirectory, 'columns.md.j2'));

		expect(() => extractRequiredSyncEnvVars(dir)).toThrow('cannot contain symbolic links');
	});

	it('rejects symbolic links in a selected template override path', () => {
		const dir = createSelectedTemplateProject();
		const linkedDirectory = path.join(dir, 'linked-templates');
		fs.mkdirSync(path.join(linkedDirectory, 'databases'), { recursive: true });
		fs.writeFileSync(path.join(linkedDirectory, 'databases', 'columns.md.j2'), "{{ prompt('Summarize') }}");
		fs.symlinkSync(linkedDirectory, path.join(dir, 'templates'));

		expect(() => extractRequiredSyncEnvVars(dir)).toThrow('cannot contain symbolic links');
	});

	it('rejects an oversized selected template override', () => {
		const dir = createSelectedTemplateProject();
		const templateDirectory = path.join(dir, 'templates', 'databases');
		fs.mkdirSync(templateDirectory, { recursive: true });
		fs.writeFileSync(path.join(templateDirectory, 'columns.md.j2'), Buffer.alloc(1024 * 1024 + 1));

		expect(() => extractRequiredSyncEnvVars(dir)).toThrow('exceeds the 1 MB size limit');
	});
});

describe('resolveEnvReferences', () => {
	it.each([
		['leaves an aws reference to the CLI', "{{ aws('prod/git/token') }}", "{{ aws('prod/git/token') }}"],
		[
			'fills in a reference written with spaces',
			"https://{{ env( 'GIT_TOKEN' ) }}@git.example/repo.git",
			'https://abc@git.example/repo.git',
		],
		[
			'empties a reference to an unknown variable',
			"https://{{ env('MISSING_GIT_TOKEN') }}@git.example/repo.git",
			'https://@git.example/repo.git',
		],
	])('%s', (_name, url, expected) => {
		expect(resolveEnvReferences({ url }, { GIT_TOKEN: 'abc' })).toEqual({ url: expected });
	});
});

describe('extractConfiguredRepos', () => {
	it.each([
		{ change: 'an edit to', initial: 'file', initialRepos: ['old-docs'] },
		{ change: 'the creation of', initial: null, initialRepos: [] },
		{ change: 'a fix of a refused link at', initial: 'outside link', initialRepos: [] },
	])('picks up $change the file nao_config.yaml takes its repos from', ({ initial, initialRepos }) => {
		const dir = createProject({ naoConfig: ['project_name: demo', 'repos:', '  from_file: repos.yml'] });
		const reposPath = path.join(dir, 'repos.yml');
		if (initial === 'file') {
			fs.writeFileSync(reposPath, '- name: old-docs\n  local_path: ../docs\n');
		}
		if (initial === 'outside link') {
			const outside = path.join(dir, '..', 'outside-repos.yml');
			fs.writeFileSync(outside, '- name: outside-docs\n  local_path: ../docs\n');
			fs.symlinkSync(outside, reposPath);
		}
		expect(extractConfiguredRepos(dir).map((repo) => repo.name)).toEqual(initialRepos);

		fs.rmSync(reposPath, { force: true });
		fs.writeFileSync(reposPath, '- name: local-docs\n  local_path: ../docs\n');

		expect(extractConfiguredRepos(dir).map((repo) => repo.name)).toEqual(['local-docs']);
	});

	it('returns repos declared in nao_config.yaml with GitHub metadata', () => {
		const dir = createProject({
			naoConfig: [
				'project_name: demo',
				'repos:',
				'  - name: dbt-models',
				'    url: https://github.com/nao/dbt-models.git',
				'    branch: main',
				'  - name: local-docs',
				'    local_path: ../docs',
			],
		});

		expect(extractConfiguredRepos(dir)).toEqual([
			{
				branch: 'main',
				contextPath: 'repos/dbt-models',
				targets: [],
				localPath: null,
				name: 'dbt-models',
				provider: 'github',
				repoFullName: 'nao/dbt-models',
				url: 'https://github.com/nao/dbt-models.git',
			},
			{
				branch: null,
				contextPath: 'repos/local-docs',
				targets: [],
				localPath: '../docs',
				name: 'local-docs',
				provider: null,
				repoFullName: null,
				url: null,
			},
		]);
	});

	it.each([
		{ envVars: undefined, url: "https://x:{{ env('REPO_TOKEN') }}@github.com/nao/dbt-models.git" },
		{ envVars: { REPO_TOKEN: 'project-token' }, url: 'https://x:project-token@github.com/nao/dbt-models.git' },
	])('resolves env references in repo URLs only with project variables ($envVars)', ({ envVars, url }) => {
		process.env.REPO_TOKEN = 'server-token';
		const dir = createProject({
			naoConfig: [
				'project_name: demo',
				'repos:',
				'  - name: dbt-models',
				`    url: "https://x:{{ env('REPO_TOKEN') }}@github.com/nao/dbt-models.git"`,
			],
		});

		expect(extractConfiguredRepos(dir, envVars)[0]?.url).toBe(url);
	});

	it('keeps the targets nao sync accepts, normalized, and drops those that could leave their folder', () => {
		const targets = [
			{ source: './nao/tests/', target: 'tests/analytics/' },
			{ source: 'nao/tests', target: 'tests' },
			{ source: 'nao/tests', target: 'repos/analytics' },
			{ source: 'nao/tests', target: 'databases/analytics' },
			{ source: 'nao/tests', target: 'tests/../../etc' },
			{ source: 'nao/tests', target: '/tmp/tests' },
			{ source: '../secrets', target: 'tests/secrets' },
			{ source: 'nao\\tests', target: 'tests/windows' },
		];
		const dir = createProject({
			naoConfig: [
				'project_name: demo',
				'repos:',
				'  - name: analytics',
				'    url: https://github.com/nao/analytics.git',
				`    targets: ${JSON.stringify(targets)}`,
			],
		});

		expect(extractConfiguredRepos(dir)[0]?.targets).toEqual([{ source: 'nao/tests', target: 'tests/analytics' }]);
	});

	it('resolves env references in targets like nao sync does', () => {
		const dir = createProject({
			naoConfig: [
				'project_name: demo',
				'repos:',
				'  - name: analytics',
				'    url: https://github.com/nao/analytics.git',
				`    targets: [{ source: nao/tests, target: "tests/{{ env('TEAM') }}" }]`,
			],
		});

		expect(extractConfiguredRepos(dir, { TEAM: 'sales' })[0]?.targets).toEqual([
			{ source: 'nao/tests', target: 'tests/sales' },
		]);
	});

	it('returns repos declared in nao_config.yaml with GitLab metadata', () => {
		const dir = createProject({
			naoConfig: [
				'project_name: demo',
				'repos:',
				'  - name: dbt-models',
				'    url: https://gitlab.com/nao/dbt-models.git',
				'    branch: main',
			],
		});

		expect(extractConfiguredRepos(dir)).toEqual([
			{
				branch: 'main',
				contextPath: 'repos/dbt-models',
				targets: [],
				localPath: null,
				name: 'dbt-models',
				provider: 'gitlab',
				repoFullName: 'nao/dbt-models',
				url: 'https://gitlab.com/nao/dbt-models.git',
			},
		]);
	});

	it('leaves provider null when the repo url does not match a recognized host', () => {
		const dir = createProject({
			naoConfig: [
				'project_name: demo',
				'repos:',
				'  - name: dbt-models',
				'    url: https://bitbucket.org/nao/dbt-models.git',
			],
		});

		expect(extractConfiguredRepos(dir)).toEqual([
			{
				branch: null,
				contextPath: 'repos/dbt-models',
				targets: [],
				localPath: null,
				name: 'dbt-models',
				provider: null,
				repoFullName: null,
				url: 'https://bitbucket.org/nao/dbt-models.git',
			},
		]);
	});
});

describe('extractRulesFile', () => {
	const syncedRulesFile = 'repos/business_context/nao/RULES.md';

	it('returns the file rules_file names, such as one of a synced repository', () => {
		const dir = createProject({ naoConfig: ['project_name: demo', `rules_file: " ${syncedRulesFile} "`] });
		writeProjectFile(dir, syncedRulesFile);

		expect(extractRulesFile(dir)).toBe(syncedRulesFile);
		expect(extractContextPresence(dir)).toMatchObject({ rules: true, rulesFile: syncedRulesFile });
	});

	it.each([
		{ reason: 'is not synced yet', rulesFile: syncedRulesFile },
		{ reason: 'leads outside the project', rulesFile: '../RULES.md' },
		{ reason: 'is a dotfile', rulesFile: '.env' },
		{ reason: 'is a folder', rulesFile: 'docs' },
	])('falls back to RULES.md when the configured file $reason', ({ rulesFile }) => {
		const dir = createProject({ naoConfig: ['project_name: demo', `rules_file: ${rulesFile}`] });
		writeProjectFile(dir, '.env');
		writeProjectFile(dir, 'docs/glossary.md');

		expect(extractRulesFile(dir)).toBe('RULES.md');
	});

	it('picks up the configured file once its repository is synced', () => {
		const dir = createProject({ naoConfig: ['project_name: demo', `rules_file: ${syncedRulesFile}`] });
		expect(extractRulesFile(dir)).toBe('RULES.md');

		writeProjectFile(dir, syncedRulesFile);

		expect(extractRulesFile(dir)).toBe(syncedRulesFile);
	});
});

function expectFreshEnvVarName(name: string, baseName: string): void {
	expect(name).toMatch(new RegExp(`^${baseName}_[A-F0-9]{16}$`));
}

function writeProjectFile(dir: string, file: string) {
	fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
	fs.writeFileSync(path.join(dir, file), 'content\n');
}

function createProject({ naoConfig, mcpServers }: { naoConfig?: string[]; mcpServers?: Record<string, unknown> }) {
	const dir = createTemporaryFolder('nao-config-');
	if (naoConfig) {
		fs.writeFileSync(path.join(dir, 'nao_config.yaml'), naoConfig.join('\n'));
	}
	if (mcpServers) {
		const mcpDir = path.join(dir, 'agent', 'mcps');
		fs.mkdirSync(mcpDir, { recursive: true });
		fs.writeFileSync(path.join(mcpDir, 'mcp.json'), JSON.stringify({ mcpServers }));
	}
	return dir;
}

function createSelectedTemplateProject(): string {
	return createProject({
		naoConfig: [
			'project_name: demo',
			'databases:',
			'  - name: warehouse',
			'    type: duckdb',
			'    templates: [columns]',
			'llm:',
			'  provider: anthropic',
			'  api_key: "{{ env(\'ANTHROPIC_API_KEY\') }}"',
		],
	});
}
