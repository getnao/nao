import { makeSignature } from 'better-auth/crypto';

/**
 * The form of a session token that works as `Authorization: Bearer`. The token alone, as the `session` table holds
 * it, is refused, so reading the database is not enough to sign in.
 */
export async function signSessionToken(token: string, secret: string): Promise<string> {
	return `${token}.${await makeSignature(token, secret)}`;
}
