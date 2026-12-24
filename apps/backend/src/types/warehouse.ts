import { requestWarehouseCredentials } from '@nao/shared/tools';
import type { SnowflakeAuthMode } from '@nao/shared/warehouse-credentials';
import { SNOWFLAKE_AUTH_MODES } from '@nao/shared/warehouse-credentials';
import { z } from 'zod/v4';

export const warehouseProviderSchema = z.enum(requestWarehouseCredentials.PROVIDERS);

export const warehouseConnectionCredentialsSchema = z.record(z.string(), z.unknown());

export const warehouseAuthenticationMethodSchema = z.enum(
	SNOWFLAKE_AUTH_MODES.map((method) => method.value) as [SnowflakeAuthMode, ...SnowflakeAuthMode[]],
);

const warehouseSshTunnelValuesSchema = z.object({
	sshHost: z.string().min(1).optional(),
	sshPort: z.number().int().min(1).max(65_535).optional(),
	sshUsername: z.string().min(1).optional(),
	sshPrivateKey: z.string().min(1).optional(),
	sshPrivateKeyPassphrase: z.string().min(1).optional(),
	sshHostKey: z.string().min(1).optional(),
});

export const warehouseSshTunnelOperationSchema = z.discriminatedUnion('action', [
	z.object({ action: z.literal('remove') }),
	z
		.object({
			action: z.literal('update'),
			values: warehouseSshTunnelValuesSchema,
			removeFields: z.array(z.literal('sshPrivateKeyPassphrase')).max(1).optional(),
		})
		.refine(
			({ values, removeFields }) =>
				Object.values(values).some((value) => value !== undefined) || (removeFields?.length ?? 0) > 0,
			{ message: 'At least one SSH tunnel update is required.' },
		)
		.refine(({ values, removeFields }) => !removeFields?.some((fieldName) => values[fieldName] !== undefined), {
			message: 'An SSH tunnel field cannot be updated and removed together.',
		}),
]);

export const warehouseConnectionCredentialsUpdateSchema = z
	.object({
		connectionName: z.string().trim().min(1).max(200),
		configHash: z.string().regex(/^[a-f0-9]{64}$/),
		values: z.record(z.string(), z.string().min(1)),
		authenticationMethod: warehouseAuthenticationMethodSchema.optional(),
		sshTunnel: warehouseSshTunnelOperationSchema.optional(),
		removeFields: z.array(z.string().min(1)).min(1).max(50).optional(),
	})
	.refine(({ values, removeFields }) => !removeFields?.some((fieldName) => Object.hasOwn(values, fieldName)), {
		message: 'A warehouse field cannot be updated and removed together.',
	});

export const warehouseCredentialsSchema = z.object({
	provider: warehouseProviderSchema,
	credentials: warehouseConnectionCredentialsSchema,
});

export type WarehouseProvider = z.infer<typeof warehouseProviderSchema>;
export type WarehouseConnectionCredentials = z.infer<typeof warehouseConnectionCredentialsSchema>;
export type WarehouseConnectionCredentialsUpdate = z.infer<typeof warehouseConnectionCredentialsUpdateSchema>;
export type ProjectWarehouseCredentials = z.infer<typeof warehouseCredentialsSchema>;
