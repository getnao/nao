import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import { getTableName } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import { env } from '../env';
import { type EncryptedColumn, listCiphertexts, replaceCiphertext } from '../queries/encrypted-column.queries';
import { decryptSecret, encryptSecret } from '../utils/encryption';

type Reencrypt = (ciphertext: string) => string | Promise<string>;

/** Every column encrypted with the app secret. One left out becomes unreadable once the previous secret is removed. */
export const ENCRYPTED_COLUMNS: (EncryptedColumn & { reencrypt: Reencrypt })[] = [
	{ table: s.projectWarehouseCredentials, field: 'encryptedCredentials', reencrypt: reencryptOwn },
	{ table: s.warehouseProvisioningJob, field: 'encryptedCredentials', reencrypt: reencryptOwn },
	{ table: s.projectDecisionConfig, field: 'apiKey', reencrypt: reencryptOwn },
	{ table: s.contextRecommendationConfig, field: 'encryptedGithubAccessToken', reencrypt: reencryptOwn },
	{ table: s.ssoProvider, field: 'oidcConfig', reencrypt: reencryptOwn },
	{ table: s.mcpOAuthClient, field: 'clientSecret', reencrypt: reencryptOwn },
	{ table: s.mcpOAuthClient, field: 'clientData', reencrypt: reencryptOwn },
	{ table: s.mcpUserToken, field: 'accessToken', reencrypt: reencryptOwn },
	{ table: s.mcpUserToken, field: 'refreshToken', reencrypt: reencryptOwn },
	{ table: s.mcpUserToken, field: 'codeVerifier', reencrypt: reencryptOwn },
	{ table: s.sandboxSecret, field: 'encryptedValue', reencrypt: reencryptOwn },
	{ table: s.twoFactor, field: 'secret', reencrypt: reencryptBetterAuth },
	{ table: s.twoFactor, field: 'backupCodes', reencrypt: reencryptBetterAuth },
	{ table: s.jwks, field: 'privateKey', reencrypt: reencryptSigningKey },
];

export interface ReencryptionReport {
	reencrypted: number;
	/** Values no configured secret can read, counted by column. */
	unreadable: Record<string, number>;
}

/** Moves every stored secret to the current version of the app secret. Safe to run again, and while the app runs. */
export async function reencryptStoredSecrets(): Promise<ReencryptionReport> {
	if (env.BETTER_AUTH_SECRETS.length === 0) {
		throw new Error('Set BETTER_AUTH_SECRETS to "2:<new secret>,1:<previous secret>" first.');
	}
	const report: ReencryptionReport = { reencrypted: 0, unreadable: {} };
	for (const { reencrypt, ...column } of ENCRYPTED_COLUMNS) {
		for (const ciphertext of await listCiphertexts(column)) {
			const replacement = await tryReencrypt(reencrypt, ciphertext);
			if (replacement === null) {
				const name = `${getTableName(column.table)}.${column.field}`;
				report.unreadable[name] = (report.unreadable[name] ?? 0) + 1;
				continue;
			}
			await replaceCiphertext(column, ciphertext, replacement);
			report.reencrypted++;
		}
	}
	return report;
}

/** For a leaked secret: whoever copied the signing keys could forge MCP access tokens. New ones are made on demand. */
export async function deleteSigningKeys(): Promise<void> {
	await db.delete(s.jwks).execute();
}

async function tryReencrypt(reencrypt: Reencrypt, ciphertext: string): Promise<string | null> {
	try {
		return await reencrypt(ciphertext);
	} catch {
		return null;
	}
}

function reencryptOwn(ciphertext: string): string {
	return encryptSecret(decryptSecret(ciphertext));
}

async function reencryptBetterAuth(ciphertext: string): Promise<string> {
	const key = {
		keys: new Map(env.BETTER_AUTH_SECRETS.map(({ version, value }) => [version, value])),
		currentVersion: env.BETTER_AUTH_SECRETS[0].version,
		legacySecret: env.BETTER_AUTH_UNVERSIONED_SECRET,
	};
	return symmetricEncrypt({ key, data: await symmetricDecrypt({ key, data: ciphertext }) });
}

/** better-auth stores these as a JSON string. */
async function reencryptSigningKey(ciphertext: string): Promise<string> {
	return JSON.stringify(await reencryptBetterAuth(JSON.parse(ciphertext) as string));
}
