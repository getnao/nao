import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import { getTableColumns, is, Table } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import * as sqliteSchema from '../../src/db/sqlite-schema';
import { __reloadEnvForTesting } from '../../src/env';
import * as encryptedColumnQueries from '../../src/queries/encrypted-column.queries';
import {
	deleteSigningKeys,
	ENCRYPTED_COLUMNS,
	reencryptStoredSecrets,
} from '../../src/services/secret-rotation.service';
import { decryptSecret, encryptSecret } from '../../src/utils/encryption';
import { restoreProcessEnvAfterEach } from '../helpers/process-env-snapshot';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const OLD = 'old-secret-old-secret-old-secret';
const NEW = 'new-secret-new-secret-new-secret';
const NEW_KEY = { keys: new Map([[2, NEW]]), currentVersion: 2 };
const UPDATED_AT = new Date('2026-01-01T00:00:00Z');

describe('secret rotation', () => {
	restoreProcessEnvAfterEach({ afterRestore: __reloadEnvForTesting });

	beforeEach(async () => {
		useSecrets(OLD);
		await db.delete(s.user);
		await db.delete(s.organization);
		await db.delete(s.jwks);
		await db.insert(s.user).values({ id: 'user', name: 'User', email: 'user@example.com' });
		await db.insert(s.organization).values({ id: 'org', name: 'Org', slug: 'org' });
		await db.insert(s.project).values({ id: 'project', name: 'Project', type: 'local', path: '/p', orgId: 'org' });
		await db.insert(s.sandboxSecret).values({
			userId: 'user',
			projectId: 'project',
			name: 'TOKEN',
			encryptedValue: encryptSecret('sandbox'),
			updatedAt: UPDATED_AT,
		});
		await db.insert(s.ssoProvider).values({
			providerId: 'okta',
			issuer: 'https://okta.test',
			domain: 'okta.test',
			organizationId: 'org',
			oidcConfig: 'oidc',
		});
		await db.insert(s.twoFactor).values({
			userId: 'user',
			secret: await symmetricEncrypt({ key: OLD, data: 'totp' }),
			backupCodes: await symmetricEncrypt({ key: OLD, data: 'codes' }),
		});
		await db.insert(s.jwks).values({
			publicKey: '{}',
			privateKey: JSON.stringify(await symmetricEncrypt({ key: OLD, data: 'signing-key' })),
			createdAt: new Date(),
		});
	});

	it('leaves everything readable without the previous secret', async () => {
		useSecrets(OLD, `2:${NEW},1:${OLD}`);

		expect(await reencryptStoredSecrets()).toEqual({ reencrypted: 5, unreadable: {} });

		useSecrets(NEW, `2:${NEW}`);
		const [sandboxSecret] = await db.select().from(s.sandboxSecret);
		const [ssoProvider] = await db.select().from(s.ssoProvider);
		const [twoFactor] = await db.select().from(s.twoFactor);
		const [signingKey] = await db.select().from(s.jwks);
		expect(decryptSecret(sandboxSecret.encryptedValue)).toBe('sandbox');
		expect(sandboxSecret.updatedAt).toEqual(UPDATED_AT);
		expect(ssoProvider.oidcConfig).toBe('oidc');
		expect(await symmetricDecrypt({ key: NEW_KEY, data: twoFactor.secret })).toBe('totp');
		expect(await symmetricDecrypt({ key: NEW_KEY, data: twoFactor.backupCodes })).toBe('codes');
		expect(await symmetricDecrypt({ key: NEW_KEY, data: JSON.parse(signingKey.privateKey) })).toBe('signing-key');
	});

	it('reports what no secret can read and leaves it untouched', async () => {
		await db.update(s.sandboxSecret).set({ encryptedValue: 'not.a.ciphertext' });
		useSecrets(OLD, `2:${NEW},1:${OLD}`);

		expect(await reencryptStoredSecrets()).toEqual({
			reencrypted: 4,
			unreadable: { 'sandbox_secret.encryptedValue': 1 },
		});
		expect((await db.select().from(s.sandboxSecret))[0].encryptedValue).toBe('not.a.ciphertext');
	});

	it('does not overwrite a value saved while it runs', async () => {
		useSecrets(OLD, `2:${NEW},1:${OLD}`);
		const listCiphertexts = encryptedColumnQueries.listCiphertexts;
		const spy = vi.spyOn(encryptedColumnQueries, 'listCiphertexts').mockImplementation(async (column) => {
			const ciphertexts = await listCiphertexts(column);
			if (column.table === s.sandboxSecret) {
				await db.update(s.sandboxSecret).set({ encryptedValue: encryptSecret('saved meanwhile') });
			}
			return ciphertexts;
		});

		await reencryptStoredSecrets().finally(() => spy.mockRestore());

		const [sandboxSecret] = await db.select().from(s.sandboxSecret);
		expect(decryptSecret(sandboxSecret.encryptedValue)).toBe('saved meanwhile');
	});

	it('refuses to run before the secret is versioned', async () => {
		await expect(reencryptStoredSecrets()).rejects.toThrow('BETTER_AUTH_SECRETS');
	});

	it('drops the signing keys', async () => {
		await deleteSigningKeys();

		expect(await db.select().from(s.jwks)).toEqual([]);
	});

	it('covers every column the schema declares as encrypted', () => {
		const covered = ENCRYPTED_COLUMNS.map(({ table, field }) => getTableColumns(table)[field]);
		const declared = Object.values(sqliteSchema)
			.filter((value): value is Table => is(value, Table))
			.flatMap((table) => Object.values(getTableColumns(table)))
			.filter((column) => column.columnType === 'SQLiteCustomColumn' || column.name.startsWith('encrypted_'));

		expect(declared.length).toBeGreaterThan(0);
		expect(covered).toEqual(expect.arrayContaining(declared));
	});
});

function useSecrets(secret: string, versionedSecrets = ''): void {
	process.env.BETTER_AUTH_SECRET = secret;
	process.env.BETTER_AUTH_SECRETS = versionedSecrets;
	__reloadEnvForTesting();
}
