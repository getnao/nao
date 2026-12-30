import { randomBytes } from 'node:crypto';

import { getAuth } from '../auth';
import { signSessionToken } from '../utils/session-bearer';

const CODE_IDENTIFIER_PREFIX = 'cli-auth';
const CODE_TTL_MS = 5 * 60 * 1000;

export async function createCliAuthorizationCode(userId: string): Promise<string> {
	const auth = await getAuth();
	const context = await auth.$context;

	const code = randomBytes(32).toString('base64url');

	await context.internalAdapter.createVerificationValue({
		identifier: codeIdentifier(code),
		value: userId,
		expiresAt: new Date(Date.now() + CODE_TTL_MS),
	});

	return code;
}

export async function exchangeCliAuthorizationCode(code: string): Promise<string | null> {
	const auth = await getAuth();
	const context = await auth.$context;

	const verification = await context.internalAdapter.consumeVerificationValue(codeIdentifier(code));
	if (!verification) {
		return null;
	}

	const session = await context.internalAdapter.createSession(verification.value, false, { userAgent: 'nao-cli' });
	return signSessionToken(session.token, context.secret);
}

export async function isTrustedOrigin(origin: string | undefined): Promise<boolean> {
	if (!origin) {
		return false;
	}
	const auth = await getAuth();
	const context = await auth.$context;
	return context.isTrustedOrigin(origin);
}

function codeIdentifier(code: string): string {
	return `${CODE_IDENTIFIER_PREFIX}:${code}`;
}
