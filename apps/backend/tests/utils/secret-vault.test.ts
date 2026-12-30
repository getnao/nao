import '../../src/env';

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger', () => import('../helpers/logger-mock'));
vi.mock('google-auth-library', () => ({
	GoogleAuth: class {
		getAccessToken = async () => 'google-token';
	},
}));

import { env } from '../../src/env';
import type { StoredSecret } from '../../src/types/stored-secret';
import { encryptSecret } from '../../src/utils/encryption';
import {
	isSealed,
	openCredential,
	openFields,
	openSecret,
	openSecrets,
	sealCredential,
	sealFields,
	sealSecret,
	sealSecrets,
} from '../../src/utils/secret-vault';
import { createFakeKms, FAKE_KMS_KEY_RING } from '../helpers/fake-kms';

const FIRST_KEY = 'first-master-key-'.padEnd(40, 'a');
const SECOND_KEY = 'second-master-key-'.padEnd(40, 'b');
const ALICE = { projectId: 'project-alice' };
const BOB = { projectId: 'project-bob' };
const plain = (value: string) => value as unknown as StoredSecret;

describe('secret vault', () => {
	const originalEnv = { ...env };

	beforeEach(() => {
		useMasterKeys(FIRST_KEY);
	});

	afterAll(() => {
		vi.unstubAllGlobals();
		Object.assign(env, originalEnv);
	});

	it('stores nothing readable, and gives the secret back to its owner', async () => {
		const sealed = await sealSecret(ALICE, 'sk-secret');

		expect(String(sealed)).not.toContain('sk-secret');
		expect(isSealed(sealed)).toBe(true);
		expect(await openSecret(ALICE, sealed)).toBe('sk-secret');
	});

	it('does not open a secret copied to another project', async () => {
		const sealed = await sealSecret(ALICE, 'sk-secret');
		await sealSecret(BOB, 'sk-other');

		await expect(openSecret(BOB, sealed)).rejects.toThrow();
	});

	it('encrypts only the given fields and leaves missing ones out', async () => {
		const settings: { token: string; model: string; optional?: string } = { token: 'xoxb', model: 'gpt' };
		const sealed = await sealFields(ALICE, settings, ['token', 'optional']);

		expect(sealed).toEqual({ token: expect.stringMatching(/^nao-sealed:local:v1:/), model: 'gpt' });
		expect(await openFields(ALICE, sealed, ['token', 'optional'])).toEqual(settings);
	});

	it('reads what was stored before a master key was set', async () => {
		expect(await openSecret(ALICE, plain('sk-old'))).toBe('sk-old');
		expect(await openCredential(ALICE, encryptSecret('old-password'))).toBe('old-password');
	});

	it('never stores credentials in plain text without a master key', async () => {
		useMasterKeys();

		expect(await sealSecret(ALICE, 'sk-secret')).toBe('sk-secret');
		const credential = await sealCredential(ALICE, 'password');
		expect(credential).not.toContain('password');
		expect(await openCredential(ALICE, credential)).toBe('password');
	});

	it('opens what the previous master key encrypted, only while it is still configured', async () => {
		const sealed = await sealSecret(ALICE, 'sk-secret');

		useMasterKeys(SECOND_KEY);
		await expect(openSecret(ALICE, sealed)).rejects.toThrow('is not configured on this server');

		useMasterKeys(SECOND_KEY, FIRST_KEY);
		expect(await openSecret(ALICE, sealed)).toBe('sk-secret');
	});

	it('seals and opens a record, keeping empty values empty', async () => {
		const sealed = await sealSecrets(ALICE, { A: '1', EMPTY: '' });

		expect(sealed.EMPTY).toBe('');
		expect(await openSecrets(ALICE, sealed)).toEqual({ A: '1', EMPTY: '' });
	});

	it('gives each owner its own Cloud KMS key', async () => {
		const kms = createFakeKms();
		vi.stubGlobal('fetch', kms.fetch);
		env.NAO_ENCRYPTION_KMS_KEY_RING = FAKE_KMS_KEY_RING;

		const sealed = await sealSecret(ALICE, 'sk-secret');
		await sealSecret(BOB, 'sk-other');

		expect([...kms.keys.keys()]).toEqual(['project-project-alice', 'project-project-bob']);
		expect(String(sealed)).not.toContain('sk-secret');
		expect(await openSecret(ALICE, sealed)).toBe('sk-secret');
		await expect(openSecret(BOB, sealed)).rejects.toThrow('Cloud KMS answered 400');

		kms.keys.delete('project-project-alice');
		await expect(openSecret(ALICE, sealed)).rejects.toThrow('Cloud KMS answered 404');
	});

	function useMasterKeys(active?: string, previous?: string) {
		Object.assign(env, {
			NAO_ENCRYPTION_KMS_KEY_RING: undefined,
			NAO_ENCRYPTION_KEY: active,
			NAO_ENCRYPTION_PREVIOUS_KEY: previous,
		});
	}
});
