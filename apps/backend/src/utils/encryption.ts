import crypto from 'node:crypto';

import { env } from '../env';

const ALGORITHM = 'aes-256-gcm';

/**
 * Encrypts a string with AES-256-GCM. Output format is `iv.tag.ciphertext`,
 * each part base64url-encoded, prefixed with `v<version>.` once the app secret
 * is versioned. Use for secrets that must be readable later (e.g. OAuth
 * tokens), unlike one-way hashing.
 */
export function encryptSecret(plaintext: string): string {
	const version = env.BETTER_AUTH_SECRETS[0]?.version;
	const iv = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv(ALGORITHM, getKey(version), iv);
	const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
	const tag = cipher.getAuthTag();
	const parts = [iv, tag, ciphertext].map((part) => part.toString('base64url'));
	return (version === undefined ? parts : [`v${version}`, ...parts]).join('.');
}

export function decryptSecret(payload: string): string {
	const [, version, unversionedPayload] = /^v(\d+)\.(.+\..+\..+)$/.exec(payload) ?? [];
	const [ivPart, tagPart, dataPart] = (unversionedPayload ?? payload).split('.');
	if (!ivPart || !tagPart || !dataPart) {
		throw new Error('Invalid encrypted payload');
	}
	const decipher = crypto.createDecipheriv(
		ALGORITHM,
		getKey(version ? Number(version) : undefined),
		Buffer.from(ivPart, 'base64url'),
	);
	decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
	return Buffer.concat([decipher.update(Buffer.from(dataPart, 'base64url')), decipher.final()]).toString('utf8');
}

/** Derives a stable 32-byte key from the app secret of that version. */
function getKey(version: number | undefined): Buffer {
	const secret =
		version === undefined
			? env.BETTER_AUTH_UNVERSIONED_SECRET
			: env.BETTER_AUTH_SECRETS.find((candidate) => candidate.version === version)?.value;
	if (!secret) {
		throw new Error(`Version ${version} is missing from BETTER_AUTH_SECRETS`);
	}
	return crypto.createHash('sha256').update(secret).digest();
}
