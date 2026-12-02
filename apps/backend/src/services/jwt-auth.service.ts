/* @license Enterprise */

import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { handleOAuthUserInfo } from 'better-auth/oauth2';
import { decodeJwt, type JWTPayload, jwtVerify, type JWTVerifyGetKey } from 'jose';

import { env } from '../env';
import { addUserToDefaultOrganizationIfExists } from '../queries/organization.queries';
import { logger } from '../utils/logger';
import {
	extractGroups,
	parseGroupOrganizationRoleMapping,
	resolveOrganizationRoleFromGroups,
} from '../utils/sso-group-mapping';
import { isEmailDomainAllowed } from '../utils/utils';
import { syncOrganizationRoleFromJwtGroups } from './sso-group-mapping.service';
import { getRemoteJwks } from './sso-token.service';
import { syncUserGroupsFromJwt } from './sso-user-group-membership.service';

export const JWT_AUTH_PROVIDER_ID = 'jwt';

export interface JwtAuthOptions {
	header: string;
	issuer: string;
	audience: string;
	algorithms: string[];
	maxTokenAge: number;
	emailClaim: string;
	nameClaim: string;
	groupsClaim: string;
	trustEmail: boolean;
	authDomains?: string;
	roleMapping: string | undefined;
	keys: JWTVerifyGetKey;
	onSignIn: (userId: string, claims: JWTPayload) => Promise<void>;
}

const CLOCK_TOLERANCE_SECONDS = 30;

export function isJwtAuthConfigured(): boolean {
	return env.JWT_AUTH_ENABLED;
}

export function augmentPluginsWithJwtAuth(plugins: BetterAuthPlugin[]): void {
	if (!isJwtAuthConfigured()) {
		return;
	}
	plugins.push(jwtAuth(readJwtAuthOptions()));
}

/**
 * Exchanges a JWT issued by the customer's own identity system for a nao session.
 * The endpoint is the only place such a token is read: every other request keeps using the session.
 */
export function jwtAuth(options: JwtAuthOptions) {
	return {
		id: 'jwt-auth',
		schema: {
			session: { fields: { signInMethod: { type: 'string', required: false, input: false } } },
		},
		endpoints: {
			signInWithJwt: createAuthEndpoint('/jwt/sign-in', { method: 'POST' }, async (ctx) => {
				const claims = await verifyRequestToken(ctx.headers, options);
				const groups = extractGroups(claims, options.groupsClaim);
				assertGroupGrantsAccess(claims, groups, options.roleMapping);

				const result = await handleOAuthUserInfo(ctx, {
					userInfo: readUserInfo(claims, options),
					account: { providerId: JWT_AUTH_PROVIDER_ID, accountId: claims.sub! },
					disableSignUp: false,
				});
				if (result.error || !result.data) {
					throw reject(
						'FORBIDDEN',
						result.error ?? 'sign-in failed',
						claims,
						describeSignInError(result.error),
					);
				}

				await options.onSignIn(result.data.user.id, claims);
				await ctx.context.internalAdapter.updateSession(result.data.session.token, {
					signInMethod: JWT_AUTH_PROVIDER_ID,
				});
				await setSessionCookie(ctx, result.data);
				return ctx.json({ token: result.data.session.token });
			}),
		},
	} satisfies BetterAuthPlugin;
}

function readJwtAuthOptions(): JwtAuthOptions {
	return {
		header: env.JWT_AUTH_HEADER,
		issuer: env.JWT_AUTH_ISSUER!,
		audience: env.JWT_AUTH_AUDIENCE!,
		algorithms: env.JWT_AUTH_ALGORITHMS,
		maxTokenAge: env.JWT_AUTH_MAX_TOKEN_AGE,
		emailClaim: env.JWT_AUTH_EMAIL_CLAIM,
		nameClaim: env.JWT_AUTH_NAME_CLAIM,
		groupsClaim: env.JWT_AUTH_GROUPS_CLAIM,
		trustEmail: env.JWT_AUTH_TRUST_EMAIL,
		authDomains: env.JWT_AUTH_DOMAINS,
		roleMapping: env.JWT_AUTH_GROUP_NAO_ROLE_MAPPING,
		keys: getRemoteJwks(env.JWT_AUTH_JWKS_URL!),
		onSignIn: syncJwtSignIn,
	};
}

async function syncJwtSignIn(userId: string, claims: JWTPayload): Promise<void> {
	await addUserToDefaultOrganizationIfExists(userId);
	await syncOrganizationRoleFromJwtGroups(userId, extractGroups(claims, env.JWT_AUTH_GROUPS_CLAIM));
	await syncUserGroupsFromJwt(userId, claims);
}

async function verifyRequestToken(headers: Headers | undefined, options: JwtAuthOptions): Promise<JWTPayload> {
	const token = headers
		?.get(options.header)
		?.replace(/^Bearer\s+/i, '')
		.trim();
	if (!token) {
		throw reject('UNAUTHORIZED', 'missing token', null, 'No sign-in token was sent.');
	}

	try {
		const { payload } = await jwtVerify(token, options.keys, {
			issuer: options.issuer,
			audience: options.audience,
			algorithms: options.algorithms,
			maxTokenAge: options.maxTokenAge,
			requiredClaims: ['exp', 'iat', 'sub'],
			clockTolerance: CLOCK_TOLERANCE_SECONDS,
		});
		return payload;
	} catch (error) {
		const reason = (error as { code?: string }).code ?? 'unverifiable token';
		throw reject('UNAUTHORIZED', reason, decodeUnverifiedClaims(token), 'The sign-in token is invalid.');
	}
}

function assertGroupGrantsAccess(claims: JWTPayload, groups: string[], roleMapping: string | undefined): void {
	const mapping = parseGroupOrganizationRoleMapping(roleMapping);
	if (mapping.size > 0 && !resolveOrganizationRoleFromGroups(groups, mapping)) {
		throw reject('FORBIDDEN', 'no mapped group', claims, 'Your account is not assigned to any nao access group.');
	}
}

function readUserInfo(claims: JWTPayload, options: JwtAuthOptions) {
	const email = claims[options.emailClaim];
	if (typeof email !== 'string' || !email.includes('@')) {
		throw reject('UNAUTHORIZED', 'missing email claim', claims, 'The sign-in token has no email.');
	}
	if (!isEmailDomainAllowed(email, options.authDomains)) {
		throw reject(
			'FORBIDDEN',
			'email domain not allowed',
			claims,
			'This email domain is not authorized to access this application.',
		);
	}

	const name = claims[options.nameClaim];
	return {
		id: claims.sub!,
		email: email.toLowerCase(),
		emailVerified: options.trustEmail || claims.email_verified === true,
		name: typeof name === 'string' && name.trim() ? name.trim() : email.split('@')[0],
	};
}

function describeSignInError(error: string | null): string {
	return error === 'account not linked'
		? 'A nao account already uses this email. Ask your identity provider to mark the email as verified.'
		: 'This account cannot sign in.';
}

/** Logs why a sign-in was refused with who it was for, never the token itself. */
function reject(
	status: 'UNAUTHORIZED' | 'FORBIDDEN',
	reason: string,
	claims: JWTPayload | null,
	message: string,
): APIError {
	logger.warn('JWT sign-in refused', {
		source: 'system',
		context: { reason, issuer: claims?.iss, subject: claims?.sub },
	});
	return new APIError(status, { message });
}

function decodeUnverifiedClaims(token: string): JWTPayload | null {
	try {
		return decodeJwt(token);
	} catch {
		return null;
	}
}
