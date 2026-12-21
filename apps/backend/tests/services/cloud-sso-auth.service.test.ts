/* @license Enterprise */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
	const originalEnv = { ...process.env };
	process.env.NAO_MODE = 'cloud';
	process.env.BETTER_AUTH_URL = 'http://localhost:5005';
	process.env.BETTER_AUTH_SECRET = 'cloud-sso-test-secret-at-least-32-characters';
	process.env.ENABLE_USER_SIGNUP = 'true';
	process.env.CLOUD_GITHUB_PROJECT_ORG = 'test-org';
	process.env.CLOUD_GITHUB_PROJECT_APP_ID = '123';
	process.env.CLOUD_GITHUB_PROJECT_INSTALLATION_ID = '456';
	process.env.CLOUD_GITHUB_PROJECT_PRIVATE_KEY = 'test-private-key';
	return { originalEnv, hasFeature: vi.fn() };
});

vi.mock('dns/promises', () => ({ default: { lookup: async () => [{ address: '93.184.216.34' }] } }));
vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});
vi.mock('../../src/services/license.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/license.service')>()),
	hasFeature: mocks.hasFeature,
}));
vi.mock('../../src/utils/logger', () => import('../helpers/logger-mock'));

import { eq } from 'drizzle-orm';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

import { getAuth, updateAuth } from '../../src/auth';
import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import * as ssoProviderQueries from '../../src/queries/sso-provider.queries';
import { configureOrganizationSso } from '../../src/services/organization-sso.service';
import { getWarehouseAccessTokenForUser } from '../../src/services/warehouse-access-token.service';

const BASE_URL = 'http://localhost:5005';
const ORG_ID = 'org-acme';
const PROVIDER_ID = 'sso-acme';
const OKTA = 'https://acme.okta.com';
const TOKEN_ENDPOINT = `${OKTA}/oauth2/v1/token`;
const USERINFO_ENDPOINT = `${OKTA}/oauth2/v1/userinfo`;
const ENTRA = 'https://login.microsoftonline.com/72f988bf-86f1-41af-91ab-2d7cd011db47';
const ENTRA_ISSUER = `${ENTRA}/v2.0`;
const OTHER_ENTRA_TENANT = 'https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555';
const SNOWFLAKE_SCOPE = 'api://snowflake-resource/session:role-any';

const OIDC_CONFIG = {
	issuer: OKTA,
	discoveryEndpoint: `${OKTA}/.well-known/openid-configuration`,
	authorizationEndpoint: `${OKTA}/oauth2/v1/authorize`,
	tokenEndpoint: TOKEN_ENDPOINT,
	jwksEndpoint: `${OKTA}/oauth2/v1/keys`,
	userInfoEndpoint: USERINFO_ENDPOINT,
	clientId: 'okta-client',
	clientSecret: 'okta-client-secret',
	pkce: true,
	scopes: ['openid', 'profile', 'email'],
};

let requestCount = 0;

describe('cloud organization SSO sign-in', () => {
	let oktaProfile: Record<string, unknown>;

	beforeEach(async () => {
		mocks.hasFeature.mockReset().mockResolvedValue(true);
		oktaProfile = { sub: 'okta-jane', email: 'jane@acme.com', name: 'Jane' };
		vi.stubGlobal(
			'fetch',
			stubOktaFetch(() => oktaProfile),
		);
		await clearData();
		await seedOrganizationWithProvider();
		updateAuth();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	afterAll(async () => {
		await clearData();
		process.env = mocks.originalEnv;
		updateAuth();
	});

	it('stores the OIDC config encrypted and reads it back for the plugin', async () => {
		const [raw] = await db.$client
			.prepare('select oidc_config from sso_provider where provider_id = ?')
			.raw()
			.all(PROVIDER_ID);
		const provider = await ssoProviderQueries.getSsoProviderByProviderId(PROVIDER_ID);

		expect(String(raw)).not.toContain('okta-client-secret');
		expect(JSON.parse(provider?.oidcConfig ?? '{}')).toMatchObject({ clientSecret: 'okta-client-secret' });
	});

	it('redirects to the organization IdP chosen from the email domain', async () => {
		const { url } = await startSignIn({ email: 'jane@eu.acme.com' });

		const authorizationUrl = new URL(url);
		expect(`${authorizationUrl.origin}${authorizationUrl.pathname}`).toBe(`${OKTA}/oauth2/v1/authorize`);
		expect(authorizationUrl.searchParams.get('client_id')).toBe('okta-client');
		expect(authorizationUrl.searchParams.get('redirect_uri')).toBe(
			`${BASE_URL}/api/auth/sso/callback/${PROVIDER_ID}`,
		);
	});

	it.each([
		{ name: 'no organization uses SSO on the email domain', email: 'bob@unknown-corp.com', setup: () => undefined },
		{
			name: 'the organization license does not include SSO',
			email: 'jane@acme.com',
			setup: () => mocks.hasFeature.mockResolvedValue(false),
		},
		{
			name: 'the organization admin has not connected the IdP yet',
			email: 'jane@acme.com',
			setup: () => db.update(s.ssoProvider).set({ issuer: '', oidcConfig: null }),
		},
	])('refuses a sign-in with the same answer when $name', async ({ email, setup }) => {
		await setup();

		const response = await callAuth('/sign-in/sso', { email, callbackURL: '/' });

		expect(response.status).toBe(403);
		expect(((await response.json()) as { message: string }).message).toBe(
			"We couldn't sign you in with SSO. Check your email or contact your admin.",
		);
	});

	it('adds a new IdP user to the organization with a verified email instead of a personal organization', async () => {
		await completeSignIn();

		const user = await findUser('jane@acme.com');
		expect(user?.emailVerified).toBe(true);
		expect(await listMembershipOrgIds(user!.id)).toEqual([ORG_ID]);
	});

	it('links an existing verified account and adds it to the organization', async () => {
		await db
			.insert(s.user)
			.values({ id: 'existing-jane', name: 'Jane', email: 'jane@acme.com', emailVerified: true });

		await completeSignIn();

		const accounts = await db.select().from(s.account).where(eq(s.account.userId, 'existing-jane'));
		expect(accounts.map((account) => account.providerId)).toEqual([PROVIDER_ID]);
		expect(await listMembershipOrgIds('existing-jane')).toEqual([ORG_ID]);
	});

	it('never links an existing account whose email is outside the provider domains', async () => {
		await db.insert(s.user).values({ id: 'outsider', name: 'Out', email: 'out@other.com', emailVerified: true });
		oktaProfile = { sub: 'okta-out', email: 'out@other.com', name: 'Out' };

		const location = await completeSignIn();

		expect(new URL(location).searchParams.get('error')).toBe('account not linked');
		expect(await db.select().from(s.account).where(eq(s.account.userId, 'outsider'))).toEqual([]);
	});

	it('requests the additional scopes and forwards the saved token to the warehouse', async () => {
		await db
			.update(s.ssoProvider)
			.set({ oidcConfig: JSON.stringify({ ...OIDC_CONFIG, scopes: [...OIDC_CONFIG.scopes, 'offline_access'] }) });
		await db
			.insert(s.project)
			.values({ id: 'project-acme', name: 'Acme', type: 'local', path: '/tmp', orgId: ORG_ID });

		const { url } = await startSignIn({ email: 'jane@acme.com' });
		await completeSignIn();

		expect(new URL(url).searchParams.get('scope')).toBe('openid profile email offline_access');
		const user = await findUser('jane@acme.com');
		const [account] = await db.select().from(s.account).where(eq(s.account.userId, user!.id));
		expect(account.refreshToken).toBe('okta-refresh-token');
		await expect(getWarehouseAccessTokenForUser(user!.id, 'project-acme')).resolves.toBe('okta-access-token');
	});

	it('signs a Microsoft Entra ID member in from the ID token and forwards the token issued for the warehouse', async () => {
		await connectEntraTenant();
		await db
			.insert(s.project)
			.values({ id: 'project-acme', name: 'Acme', type: 'local', path: '/tmp', orgId: ORG_ID });

		const { url } = await startSignIn({ email: 'jane@acme.com' });
		const location = await completeSignIn();

		expect(new URL(url).searchParams.get('scope')).toBe(`openid profile email offline_access ${SNOWFLAKE_SCOPE}`);
		expect(new URL(location, BASE_URL).searchParams.get('error')).toBeNull();
		const user = await findUser('jane@acme.com');
		expect(user).toMatchObject({ name: 'Jane', emailVerified: true });
		expect(await listMembershipOrgIds(user!.id)).toEqual([ORG_ID]);
		await expect(getWarehouseAccessTokenForUser(user!.id, 'project-acme')).resolves.toBe('entra-snowflake-token');
	});

	it.each([
		{ name: 'issued by another tenant', idToken: { issuer: `${OTHER_ENTRA_TENANT}/v2.0` } },
		{ name: 'issued for another application', idToken: { audience: 'other-client' } },
		{ name: 'that expired', idToken: { expiresAt: new Date(Date.now() - 60_000) } },
		{ name: 'signed with a key the tenant does not publish', idToken: { signedByTenant: false } },
	])('refuses a Microsoft Entra ID token $name', async ({ idToken }) => {
		await connectEntraTenant(idToken);

		const location = await completeSignIn();

		expect(new URL(location, BASE_URL).searchParams.get('error_description')).toBe('token_not_verified');
		expect(await findUser('jane@acme.com')).toBeNull();
		expect(await db.select().from(s.account)).toEqual([]);
		expect(await db.select().from(s.session)).toEqual([]);
		expect(await db.select().from(s.orgMember)).toEqual([]);
	});

	it.each(['/sso/register', '/sso/update-provider', '/sso/delete-provider', '/sso/verify-domain'])(
		'disables the plugin provider management endpoint %s',
		async (path) => {
			const response = await callAuth(path, {});

			expect(response.status).toBe(404);
		},
	);
});

async function seedOrganizationWithProvider(): Promise<void> {
	await db.insert(s.organization).values({ id: ORG_ID, name: 'Acme', slug: 'acme' });
	await ssoProviderQueries.upsertSsoProvider({
		organizationId: ORG_ID,
		providerId: PROVIDER_ID,
		issuer: OKTA,
		domain: 'acme.com',
		domainVerified: true,
		oidcConfig: JSON.stringify(OIDC_CONFIG),
	});
}

async function startSignIn(body: Record<string, unknown>): Promise<{ url: string; cookie: string }> {
	const response = await callAuth('/sign-in/sso', { callbackURL: '/', ...body });
	const { url } = (await response.json()) as { url: string };
	const cookie = response.headers
		.getSetCookie()
		.map((header) => header.split(';')[0])
		.join('; ');
	return { url, cookie };
}

/** Plays the IdP's redirect back to nao and returns where nao sends the browser next. */
async function completeSignIn(): Promise<string> {
	const { url, cookie } = await startSignIn({ email: 'jane@acme.com' });
	const state = new URL(url).searchParams.get('state') ?? '';
	const auth = await getAuth();
	const callbackUrl = `${BASE_URL}/api/auth/sso/callback/${PROVIDER_ID}?code=okta-code&state=${state}`;
	const response = await auth.handler(new Request(callbackUrl, { headers: { cookie, ...uniqueClientIp() } }));
	return response.headers.get('location') ?? '';
}

async function callAuth(path: string, body: Record<string, unknown>): Promise<Response> {
	const auth = await getAuth();
	return auth.handler(
		new Request(`${BASE_URL}/api/auth${path}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...uniqueClientIp() },
			body: JSON.stringify(body),
		}),
	);
}

/** Cloud rate-limits sign-ins per client IP; each request gets its own so cases never throttle each other. */
function uniqueClientIp(): Record<string, string> {
	requestCount += 1;
	return { 'x-forwarded-for': `10.0.${Math.floor(requestCount / 250)}.${requestCount % 250}` };
}

function stubOktaFetch(getProfile: () => Record<string, unknown>): typeof fetch {
	return async (input) => {
		const url = input instanceof Request ? input.url : String(input);
		if (url.startsWith(TOKEN_ENDPOINT)) {
			return Response.json({
				access_token: 'okta-access-token',
				refresh_token: 'okta-refresh-token',
				token_type: 'Bearer',
				expires_in: 3600,
			});
		}
		if (url.startsWith(USERINFO_ENDPOINT)) {
			return Response.json(getProfile());
		}
		throw new Error(`Unexpected fetch to ${url}`);
	};
}

interface EntraIdToken {
	issuer?: string;
	audience?: string;
	expiresAt?: Date;
	signedByTenant?: boolean;
}

async function connectEntraTenant(idToken: EntraIdToken = {}): Promise<void> {
	vi.stubGlobal('fetch', await stubEntraFetch(idToken));
	await configureOrganizationSso(ORG_ID, {
		issuer: ENTRA_ISSUER,
		clientId: 'entra-client',
		clientSecret: 'entra-client-secret',
		additionalScopes: ['offline_access', SNOWFLAKE_SCOPE],
	});
}

/**
 * Answers like a Microsoft Entra ID tenant. Its UserInfo endpoint is left out on purpose: it belongs to
 * Microsoft Graph, which refuses the Snowflake token, so a sign-in that calls it fails on the unexpected fetch.
 */
async function stubEntraFetch({
	issuer = ENTRA_ISSUER,
	audience = 'entra-client',
	expiresAt = new Date(Date.now() + 60 * 60 * 1000),
	signedByTenant = true,
}: EntraIdToken): Promise<typeof fetch> {
	const { publicKey, privateKey } = await generateKeyPair('RS256');
	const signingKey = signedByTenant ? privateKey : (await generateKeyPair('RS256')).privateKey;
	const idToken = await new SignJWT({ sub: 'entra-jane', email: 'jane@acme.com', name: 'Jane' })
		.setProtectedHeader({ alg: 'RS256', kid: 'entra-key' })
		.setIssuer(issuer)
		.setAudience(audience)
		.setExpirationTime(expiresAt)
		.sign(signingKey);
	const responses: Record<string, unknown> = {
		[`${ENTRA_ISSUER}/.well-known/openid-configuration`]: {
			issuer: ENTRA_ISSUER,
			authorization_endpoint: `${ENTRA}/oauth2/v2.0/authorize`,
			token_endpoint: `${ENTRA}/oauth2/v2.0/token`,
			jwks_uri: `${ENTRA}/discovery/v2.0/keys`,
			userinfo_endpoint: 'https://graph.microsoft.com/oidc/userinfo',
			token_endpoint_auth_methods_supported: ['client_secret_post', 'private_key_jwt', 'client_secret_basic'],
		},
		[`${ENTRA}/oauth2/v2.0/token`]: {
			access_token: 'entra-snowflake-token',
			refresh_token: 'entra-refresh-token',
			id_token: idToken,
			token_type: 'Bearer',
			expires_in: 3600,
		},
		[`${ENTRA}/discovery/v2.0/keys`]: {
			keys: [{ ...(await exportJWK(publicKey)), kid: 'entra-key', alg: 'RS256' }],
		},
	};
	return async (input) => {
		const url = input instanceof Request ? input.url : String(input);
		if (!(url in responses)) {
			throw new Error(`Unexpected fetch to ${url}`);
		}
		return Response.json(responses[url]);
	};
}

async function findUser(email: string) {
	const [user] = await db.select().from(s.user).where(eq(s.user.email, email));
	return user ?? null;
}

async function listMembershipOrgIds(userId: string): Promise<string[]> {
	const memberships = await db.select().from(s.orgMember).where(eq(s.orgMember.userId, userId));
	return memberships.map((membership) => membership.orgId);
}

async function clearData(): Promise<void> {
	await db.delete(s.session);
	await db.delete(s.account);
	await db.delete(s.verification);
	await db.delete(s.ssoProvider);
	await db.delete(s.project);
	await db.delete(s.orgMember);
	await db.delete(s.organization);
	await db.delete(s.user);
}
