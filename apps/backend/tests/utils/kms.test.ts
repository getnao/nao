import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('google-auth-library', () => ({
	GoogleAuth: class {
		getAccessToken = async () => 'google-token';
	},
}));

import { env } from '../../src/env';
import { decryptWithKms, encryptWithKms } from '../../src/utils/kms';
import { createFakeKms, FAKE_KMS_KEY_RING } from '../helpers/fake-kms';

describe('Cloud KMS', () => {
	const originalEnv = { ...env };
	let kms: ReturnType<typeof createFakeKms>;

	beforeEach(() => {
		kms = createFakeKms();
		vi.stubGlobal('fetch', kms.fetch);
		env.NAO_ENCRYPTION_KMS_KEY_RING = FAKE_KMS_KEY_RING;
	});

	afterAll(() => {
		vi.unstubAllGlobals();
		Object.assign(env, originalEnv);
	});

	it('creates a key the first time it is needed, once', async () => {
		await encryptWithKms('user-1', 'first', 'user:1');
		const encrypted = await encryptWithKms('user-1', 'second', 'user:1');

		expect(await decryptWithKms('user-1', encrypted, 'user:1')).toBe('second');
		expect(kms.fetch.mock.calls.filter(([url]) => url.includes('cryptoKeyId='))).toHaveLength(1);
	});

	it('uses the key another server just created', async () => {
		const encrypted = await Promise.all(['a', 'b', 'c'].map((value) => encryptWithKms('user-1', value, 'user:1')));

		expect(await Promise.all(encrypted.map((value) => decryptWithKms('user-1', value, 'user:1')))).toEqual([
			'a',
			'b',
			'c',
		]);
	});

	it('encrypts more than Cloud KMS takes at once, and notices a missing part', async () => {
		const long = 'é'.repeat(100_000);
		const encrypted = await encryptWithKms('user-1', long, 'user:1');

		expect(await decryptWithKms('user-1', encrypted, 'user:1')).toBe(long);
		const truncated = encrypted.split('.').slice(0, -1).join('.');
		await expect(decryptWithKms('user-1', truncated, 'user:1')).rejects.toThrow('Cloud KMS answered 400');
	});

	it('tries again when Cloud KMS is briefly unavailable', async () => {
		const encrypted = await encryptWithKms('user-1', 'secret', 'user:1');
		kms.fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));

		expect(await decryptWithKms('user-1', encrypted, 'user:1')).toBe('secret');
	});

	it('reports a refusal without repeating what Cloud KMS answered', async () => {
		kms.fetch.mockResolvedValue(new Response('denied for nao@acme.iam', { status: 403 }));

		await expect(encryptWithKms('user-1', 'secret', 'user:1')).rejects.toThrow(
			/^Cloud KMS answered 403 to encrypt\.$/,
		);
	});

	it('refuses a name that would reach something else than a key', async () => {
		await expect(encryptWithKms('../other', 'secret', 'user:1')).rejects.toThrow('cannot be used');
		expect(kms.fetch).not.toHaveBeenCalled();
	});
});
