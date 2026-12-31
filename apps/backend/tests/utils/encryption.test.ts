import { describe, expect, it } from 'vitest';

import { __reloadEnvForTesting } from '../../src/env';
import { decryptSecret, encryptSecret } from '../../src/utils/encryption';
import { restoreProcessEnvAfterEach } from '../helpers/process-env-snapshot';

const OLD = 'old-secret-old-secret-old-secret';
const NEW = 'new-secret-new-secret-new-secret';

describe('encryption with a rotated secret', () => {
	restoreProcessEnvAfterEach({ afterRestore: __reloadEnvForTesting });

	it('keeps the unversioned format until the secret is versioned', () => {
		useSecrets(OLD);

		expect(encryptSecret('value').split('.')).toHaveLength(3);
	});

	it.each([
		['an unversioned secret', undefined],
		['a previous version', `1:${OLD}`],
	])('reads what %s encrypted and encrypts with the new one', (_, versionedSecrets) => {
		useSecrets(OLD, versionedSecrets);
		const before = encryptSecret('value');

		useSecrets(OLD, `2:${NEW},1:${OLD}`);

		expect(decryptSecret(before)).toBe('value');
		const after = encryptSecret('value');
		useSecrets(NEW, `2:${NEW}`);
		expect(decryptSecret(after)).toBe('value');
		expect(() => decryptSecret(before)).toThrow();
	});
});

function useSecrets(secret: string, versionedSecrets = ''): void {
	process.env.BETTER_AUTH_SECRET = secret;
	process.env.BETTER_AUTH_SECRETS = versionedSecrets;
	__reloadEnvForTesting();
}
