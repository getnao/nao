import z from 'zod/v3';

import { WAREHOUSE_PROVIDER_LABELS, WAREHOUSE_PROVIDERS, type WarehouseProvider } from '../../warehouse-credentials';

export { WAREHOUSE_PROVIDER_LABELS };

export type Provider = WarehouseProvider;

export const WAREHOUSE_PROVIDER_ALIASES: Partial<Record<Provider, readonly string[]>> = {
	athena: ['Athena'],
	fabric: ['Fabric'],
	mssql: ['MSSQL', 'SQL Server'],
	postgres: ['PostgreSQL'],
	redshift: ['Redshift'],
};

export const PROVIDERS = WAREHOUSE_PROVIDERS;

export const ProviderSchema = z.enum(PROVIDERS);

export const InputSchema = z.object({
	provider: ProviderSchema.describe('The lowercase identifier of the warehouse provider selected by the user.'),
});

export const OutputSchema = InputSchema.extend({
	_version: z.literal('1').optional(),
	status: z.literal('credentials-required'),
});

export type Input = z.infer<typeof InputSchema>;
export type Output = z.infer<typeof OutputSchema>;
