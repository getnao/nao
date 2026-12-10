import {
	isWarehouseProvider,
	WAREHOUSE_PROVIDER_CATALOG,
	WAREHOUSE_PROVIDER_LABELS,
} from '@nao/shared/warehouse-credentials';
import type {
	WarehouseCredentialFieldDefinition,
	WarehouseCredentialFormKey,
	WarehouseProvider,
	WarehouseProviderDefinition,
} from '@nao/shared/warehouse-credentials';

export type SqlProvider = WarehouseProvider;
export type WarehouseCredentialField = WarehouseCredentialFormKey;

export { WAREHOUSE_PROVIDER_LABELS };

export const SQL_PROVIDER_SETTINGS: Record<SqlProvider, WarehouseProviderDefinition> = WAREHOUSE_PROVIDER_CATALOG;

export function isSqlProvider(provider: WarehouseProvider): provider is SqlProvider {
	return isWarehouseProvider(provider);
}

export function providerHasField(provider: SqlProvider, field: WarehouseCredentialField): boolean {
	const definition: WarehouseProviderDefinition = WAREHOUSE_PROVIDER_CATALOG[provider];
	return definition.fields.some(
		(candidate) =>
			candidate.formKey === field && candidate.onboarding !== 'custom' && candidate.onboarding !== 'hidden',
	);
}

export function getDatabaseFieldDefinition(provider: SqlProvider): WarehouseCredentialFieldDefinition | undefined {
	const definition: WarehouseProviderDefinition = WAREHOUSE_PROVIDER_CATALOG[provider];
	return definition.fields.find((field) => field.formKey === 'database');
}
