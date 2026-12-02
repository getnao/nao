import { requestWarehouseCredentials } from '@nao/shared/tools';
import { describe, expect, it } from 'vitest';

import { warehouseProvisioningInputSchema } from '../../src/types/onboarding/warehouse-provisioning';
import { warehouseConnectionCredentialsUpdateSchema, warehouseCredentialsSchema } from '../../src/types/warehouse';

describe('warehouse credentials schema', () => {
	it.each([...requestWarehouseCredentials.PROVIDERS])('accepts the %s credentials envelope', (provider) => {
		expect(
			warehouseCredentialsSchema.parse({
				provider,
				credentials: {},
			}),
		).toEqual({
			provider,
			credentials: {},
		});
	});

	it('requires a supported provider and credentials object', () => {
		expect(
			warehouseCredentialsSchema.safeParse({
				provider: 'unsupported',
				credentials: {},
			}).success,
		).toBe(false);

		expect(
			warehouseCredentialsSchema.safeParse({
				provider: 'postgres',
			}).success,
		).toBe(false);
	});

	it('derives the connection name instead of accepting one from the user', () => {
		expect(
			warehouseProvisioningInputSchema.safeParse({
				provider: 'postgres',
				credentials: {},
				onboardingChatId: '0f8fad5b-d9cb-469f-a165-70867728950e',
			}).success,
		).toBe(true);
	});

	it('accepts optional authentication and SSH tunnel operations', () => {
		const input = {
			connectionName: 'analytics',
			configHash: 'a'.repeat(64),
			values: {},
		};

		expect(warehouseConnectionCredentialsUpdateSchema.parse(input)).toEqual(input);
		expect(
			warehouseConnectionCredentialsUpdateSchema.parse({
				...input,
				removeFields: ['schema_name'],
				sshTunnel: {
					action: 'update',
					values: {},
					removeFields: ['sshPrivateKeyPassphrase'],
				},
			}),
		).toMatchObject({
			removeFields: ['schema_name'],
			sshTunnel: { action: 'update', removeFields: ['sshPrivateKeyPassphrase'] },
		});
		expect(
			warehouseConnectionCredentialsUpdateSchema.parse({
				...input,
				sshTunnel: {
					action: 'update',
					values: {
						sshHost: 'bastion.example.com',
						sshPort: 22,
						sshUsername: 'nao',
						sshPrivateKey: 'private-key',
						sshPrivateKeyPassphrase: 'passphrase',
						sshHostKey: 'bastion.example.com ssh-ed25519 public-key',
					},
				},
			}),
		).toMatchObject({ sshTunnel: { action: 'update' } });
	});

	it.each([
		{ authenticationMethod: 'unsupported' },
		{ values: { schema_name: 'private' }, removeFields: ['schema_name'] },
		{ sshTunnel: { action: 'update', values: {} } },
		{ sshTunnel: { action: 'update', values: { sshPort: 0 } } },
		{
			sshTunnel: {
				action: 'update',
				values: { sshPrivateKeyPassphrase: 'new-passphrase' },
				removeFields: ['sshPrivateKeyPassphrase'],
			},
		},
	])('rejects an invalid credential update operation: %o', (operation) => {
		expect(
			warehouseConnectionCredentialsUpdateSchema.safeParse({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: {},
				...operation,
			}).success,
		).toBe(false);
	});
});
