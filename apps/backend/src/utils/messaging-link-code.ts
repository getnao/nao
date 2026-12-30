import crypto from 'node:crypto';

import { env } from '../env';

const HASH_SCOPE = 'messaging-link';

export const MESSAGING_LINK_CODE_TTL_MS = 10 * 60 * 1000;

export function generateMessagingLinkCode(): string {
	return crypto.randomBytes(6).toString('base64url').slice(0, 8).toLowerCase();
}

/** Keyed with the app secret, because a plain hash of a code this short can be reversed from a copy of the database. */
export function hashMessagingLinkCode(code: string): string {
	return crypto.createHmac('sha256', env.BETTER_AUTH_SECRET).update(`${HASH_SCOPE}:${code}`).digest('hex');
}
