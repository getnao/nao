import { describe, expect, it } from 'vitest';

import {
	getWarehouseCredentialField,
	getWarehouseCredentialLabel,
	getWarehouseIdentifierField,
	isSnowflakeAuthenticationFieldRequired,
	isWarehouseDataScopeField,
	isWarehouseProvider,
	SNOWFLAKE_AUTH_MODES,
	WAREHOUSE_AUTHENTICATION_METHODS,
	WAREHOUSE_PROVIDER_CATALOG,
	WAREHOUSE_PROVIDERS,
	WAREHOUSE_SSH_TUNNEL_FIELDS,
	WAREHOUSE_SSH_TUNNEL_PROVIDERS,
} from '../src/warehouse-credentials';

describe('warehouse provider catalogue', () => {
	it('defines unique YAML fields for every provider', () => {
		for (const provider of WAREHOUSE_PROVIDERS) {
			const fields = WAREHOUSE_PROVIDER_CATALOG[provider].fields;
			expect(fields.length).toBeGreaterThan(0);
			expect(new Set(fields.map((field) => field.yamlKey)).size).toBe(fields.length);
		}
	});

	it('looks up field metadata and validation labels', () => {
		expect(getWarehouseCredentialField('bigquery', 'credentials_json')).toMatchObject({
			label: 'Service Account JSON',
			input: 'json',
			required: true,
			secret: true,
		});
		expect(getWarehouseCredentialField('snowflake', 'private_key')).toMatchObject({
			authenticationMethod: 'private_key',
		});
		expect(getWarehouseCredentialLabel('postgres', 'credentials.password')).toBe('Password');
		expect(getWarehouseCredentialLabel('postgres', 'credentials.unknown_field')).toBe('unknown field');
		expect(getWarehouseIdentifierField('bigquery')).toBe('project_id');
		expect(getWarehouseIdentifierField('databricks')).toBe('catalog');
		expect(getWarehouseIdentifierField('postgres')).toBe('database');
		expect(isWarehouseProvider('postgres')).toBe(true);
		expect(isWarehouseProvider('unknown')).toBe(false);
	});

	it('identifies fields that control the synchronized data scope', () => {
		expect(isWarehouseDataScopeField('bigquery', 'project_id')).toBe(true);
		expect(isWarehouseDataScopeField('bigquery', 'dataset_id')).toBe(true);
		expect(isWarehouseDataScopeField('postgres', 'database')).toBe(true);
		expect(isWarehouseDataScopeField('postgres', 'schema_name')).toBe(true);
		expect(isWarehouseDataScopeField('databricks', 'catalog')).toBe(true);
		expect(isWarehouseDataScopeField('postgres', 'host')).toBe(false);
		expect(isWarehouseDataScopeField('bigquery', 'credentials_json')).toBe(false);
		expect(isWarehouseDataScopeField('bigquery', 'schema_name')).toBe(false);
	});

	it('describes reusable authentication and SSH tunnel capabilities', () => {
		expect(WAREHOUSE_AUTHENTICATION_METHODS.snowflake).toBe(SNOWFLAKE_AUTH_MODES);
		expect(SNOWFLAKE_AUTH_MODES.map((method) => method.value)).toEqual([
			'password',
			'private_key',
			'programmatic_access_token',
		]);
		expect(isSnowflakeAuthenticationFieldRequired('private_key', 'private_key')).toBe(true);
		expect(isSnowflakeAuthenticationFieldRequired('private_key', 'passphrase')).toBe(false);
		expect([...WAREHOUSE_SSH_TUNNEL_PROVIDERS]).toEqual(['mssql', 'mysql', 'postgres', 'redshift']);
		expect(WAREHOUSE_SSH_TUNNEL_FIELDS.map((field) => field.yamlKey)).toEqual([
			'ssh_host',
			'ssh_port',
			'ssh_username',
			'ssh_private_key_passphrase',
			'ssh_private_key',
			'ssh_host_key',
		]);
		expect(WAREHOUSE_SSH_TUNNEL_FIELDS.find((field) => field.yamlKey === 'ssh_private_key')).toMatchObject({
			required: true,
			secret: true,
		});
	});
});
