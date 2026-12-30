import * as storedSecretQueries from '../queries/stored-secret.queries';
import { logger, serializeError } from '../utils/logger';
import {
	assertEncryptionWorks,
	getActiveSealedPrefix,
	isEncryptionConfigured,
	isSealed,
	openCredential,
	sealSecret,
} from '../utils/secret-vault';

type SecretCell = storedSecretQueries.SecretCell;

/**
 * Encrypts what was stored before encryption was set up, or with what the server used before Cloud KMS or the
 * current master key.
 * Safe to run at any time: what is already up to date is skipped, and what a user just changed is kept.
 */
export async function encryptStoredSecrets(): Promise<void> {
	if (!isEncryptionConfigured()) {
		return;
	}
	await assertEncryptionWorks();
	let encryptedCells = 0;
	for (const source of storedSecretQueries.SECRET_SOURCES) {
		for (const cell of await storedSecretQueries.listSecretCells(source, getActiveSealedPrefix())) {
			encryptedCells += (await encryptCell(cell)) ? 1 : 0;
		}
	}
	if (encryptedCells > 0) {
		logger.info(`Encrypted ${encryptedCells} stored secrets`, { source: 'system' });
	}
}

async function encryptCell(cell: SecretCell): Promise<boolean> {
	try {
		const sealed = await sealCell(cell);
		return sealed !== null && (await storedSecretQueries.replaceSecretCell(cell, sealed));
	} catch (error) {
		logger.warn(`Could not encrypt a secret stored in ${cell.source.name}`, {
			source: 'system',
			context: { owner: cell.owner, error: serializeError(error) },
		});
		return false;
	}
}

/** The encrypted value to store instead, or null when there is nothing left to encrypt. */
async function sealCell({ source, owner, value }: SecretCell): Promise<unknown> {
	if (typeof value === 'string') {
		return needsEncryption(value) ? sealAgain(owner, value, source.wasEncrypted) : null;
	}
	const fields = Object.entries(value).filter(
		(entry): entry is [string, string] =>
			(source.fields?.includes(entry[0]) ?? true) && typeof entry[1] === 'string' && needsEncryption(entry[1]),
	);
	if (fields.length === 0) {
		return null;
	}
	const sealed = await Promise.all(
		fields.map(async ([name, field]) => [name, await sealAgain(owner, field)] as const),
	);
	return { ...value, ...Object.fromEntries(sealed) };
}

function needsEncryption(value: string): boolean {
	return value !== '' && !value.startsWith(getActiveSealedPrefix());
}

async function sealAgain(owner: SecretCell['owner'], value: string, wasEncrypted = false): Promise<unknown> {
	const isPlain = !wasEncrypted && !isSealed(value);
	return sealSecret(owner, isPlain ? value : await openCredential(owner, value));
}
