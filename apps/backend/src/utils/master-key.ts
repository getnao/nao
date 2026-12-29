import crypto from 'node:crypto';

import { env } from '../env';
import { decryptWithKey, encryptWithKey } from './encryption';

/** Encrypts the stored secrets on servers without Cloud KMS. It never lives in the database. */
export interface MasterKey {
	/** Written in front of every value it encrypts, to know which master key opens it. */
	id: string;
	encrypt(plaintext: string, context: string): string;
	decrypt(encrypted: string, context: string): string;
}

/** The master key that encrypts new secrets, or null when the deployment has none. */
export function getActiveMasterKey(): MasterKey | null {
	return env.NAO_ENCRYPTION_KEY ? createMasterKey(env.NAO_ENCRYPTION_KEY) : null;
}

export function getMasterKeyById(id: string): MasterKey {
	const masterKey = [env.NAO_ENCRYPTION_KEY, env.NAO_ENCRYPTION_PREVIOUS_KEY]
		.filter((secret) => secret !== undefined)
		.map(createMasterKey)
		.find((candidate) => candidate.id === id);
	if (!masterKey) {
		throw new Error(`This secret was encrypted by the master key "${id}", which is not configured on this server.`);
	}
	return masterKey;
}

function createMasterKey(secret: string): MasterKey {
	const key = deriveKey(secret, 'nao master key');
	return {
		id: deriveKey(secret, 'nao master key id').toString('hex').slice(0, 16),
		encrypt: (plaintext, context) => encryptWithKey(key, plaintext, context),
		decrypt: (encrypted, context) => decryptWithKey(key, encrypted, context),
	};
}

function deriveKey(secret: string, purpose: string): Buffer {
	return Buffer.from(crypto.hkdfSync('sha256', secret, '', purpose, 32));
}
