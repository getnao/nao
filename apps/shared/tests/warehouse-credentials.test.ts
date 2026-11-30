import { describe, expect, it } from 'vitest';

import {
	getWarehouseCredentialField,
	getWarehouseCredentialLabel,
	getWarehouseIdentifierField,
	isWarehouseProvider,
	WAREHOUSE_PROVIDER_CATALOG,
	WAREHOUSE_PROVIDERS,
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
});
