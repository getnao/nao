import type { Session } from 'better-auth';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	env: { JWT_AUTH_SESSION_MAX_AGE: 3600 } as Record<string, unknown>,
	jwtEnabled: true,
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
	hasAccountForProvider: async () => true,
}));

import { shouldExpireSsoSession } from '../../src/services/sso-session.service';

describe('shouldExpireSsoSession', () => {
	it.each([
		['a JWT session older than its max age', { ageSeconds: 3601 }, true],
		['a JWT session within its max age', { ageSeconds: 600 }, false],
		['an old password session of a user linked to a JWT account', { ageSeconds: 3601, signInMethod: null }, false],
		['an old session while JWT sign-in is disabled', { ageSeconds: 3601, jwtEnabled: false }, false],
	])('decides for %s', async (_case, { ageSeconds, signInMethod = 'jwt', jwtEnabled = true }, expected) => {
		mocks.jwtEnabled = jwtEnabled;

		await expect(shouldExpireSsoSession(sessionCreatedSecondsAgo(ageSeconds, signInMethod))).resolves.toBe(
			expected,
		);
	});
});

function sessionCreatedSecondsAgo(seconds: number, signInMethod: string | null): Session {
	const createdAt = new Date(Date.now() - seconds * 1000);
	return {
		signInMethod,
		id: 'session-1',
		userId: 'user-1',
		token: 'token',
		createdAt,
		updatedAt: createdAt,
		expiresAt: new Date(Date.now() + 86_400_000),
	};
}
