import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { bearer } from 'better-auth/plugins/bearer';
import {
	createLocalJWKSet,
	exportJWK,
	exportSPKI,
	generateKeyPair,
	type JWTPayload,
	SignJWT,
	UnsecuredJWT,
} from 'jose';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});
vi.mock('../../src/utils/logger', () => import('../helpers/logger-mock'));

import { jwtAuth, type JwtAuthOptions } from '../../src/services/jwt-auth.service';
import { logger } from '../helpers/logger-mock';

const BASE_URL = 'http://localhost:5005';
const ISSUER = 'https://auth.acme.test';
const AUDIENCE = 'nao';
const KEY_ID = 'acme-1';
const EC_KEY_ID = 'acme-ec';

let signingKey: CryptoKey;
let attackerKey: CryptoKey;
let ellipticKey: CryptoKey;
let publicPem: string;
let keys: JwtAuthOptions['keys'];

beforeAll(async () => {
	const pair = await generateKeyPair('RS256', { extractable: true });
	signingKey = pair.privateKey;
	attackerKey = (await generateKeyPair('RS256')).privateKey;
	publicPem = await exportSPKI(pair.publicKey);
	const ellipticPair = await generateKeyPair('ES256');
	ellipticKey = ellipticPair.privateKey;
	keys = createLocalJWKSet({
		keys: [
			{ ...(await exportJWK(pair.publicKey)), kid: KEY_ID, alg: 'RS256' },
			{ ...(await exportJWK(ellipticPair.publicKey)), kid: EC_KEY_ID, alg: 'ES256' },
		],
	});
});

beforeEach(() => {
	vi.clearAllMocks();
});

describe('jwtAuth sign-in', () => {
	it('creates the user from the claims, sets the session cookie and hands the verified claims over', async () => {
		const onSignIn = vi.fn(async () => {});
		const auth = createAuth({ onSignIn });
		const token = await sign({ groups: ['finance'] });

		const response = await signIn(auth, { authorization: `Bearer ${token}` });
		const { token: sessionToken } = (await response.json()) as { token: string };
		const session = await getSession(auth, sessionToken);

		expect(response.status).toBe(200);
		expect(response.headers.get('set-cookie')).toContain('better-auth.session_token=');
		expect(session?.user).toMatchObject({ email: 'ada@acme.test', name: 'Ada Lovelace', emailVerified: true });
		expect(session?.session).toMatchObject({ signInMethod: 'jwt' });
		expect(onSignIn).toHaveBeenCalledWith(
			session?.user.id,
			expect.objectContaining({ sub: 'user-42', groups: ['finance'] }),
		);
	});

	it('signs the same subject back into the same user', async () => {
		const auth = createAuth();

		const first = await sessionUserId(auth, await sign());
		const second = await sessionUserId(auth, await sign({ email: 'ada.lovelace@acme.test' }));

		expect(second).toBe(first);
	});

	it.each([
		['the configured header', 'x-forwarded-access-token', (token: string) => token, 200],
		[
			'the configured header with a Bearer prefix',
			'x-forwarded-access-token',
			(token: string) => `bearer ${token}`,
			200,
		],
		['another header', 'authorization', (token: string) => `Bearer ${token}`, 401],
	])('reads the token from %s', async (_case, header, format, status) => {
		const auth = createAuth({ header: 'X-Forwarded-Access-Token' });

		const response = await signIn(auth, { [header]: format(await sign()) });

		expect(response.status).toBe(status);
	});

	it.each<[string, () => Promise<string>]>([
		['without signature (alg none)', async () => new UnsecuredJWT(claims()).encode()],
		['signed with the public key as an HMAC secret', () => sign({}, { alg: 'HS256', key: Buffer.from(publicPem) })],
		['signed by another key under the same key id', () => sign({}, { key: attackerKey })],
		[
			'signed with a published key whose algorithm is not allowed',
			() => sign({}, { alg: 'ES256', key: ellipticKey, kid: EC_KEY_ID }),
		],
		['that has expired', () => sign({ iat: secondsAgo(7200), exp: secondsAgo(3600) })],
		['without an expiry', () => sign({ exp: undefined })],
		['issued for another application', () => sign({ aud: 'other-app' })],
		['without an audience', () => sign({ aud: undefined })],
		['from another issuer', () => sign({ iss: 'https://evil.test' })],
		['older than the maximum token age', () => sign({ iat: secondsAgo(7200), exp: secondsFromNow(3600) })],
		['without a subject', () => sign({ sub: undefined })],
		['without an email', () => sign({ email: undefined })],
	])('refuses a token %s', async (_case, createToken) => {
		const token = await createToken();

		const response = await signIn(createAuth(), { authorization: `Bearer ${token}` });

		expect(response.status).toBe(401);
		expect(response.headers.get('set-cookie')).toBeNull();
		expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(token);
	});

	it('refuses a request without a token', async () => {
		const response = await signIn(createAuth(), {});

		expect(response.status).toBe(401);
	});

	it.each<[string, Partial<JwtAuthOptions>, JWTPayload]>([
		['the email domain is not allowed', { authDomains: 'example.com' }, {}],
		['no group maps to a role', { roleMapping: 'nao-admins:admin' }, { groups: ['finance'] }],
		['the groups claim is missing while roles are mapped', { roleMapping: 'nao-admins:admin' }, {}],
	])('forbids sign-in when %s', async (_case, options, overrides) => {
		const onSignIn = vi.fn(async () => {});

		const response = await signIn(createAuth({ ...options, onSignIn }), {
			authorization: `Bearer ${await sign(overrides)}`,
		});

		expect(response.status).toBe(403);
		expect(onSignIn).not.toHaveBeenCalled();
	});

	it.each([
		['an unverified email', {}, { email_verified: false }, 403],
		['an email the provider marks as verified', {}, { email_verified: true }, 200],
		['any email when emails are trusted', { trustEmail: true }, { email_verified: false }, 200],
	])('links an existing account with %s', async (_case, options, overrides, status) => {
		const auth = createAuth(options);
		const existing = await auth.api.signUpEmail({
			body: { email: 'ada@acme.test', password: 'Password123!', name: 'Ada' },
		});
		await markEmailVerified(auth, existing.user.id);

		const response = await signIn(auth, { authorization: `Bearer ${await sign(overrides)}` });

		expect(response.status).toBe(status);
		if (status === 200) {
			const { token } = (await response.json()) as { token: string };
			expect((await getSession(auth, token))?.user.id).toBe(existing.user.id);
		}
	});
});

type TestAuth = ReturnType<typeof createAuth>;

function createAuth(overrides: Partial<JwtAuthOptions> = {}) {
	return betterAuth({
		secret: 'test-secret-at-least-thirty-two-characters',
		baseURL: BASE_URL,
		basePath: '/api/auth',
		database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
		emailAndPassword: { enabled: true },
		plugins: [
			bearer(),
			jwtAuth({
				header: 'authorization',
				issuer: ISSUER,
				audience: AUDIENCE,
				algorithms: ['RS256'],
				maxTokenAge: 3600,
				emailClaim: 'email',
				nameClaim: 'name',
				groupsClaim: 'groups',
				trustEmail: false,
				roleMapping: undefined,
				keys,
				onSignIn: async () => {},
				...overrides,
			}),
		],
	});
}

function claims(overrides: JWTPayload = {}): JWTPayload {
	return {
		iss: ISSUER,
		aud: AUDIENCE,
		sub: 'user-42',
		iat: secondsAgo(10),
		exp: secondsFromNow(600),
		email: 'ada@acme.test',
		email_verified: true,
		name: 'Ada Lovelace',
		...overrides,
	};
}

function sign(
	overrides: JWTPayload = {},
	{
		alg = 'RS256',
		key = signingKey,
		kid = KEY_ID,
	}: { alg?: string; key?: CryptoKey | Uint8Array; kid?: string } = {},
): Promise<string> {
	const payload = Object.fromEntries(Object.entries(claims(overrides)).filter(([, value]) => value !== undefined));
	return new SignJWT(payload).setProtectedHeader({ alg, kid }).sign(key);
}

function signIn(auth: TestAuth, headers: Record<string, string>) {
	return auth.handler(new Request(`${BASE_URL}/api/auth/jwt/sign-in`, { method: 'POST', headers }));
}

async function sessionUserId(auth: TestAuth, token: string): Promise<string | undefined> {
	const response = await signIn(auth, { authorization: `Bearer ${token}` });
	const { token: sessionToken } = (await response.json()) as { token: string };
	return (await getSession(auth, sessionToken))?.user.id;
}

function getSession(auth: TestAuth, token: string) {
	return auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token}` }) });
}

async function markEmailVerified(auth: TestAuth, userId: string): Promise<void> {
	const context = await auth.$context;
	await context.internalAdapter.updateUser(userId, { emailVerified: true });
}

function secondsAgo(seconds: number): number {
	return Math.floor(Date.now() / 1000) - seconds;
}

function secondsFromNow(seconds: number): number {
	return Math.floor(Date.now() / 1000) + seconds;
}
