import '../../src/env';

import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { env } from '../../src/env';
import { getLoginTokens, getRefreshToken } from '../../src/queries/account.queries';
import { forgetUnusedAccountTokens, protectAccountTokens } from '../../src/services/account-token-storage.service';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const TOKENS = { accessToken: 'plain-access', refreshToken: 'plain-refresh', idToken: 'plain-id' };

describe('sign-in tokens', () => {
	const originalEnv = { ...env };

	beforeEach(async () => {
		Object.assign(env, {
			NAO_ENCRYPTION_KMS_KEY_RING: undefined,
			NAO_ENCRYPTION_KEY: 'master-key-'.padEnd(40, 'k'),
		});
		await db.delete(s.account);
		await db.delete(s.user);
	});

	afterAll(() => {
		Object.assign(env, originalEnv);
		db.$client.close();
	});

	it('are encrypted when an account is created and at each new sign-in, and nao still reads them', async () => {
		const { userId, accountId } = await signUpWith('microsoft');
		expect(await readStoredAccounts()).not.toMatch(/plain-/);
		expect(await getLoginTokens(userId, 'microsoft')).toMatchObject({
			accessToken: 'plain-access',
			idToken: 'plain-id',
		});

		const { internalAdapter } = await createAuth().$context;
		await internalAdapter.updateAccount(accountId, { refreshToken: 'plain-newer' });

		expect(await readStoredAccounts()).not.toMatch(/plain-/);
		expect(await getRefreshToken(userId, 'microsoft')).toBe('plain-newer');
	});

	it.each(['google', 'github', 'gitlab'])(
		'are not kept for %s, which nao only needs to sign in',
		async (provider) => {
			const { userId } = await signUpWith(provider);

			expect(await getLoginTokens(userId, provider)).toMatchObject({ accessToken: null, idToken: null });
			expect(await getRefreshToken(userId, provider)).toBeNull();
		},
	);

	it('stored before are forgotten only for the providers nao does not use again', async () => {
		await signUpWith('google');
		await signUpWith('microsoft');
		db.$client.exec("update account set access_token = 'plain-' || provider_id");

		await forgetUnusedAccountTokens();

		const stored = await readStoredAccounts();
		expect(stored).not.toContain('plain-google');
		expect(stored).toContain('plain-microsoft');
	});
});

function createAuth() {
	return betterAuth({
		secret: 'test-secret-at-least-thirty-two-characters',
		baseURL: 'http://localhost:5005',
		database: protectAccountTokens(drizzleAdapter(db, { provider: 'sqlite', schema: s })),
	});
}

async function signUpWith(providerId: string): Promise<{ userId: string; accountId: string }> {
	const { internalAdapter } = await createAuth().$context;
	const { user, account } = await internalAdapter.createOAuthUser(
		{ name: 'Ada', email: `${providerId}@example.com`, emailVerified: true },
		{ providerId, accountId: `${providerId}-1`, ...TOKENS },
	);
	return { userId: user.id, accountId: account.id };
}

async function readStoredAccounts(): Promise<string> {
	return JSON.stringify(await db.select().from(s.account));
}
