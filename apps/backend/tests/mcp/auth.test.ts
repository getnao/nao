import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getSession: vi.fn(),
	isUserDeactivated: vi.fn(),
	verifyOAuthAccessToken: vi.fn(),
	serviceAuth: {
		issuer: 'https://auth.example.test/agents',
		jwksUrl: 'https://auth.example.test/agents/jwks',
		audience: 'https://nao.example.test/mcp',
		subjects: { 'reporting-agent': { userId: 'service-user', projectId: 'reporting-project' } },
	},
}));

vi.mock('../../src/auth', () => ({
	getSession: mocks.getSession,
	verifyOAuthAccessToken: mocks.verifyOAuthAccessToken,
}));
vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/utils/logger', () => import('../helpers/logger-mock'));
vi.mock('../../src/queries/user.queries', () => ({ isUserDeactivated: mocks.isUserDeactivated }));
vi.mock('../../src/env', async (importOriginal) => {
	const original = await importOriginal<typeof import('../../src/env')>();
	return { ...original, env: { ...original.env, MCP_SERVICE_AUTH: mocks.serviceAuth } };
});

import { resolveMcpIdentity } from '../../src/mcp/auth';

describe('resolveMcpIdentity', () => {
	beforeEach(() => {
		mocks.getSession.mockResolvedValue(null);
		mocks.isUserDeactivated.mockResolvedValue(false);
		mocks.verifyOAuthAccessToken.mockReset();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each([
		{ case: 'accepts a session', twoFactorSetupRequired: false, expected: { userId: 'user-1' } },
		{
			case: 'rejects a session that must set up two-factor authentication',
			twoFactorSetupRequired: true,
			expected: null,
		},
	])('$case', async ({ twoFactorSetupRequired, expected }) => {
		mocks.getSession.mockResolvedValue({ user: { id: 'user-1' }, twoFactorSetupRequired });

		expect(await resolveMcpIdentity({ headers: {}, url: '/mcp' })).toEqual(expected);
	});

	it('preserves normal OAuth for an unrecognized service issuer', async () => {
		const { privateKey } = await generateKeyPair('ES256');
		const token = await signToken(privateKey, { issuer: 'https://nao.example.test/api/auth' });
		mocks.verifyOAuthAccessToken.mockResolvedValue({ sub: 'employee' });

		await expect(resolveMcpIdentity(bearer(token))).resolves.toEqual({ userId: 'employee' });
		expect(mocks.verifyOAuthAccessToken).toHaveBeenCalledWith(token, expect.any(Array));
	});

	it('verifies service tokens and applies the configured project binding', async () => {
		const { privateKey, publicKey } = await generateKeyPair('ES256');
		const { privateKey: wrongKey } = await generateKeyPair('ES256');
		const jwk = { ...(await exportJWK(publicKey)), kid: 'service' };
		const fetchKeys = vi.fn(async () => Response.json({ keys: [jwk] }));
		vi.stubGlobal('fetch', fetchKeys);

		const token = await signToken(privateKey);
		await expect(resolveMcpIdentity(bearer(token))).resolves.toEqual({
			userId: 'service-user',
			projectId: 'reporting-project',
		});
		expect(fetchKeys).toHaveBeenCalledWith(mocks.serviceAuth.jwksUrl, expect.any(Object));

		const rejectedTokens = await Promise.all([
			signToken(wrongKey),
			signToken(privateKey, { audience: 'https://other.example.test/mcp' }),
			signToken(privateKey, { subject: 'unmapped' }),
			signToken(privateKey, { expiresAt: Math.floor(Date.now() / 1000) - 60 }),
			signToken(privateKey, { expiresAt: null }),
		]);
		for (const rejected of rejectedTokens) {
			await expect(resolveMcpIdentity(bearer(rejected))).resolves.toBeNull();
		}
		expect(mocks.verifyOAuthAccessToken).not.toHaveBeenCalled();

		mocks.isUserDeactivated.mockResolvedValue(true);
		await expect(resolveMcpIdentity(bearer(token))).resolves.toBeNull();
	});
});

function bearer(token: string) {
	return { headers: { authorization: `Bearer ${token}` }, url: '/mcp' };
}

async function signToken(
	privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'],
	{
		issuer = mocks.serviceAuth.issuer,
		audience = mocks.serviceAuth.audience,
		subject = 'reporting-agent',
		expiresAt = Math.floor(Date.now() / 1000) + 60,
	}: { issuer?: string; audience?: string; subject?: string; expiresAt?: number | null } = {},
) {
	const token = new SignJWT()
		.setProtectedHeader({ alg: 'ES256', kid: 'service' })
		.setIssuer(issuer)
		.setAudience(audience)
		.setSubject(subject);
	if (expiresAt !== null) {
		token.setExpirationTime(expiresAt);
	}
	return token.sign(privateKey);
}
