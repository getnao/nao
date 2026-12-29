import crypto from 'node:crypto';

import { env } from '../env';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

/** Derives a stable 32-byte key from the app secret. */
function getKey(): Buffer {
	return crypto.createHash('sha256').update(env.BETTER_AUTH_SECRET).digest();
}

/**
 * Encrypts a string with AES-256-GCM and the app secret. Use `utils/secret-vault` for new secrets:
 * this one stays for the SSO config, which better-auth reads synchronously, and for older values.
 */
export function encryptSecret(plaintext: string): string {
	return encryptWithKey(getKey(), plaintext);
}

export function decryptSecret(payload: string): string {
	return decryptWithKey(getKey(), payload);
}

/**
 * Output format is `iv.tag.ciphertext`, each part base64url-encoded. The payload only decrypts
 * with the same `context`, so it cannot be moved to a place that expects another one.
 */
export function encryptWithKey(key: Buffer, plaintext: string, context = ''): string {
	const iv = crypto.randomBytes(IV_LENGTH);
	const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
	cipher.setAAD(Buffer.from(context, 'utf8'));
	const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
	return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64url')).join('.');
}

export function decryptWithKey(key: Buffer, payload: string, context = ''): string {
	const [ivPart, tagPart, dataPart] = payload.split('.');
	if (!ivPart || !tagPart || !dataPart) {
		throw new Error('Invalid encrypted payload');
	}
	const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivPart, 'base64url'), {
		authTagLength: AUTH_TAG_LENGTH,
	});
	decipher.setAAD(Buffer.from(context, 'utf8'));
	decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
	return Buffer.concat([decipher.update(Buffer.from(dataPart, 'base64url')), decipher.final()]).toString('utf8');
}
