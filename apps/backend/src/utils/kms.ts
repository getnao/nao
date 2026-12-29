import { GoogleAuth } from 'google-auth-library';

import { env } from '../env';

const KMS_URL = 'https://cloudkms.googleapis.com/v1';
const KMS_SCOPE = 'https://www.googleapis.com/auth/cloudkms';
const KMS_TIMEOUT_MS = 10_000;
/** Cloud KMS refuses to encrypt more than 64 KiB at once. */
const MAX_CHUNK_BYTES = 60 * 1024;
const CHUNK_SEPARATOR = '.';
const KEY_ID_PATTERN = /^[a-zA-Z0-9_-]{1,63}$/;

export function isKmsConfigured(): boolean {
	return Boolean(env.NAO_ENCRYPTION_KMS_KEY_RING);
}

/**
 * Encrypts with the key of that name, created on first use. The key never leaves Cloud KMS, and the
 * result only decrypts with the same `context`.
 */
export async function encryptWithKms(keyId: string, plaintext: string, context: string): Promise<string> {
	const chunks = splitIntoChunks(Buffer.from(plaintext, 'utf8'));
	const encryptChunk = (chunk: Buffer, index: number) =>
		callKey(keyId, 'encrypt', chunk.toString('base64'), chunkContext(context, index, chunks.length));

	const first = await encryptChunk(chunks[0], 0).catch(async (error) => {
		if (!(error instanceof KmsError && error.status === 404)) {
			throw error;
		}
		await createKey(keyId);
		return encryptChunk(chunks[0], 0);
	});
	const others = await Promise.all(chunks.slice(1).map((chunk, index) => encryptChunk(chunk, index + 1)));
	return [first, ...others].join(CHUNK_SEPARATOR);
}

export async function decryptWithKms(keyId: string, ciphertext: string, context: string): Promise<string> {
	const chunks = ciphertext.split(CHUNK_SEPARATOR);
	const decrypted = await Promise.all(
		chunks.map((chunk, index) => callKey(keyId, 'decrypt', chunk, chunkContext(context, index, chunks.length))),
	);
	return Buffer.concat(decrypted.map((chunk) => Buffer.from(chunk, 'base64'))).toString('utf8');
}

export class KmsError extends Error {
	constructor(
		operation: string,
		readonly status: number,
	) {
		super(`Cloud KMS answered ${status} to ${operation}.`);
	}
}

function splitIntoChunks(content: Buffer): Buffer[] {
	const count = Math.max(1, Math.ceil(content.length / MAX_CHUNK_BYTES));
	return Array.from({ length: count }, (_, index) =>
		content.subarray(index * MAX_CHUNK_BYTES, (index + 1) * MAX_CHUNK_BYTES),
	);
}

/** Chunks cannot be reordered, removed or mixed with those of another value of a different length. */
function chunkContext(context: string, index: number, count: number): string {
	return count === 1 ? context : `${context}#${index + 1}/${count}`;
}

/** Another server may create the same key at the same time, which is as good as creating it here. */
async function createKey(keyId: string): Promise<void> {
	try {
		await callKms('create', `${env.NAO_ENCRYPTION_KMS_KEY_RING}/cryptoKeys?cryptoKeyId=${keyId}`, {
			purpose: 'ENCRYPT_DECRYPT',
			versionTemplate: { algorithm: 'GOOGLE_SYMMETRIC_ENCRYPTION' },
		});
	} catch (error) {
		if (!(error instanceof KmsError && error.status === 409)) {
			throw error;
		}
	}
}

async function callKey(
	keyId: string,
	operation: 'encrypt' | 'decrypt',
	content: string,
	context: string,
): Promise<string> {
	if (!KEY_ID_PATTERN.test(keyId)) {
		throw new Error('This name cannot be used for a Cloud KMS key.');
	}
	const [inputField, outputField] =
		operation === 'encrypt' ? ['plaintext', 'ciphertext'] : ['ciphertext', 'plaintext'];
	const answer = await callKms(operation, `${env.NAO_ENCRYPTION_KMS_KEY_RING}/cryptoKeys/${keyId}:${operation}`, {
		[inputField]: content,
		additionalAuthenticatedData: Buffer.from(context, 'utf8').toString('base64'),
	});
	const output = answer[outputField];
	if (typeof output !== 'string') {
		throw new Error(`Cloud KMS returned no ${outputField}.`);
	}
	return output;
}

/** Errors leave out what Cloud KMS answered, which can name the account and the project. */
async function callKms(operation: string, path: string, body: object): Promise<Record<string, unknown>> {
	const token = await getGoogleAuth().getAccessToken();
	if (!token) {
		throw new Error('nao has no Google Cloud credentials to call Cloud KMS.');
	}
	const send = () =>
		fetch(`${KMS_URL}/${path}`, {
			method: 'POST',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(KMS_TIMEOUT_MS),
		});
	let response = await send();
	if (response.status === 429 || response.status >= 500) {
		response = await send();
	}
	if (!response.ok) {
		throw new KmsError(operation, response.status);
	}
	return (await response.json()) as Record<string, unknown>;
}

let googleAuth: GoogleAuth | null = null;

/** The dedicated service account when there is one, so nothing else on the server can use it by default. */
function getGoogleAuth(): GoogleAuth {
	googleAuth ??= new GoogleAuth({
		scopes: [KMS_SCOPE],
		...(env.NAO_ENCRYPTION_KMS_CREDENTIALS && { credentials: env.NAO_ENCRYPTION_KMS_CREDENTIALS }),
	});
	return googleAuth;
}
