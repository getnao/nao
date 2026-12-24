import { requestWarehouseCredentials } from '@nao/shared/tools';
import { describe, expect, it } from 'vitest';

import {
	confluenceContextSourceSchema,
	warehouseContextSourcesInputSchema,
	warehouseProvisioningInputSchema,
} from '../../src/types/onboarding/warehouse-provisioning';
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

	it('accepts selected schemas or tables and rejects an empty selection', () => {
		expect(
			warehouseProvisioningInputSchema.parse({
				provider: 'postgres',
				credentials: {},
				onboardingChatId: '0f8fad5b-d9cb-469f-a165-70867728950e',
				tableSelection: {
					mode: 'selected',
					tables: [{ schema: 'public', table: 'orders' }],
				},
			}).tableSelection,
		).toEqual({
			mode: 'selected',
			tables: [{ schema: 'public', table: 'orders' }],
		});
		expect(
			warehouseProvisioningInputSchema.parse({
				provider: 'postgres',
				credentials: {},
				onboardingChatId: '0f8fad5b-d9cb-469f-a165-70867728950e',
				tableSelection: {
					mode: 'selected',
					schemas: ['analytics'],
					tables: [],
				},
			}).tableSelection,
		).toEqual({
			mode: 'selected',
			schemas: ['analytics'],
			tables: [],
		});
		expect(
			warehouseProvisioningInputSchema.safeParse({
				provider: 'postgres',
				credentials: {},
				onboardingChatId: '0f8fad5b-d9cb-469f-a165-70867728950e',
				tableSelection: { mode: 'selected', schemas: [], tables: [] },
			}).success,
		).toBe(false);
	});

	it('accepts optional documentation context and rejects missing pages', () => {
		expect(
			warehouseContextSourcesInputSchema.parse({
				jobId: '11111111-1111-4111-8111-111111111111',
			}),
		).toEqual({
			jobId: '11111111-1111-4111-8111-111111111111',
			businessContext: {},
			contextSources: {},
		});

		expect(
			warehouseContextSourcesInputSchema.parse({
				jobId: '11111111-1111-4111-8111-111111111111',
				contextSources: {
					notion: {
						apiKey: '  secret  ',
						pages: ['https://notion.so/page'],
					},
					confluence: {
						baseUrl: 'https://acme.atlassian.net/wiki',
						email: 'person@acme.com',
						apiToken: 'secret',
						pages: ['123'],
					},
					github: {
						repoFullName: 'acme/analytics',
						branch: 'main',
						accessToken: 'github_pat_project-token',
					},
				},
			}).contextSources,
		).toEqual({
			notion: {
				apiKey: 'secret',
				pages: ['https://notion.so/page'],
			},
			confluence: {
				baseUrl: 'https://acme.atlassian.net/wiki',
				email: 'person@acme.com',
				apiToken: 'secret',
				pages: ['123'],
			},
			github: {
				repoFullName: 'acme/analytics',
				branch: 'main',
				accessToken: 'github_pat_project-token',
			},
		});

		for (const contextSources of [
			{ notion: { apiKey: 'secret', pages: [] } },
			{
				github: {
					repoFullName: 'https://github.com/acme/analytics',
					branch: 'main',
					accessToken: 'github_pat_project-token',
				},
			},
			{
				github: {
					repoFullName: 'acme/analytics',
					branch: 'main',
					accessToken: 'ghp_classic-token',
				},
			},
		]) {
			expect(
				warehouseContextSourcesInputSchema.safeParse({
					jobId: '11111111-1111-4111-8111-111111111111',
					contextSources,
				}).success,
			).toBe(false);
		}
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

	it('keeps the Confluence site URL as it was parsed, without a trailing slash', () => {
		expect(parseConfluenceSite('https://acme.atlassian.net/wiki/')).toMatchObject({
			success: true,
			data: { baseUrl: 'https://acme.atlassian.net/wiki' },
		});
	});

	it.each([
		['a backslash that hides another host', 'https://acme.atlassian.net\\@10.0.0.5:8443/wiki'],
		['credentials before the host', 'https://user:secret@acme.atlassian.net/wiki'],
		['a port', 'https://acme.atlassian.net:8443/wiki'],
		['a query string', 'https://acme.atlassian.net/wiki?next=1'],
		['a fragment', 'https://acme.atlassian.net/wiki#page'],
		['plain http', 'http://acme.atlassian.net/wiki'],
		['another host', 'https://atlassian.net.example.com/wiki'],
	])('refuses a Confluence site URL with %s', (_reason, baseUrl) => {
		expect(parseConfluenceSite(baseUrl).success).toBe(false);
	});
});

function parseConfluenceSite(baseUrl: string) {
	return confluenceContextSourceSchema.safeParse({
		baseUrl,
		email: 'person@acme.com',
		apiToken: 'secret',
		pages: ['123'],
	});
}
