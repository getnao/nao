import { timingSafeEqual } from 'node:crypto';

import type { BetterAuthPlugin } from 'better-auth';
import { createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { z } from 'zod/v4';

import { consumeAuthorizationCode } from './cli-auth.service';

export const DESKTOP_SESSION_USER_AGENT = 'nao-desktop';
export const DESKTOP_AUTH_EXPIRED_REDIRECT = '/login?error=desktop_auth_expired';
export const LOCAL_DESKTOP_USER_EMAIL = 'desktop@nao.local';
const SIGNED_IN_REDIRECT = '/';

/** Set when the desktop app runs this server on the user's computer: it signs in with this secret, no account needed. */
export interface LocalDesktopOptions {
	secret: string;
	userName: string;
}

/**
 * Turns a one-time desktop code into a regular cookie session for the server's origin.
 * The endpoints are server-only so better-auth does not route them under /api/auth; Fastify exposes them at
 * /api/desktop-auth/* instead.
 */
export const desktopAuthPlugin = (local?: LocalDesktopOptions) =>
	({
		id: 'nao-desktop-auth',
		endpoints: {
			createDesktopSession: createAuthEndpoint(
				'/desktop-auth/session',
				{
					method: 'GET',
					query: z.object({ code: z.string().optional() }),
					metadata: { SERVER_ONLY: true },
				},
				async (ctx) => {
					const userId = ctx.query.code ? await consumeAuthorizationCode(ctx.query.code, 'desktop') : null;
					const user = userId ? await ctx.context.internalAdapter.findUserById(userId) : null;
					if (!user) {
						throw ctx.redirect(DESKTOP_AUTH_EXPIRED_REDIRECT);
					}

					const session = await ctx.context.internalAdapter.createSession(user.id, false, {
						userAgent: DESKTOP_SESSION_USER_AGENT,
					});
					await setSessionCookie(ctx, { session, user });
					throw ctx.redirect(SIGNED_IN_REDIRECT);
				},
			),
			/** Signs the desktop app in as the computer's only user, created on first use with the first user's rights. */
			createLocalDesktopSession: createAuthEndpoint(
				'/desktop-auth/local-session',
				{
					method: 'GET',
					query: z.object({ secret: z.string().optional() }),
					metadata: { SERVER_ONLY: true },
				},
				async (ctx) => {
					if (!local || !matchesSecret(ctx.query.secret, local.secret)) {
						throw ctx.redirect(DESKTOP_AUTH_EXPIRED_REDIRECT);
					}

					const adapter = ctx.context.internalAdapter;
					const [firstUser] = await adapter.listUsers(1, 0, { field: 'createdAt', direction: 'asc' });
					const user =
						firstUser ??
						(await adapter.createUser({
							email: LOCAL_DESKTOP_USER_EMAIL,
							name: local.userName,
							emailVerified: true,
						}));

					const session = await adapter.createSession(user.id, false, {
						userAgent: DESKTOP_SESSION_USER_AGENT,
					});
					await setSessionCookie(ctx, { session, user });
					throw ctx.redirect(SIGNED_IN_REDIRECT);
				},
			),
		},
	}) satisfies BetterAuthPlugin;

function matchesSecret(given: string | undefined, expected: string): boolean {
	const givenBytes = Buffer.from(given ?? '');
	const expectedBytes = Buffer.from(expected);
	return givenBytes.length === expectedBytes.length && timingSafeEqual(givenBytes, expectedBytes);
}
