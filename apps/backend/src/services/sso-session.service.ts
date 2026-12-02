/* @license Enterprise */

import type { Session } from 'better-auth';

import { env } from '../env';
import * as accountQueries from '../queries/account.queries';
import { hasSsoSessionExceededMaxAge } from '../utils/sso-session';
import { isJwtAuthConfigured, JWT_AUTH_PROVIDER_ID } from './jwt-auth.service';
import { getOidcProviderId, isOidcConfigured } from './oidc-auth.service';

export async function shouldExpireSsoSession(session: Session): Promise<boolean> {
	return hasExceededJwtSessionMaxAge(session) || (await hasExceededOidcSessionMaxAge(session));
}

async function hasExceededOidcSessionMaxAge(session: Session): Promise<boolean> {
	if (
		!env.SSO_SESSION_MAX_AGE ||
		!isOidcConfigured() ||
		!hasSsoSessionExceededMaxAge(session.createdAt, env.SSO_SESSION_MAX_AGE)
	) {
		return false;
	}

	return accountQueries.hasAccountForProvider(session.userId, getOidcProviderId());
}

/** Only sessions opened by JWT sign-in expire, so a linked user's password sessions keep their normal lifetime. */
function hasExceededJwtSessionMaxAge(session: Session & { signInMethod?: string | null }): boolean {
	return (
		isJwtAuthConfigured() &&
		session.signInMethod === JWT_AUTH_PROVIDER_ID &&
		hasSsoSessionExceededMaxAge(session.createdAt, env.JWT_AUTH_SESSION_MAX_AGE)
	);
}
