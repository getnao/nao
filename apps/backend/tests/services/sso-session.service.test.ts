import type { Session } from 'better-auth';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	env: { JWT_AUTH_SESSION_MAX_AGE: 3600 } as Record<string, unknown>,
	jwtEnabled: true,
	accountProviders: [] as string[],
}));

vi.mock('../../src/env', () => ({ env: mocks.env }));
vi.mock('../../src/services/jwt-auth.service', () => ({
	isJwtAuthConfigured: () => mocks.jwtEnabled,
	JWT_AUTH_PROVIDER_ID: 'jwt',
}));
vi.mock('../../src/services/oidc-auth.service', () => ({
	getOidcProviderId: () => 'oidc',
	isOidcConfigured: () => false,
}));
vi.mock('../../src/queries/account.queries', () => ({
	hasAccountForProvider: async (_userId: string, providerId: string) => mocks.accountProviders.includes(providerId),
}));

import { shouldExpireSsoSession } from '../../src/services/sso-session.service';

describe('shouldExpireSsoSession', () => {
	it.each([
		['a JWT session older than its max age', { ageSeconds: 3601 }, true],
		['a JWT session within its max age', { ageSeconds: 600 }, false],
		['an old session of a user who never signed in with a JWT', { ageSeconds: 3601, providers: [] }, false],
		['an old session while JWT sign-in is disabled', { ageSeconds: 3601, jwtEnabled: false }, false],
	])('decides for %s', async (_case, { ageSeconds, providers = ['jwt'], jwtEnabled = true }, expected) => {
		mocks.jwtEnabled = jwtEnabled;
		mocks.accountProviders = providers;

		await expect(shouldExpireSsoSession(sessionCreatedSecondsAgo(ageSeconds))).resolves.toBe(expected);
	});
});

function sessionCreatedSecondsAgo(seconds: number): Session {
	const createdAt = new Date(Date.now() - seconds * 1000);
	return {
		id: 'session-1',
		userId: 'user-1',
		token: 'token',
		createdAt,
		updatedAt: createdAt,
		expiresAt: new Date(Date.now() + 86_400_000),
	};
}
