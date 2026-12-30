import crypto from 'node:crypto';

import { env, isCloud } from '../env';
import {
	KMS_SEALED_PREFIX,
	LOCAL_SEALED_PREFIX,
	SEALED_PREFIX,
	type SecretOwner,
	type StoredSecret,
	type WithStoredSecrets,
} from '../types/stored-secret';
import { decryptSecret, encryptSecret } from './encryption';
import { decryptWithKms, encryptWithKms, isKmsConfigured } from './kms';
import { logger } from './logger';
import { getActiveMasterKey, getMasterKeyById } from './master-key';

/** The only KMS key without an owner: it encrypts nothing but the check made at startup. */
const STARTUP_CHECK_KEY_ID = 'startup-check';

/** What an unset secret is stored as. */
export const EMPTY_SECRET = toStored('');

/**
 * Encrypts a secret before it is stored, for its owner only. Without Cloud KMS or a master key the
 * secret is stored as is: a key nobody saved would make it unreadable after a restart.
 */
export async function sealSecret(owner: SecretOwner, plaintext: string): Promise<StoredSecret> {
	return toStored(plaintext && isEncryptionConfigured() ? await seal(owner, plaintext) : plaintext);
}

/** Reads a stored secret, including one saved before encryption was turned on. */
export async function openSecret(owner: SecretOwner, stored: StoredSecret): Promise<string> {
	const value = fromStored(stored);
	return isSealedText(value) ? unseal(owner, value) : value;
}

export async function sealSecrets(
	owner: SecretOwner,
	values: Record<string, string>,
): Promise<Record<string, StoredSecret>> {
	return mapValues(values, (value) => sealSecret(owner, value));
}

export async function openSecrets(
	owner: SecretOwner,
	stored: Record<string, StoredSecret>,
): Promise<Record<string, string>> {
	return mapValues(stored, (value) => openSecret(owner, value));
}

/** Encrypts the given fields of an object and leaves the others readable. */
export async function sealFields<T extends object, K extends keyof T>(
	owner: SecretOwner,
	value: T,
	fields: readonly K[],
): Promise<WithStoredSecrets<T, K>> {
	const sealed = await mapFields(value, fields, (field) => sealSecret(owner, field as string));
	return sealed as WithStoredSecrets<T, K>;
}

export async function openFields<T extends object, K extends keyof T>(
	owner: SecretOwner,
	stored: WithStoredSecrets<T, K>,
	fields: readonly K[],
): Promise<T> {
	const opened = await mapFields(stored, fields, (field) => openSecret(owner, field as StoredSecret));
	return opened as T;
}

/**
 * For columns that were already encrypted with the app secret: they are never stored in plain text, so
 * without Cloud KMS or a master key they keep using the app secret.
 */
export async function sealCredential(owner: SecretOwner, plaintext: string): Promise<string> {
	return isEncryptionConfigured() ? seal(owner, plaintext) : encryptSecret(plaintext);
}

export async function openCredential(owner: SecretOwner, stored: string): Promise<string> {
	return isSealedText(stored) ? unseal(owner, stored) : decryptSecret(stored);
}

export function isEncryptionConfigured(): boolean {
	return isKmsConfigured() || getActiveMasterKey() !== null;
}

/** What newly encrypted values start with. The others are plain, or encrypted by what the server used before. */
export function getActiveSealedPrefix(): string {
	return isKmsConfigured() ? KMS_SEALED_PREFIX : `${LOCAL_SEALED_PREFIX}${getActiveMasterKey()?.id}:`;
}

export function isSealed(stored: StoredSecret | string): boolean {
	return isSealedText(typeof stored === 'string' ? stored : fromStored(stored));
}

/** Throws when Cloud KMS does not answer as expected, before anything is encrypted with it. */
export async function assertEncryptionWorks(): Promise<void> {
	if (!isEncryptionConfigured()) {
		reportMissingEncryption();
		return;
	}
	if (!isKmsConfigured()) {
		return;
	}
	const probe = crypto.randomUUID();
	const encrypted = await encryptWithKms(STARTUP_CHECK_KEY_ID, probe, STARTUP_CHECK_KEY_ID);
	if ((await decryptWithKms(STARTUP_CHECK_KEY_ID, encrypted, STARTUP_CHECK_KEY_ID)) !== probe) {
		throw new Error('Cloud KMS did not give back the value it encrypted.');
	}
}

function reportMissingEncryption(): void {
	const message =
		'No encryption key is set, so new secrets are stored in plain text. Set NAO_ENCRYPTION_KEY or NAO_ENCRYPTION_KMS_KEY_RING.';
	if (isCloud && env.MODE === 'prod') {
		throw new Error(message);
	}
	logger.warn(message, { source: 'system' });
}

async function seal(owner: SecretOwner, plaintext: string): Promise<string> {
	const context = ownerContext(owner);
	if (isKmsConfigured()) {
		return `${KMS_SEALED_PREFIX}${await encryptWithKms(kmsKeyId(owner), plaintext, context)}`;
	}
	const masterKey = getActiveMasterKey();
	if (!masterKey) {
		throw new Error('No encryption key is set.');
	}
	return `${LOCAL_SEALED_PREFIX}${masterKey.id}:${masterKey.encrypt(plaintext, context)}`;
}

async function unseal(owner: SecretOwner, sealed: string): Promise<string> {
	const context = ownerContext(owner);
	if (sealed.startsWith(KMS_SEALED_PREFIX)) {
		return decryptWithKms(kmsKeyId(owner), sealed.slice(KMS_SEALED_PREFIX.length), context);
	}
	const [masterKeyId, encrypted] = sealed.slice(LOCAL_SEALED_PREFIX.length).split(':');
	return getMasterKeyById(masterKeyId).decrypt(encrypted ?? '', context);
}

/** Bound to every value the owner encrypts, so a secret copied to another owner's row does not open. */
function ownerContext(owner: SecretOwner): string {
	if ('projectId' in owner) {
		return `project:${owner.projectId}`;
	}
	return 'userId' in owner ? `user:${owner.userId}` : `organization:${owner.orgId}`;
}

/** Named after the owner, so that its access can be cut in Cloud KMS without touching anyone else's. */
function kmsKeyId(owner: SecretOwner): string {
	return ownerContext(owner).replace(':', '-');
}

function isSealedText(value: string): boolean {
	return value.startsWith(SEALED_PREFIX);
}

function toStored(value: string): StoredSecret {
	return value as unknown as StoredSecret;
}

function fromStored(stored: StoredSecret): string {
	return stored as unknown as string;
}

async function mapValues<V, R>(values: Record<string, V>, map: (value: V) => Promise<R>): Promise<Record<string, R>> {
	return Object.fromEntries(
		await Promise.all(Object.entries(values).map(async ([name, value]) => [name, await map(value)] as const)),
	);
}

/** Missing fields stay missing, so optional secrets keep meaning "not set". */
async function mapFields<T extends object>(
	value: T,
	fields: readonly (keyof T)[],
	map: (field: unknown) => Promise<unknown>,
): Promise<object> {
	const entries = await Promise.all(
		fields
			.filter((field) => value[field] !== undefined && value[field] !== null)
			.map(async (field) => [field, await map(value[field])] as const),
	);
	return { ...value, ...Object.fromEntries(entries) };
}
