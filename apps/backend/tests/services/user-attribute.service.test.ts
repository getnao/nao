import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	resolveMemberUserAttributeValues,
	saveUserAttributeDefinitions,
	setMemberUserAttributeOverride,
	syncUserAttributesFromSso,
} from '../../src/services/user-attribute.service';

const mocks = vi.hoisted(() => ({
	hasFeature: vi.fn(),
	readOidcClaims: vi.fn(),
	verifyMicrosoftClaims: vi.fn(),
}));

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});
vi.mock('../../src/services/license.service', () => ({
	hasFeature: mocks.hasFeature,
	LICENSE_FEATURES: { rowLevelSecurity: 'row-level-security' },
}));
vi.mock('../../src/services/sso-token.service', () => ({
	readVerifiedOidcIdTokenClaims: mocks.readOidcClaims,
	verifyMicrosoftIdTokenClaims: mocks.verifyMicrosoftClaims,
	readDecodedIdTokenClaims: vi.fn(),
}));
vi.mock('../../src/utils/logger', () => import('../helpers/logger-mock'));

const USER_ID = 'attribute-user';
const PROJECT_ID = 'attribute-project';
const fetchMock = vi.fn<typeof fetch>();

describe('user attribute service', () => {
	beforeAll(async () => {
		await db.insert(s.user).values({ id: USER_ID, name: 'Ada', email: 'ada@acme.com' }).execute();
		await db.insert(s.project).values({ id: PROJECT_ID, name: 'Acme', type: 'local', path: '/tmp/acme' }).execute();
		await db.insert(s.projectMember).values({ projectId: PROJECT_ID, userId: USER_ID, role: 'user' }).execute();
		await db
			.insert(s.account)
			.values({
				id: 'microsoft-account',
				accountId: 'entra-id',
				providerId: 'microsoft',
				userId: USER_ID,
				idToken: 'id-token',
				accessToken: 'graph-token',
				accessTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
			})
			.execute();
		mocks.hasFeature.mockResolvedValue(true);
		await saveUserAttributeDefinitions(PROJECT_ID, {
			version: 1,
			attributes: [
				{ name: 'company', kind: 'single', source: 'oidc', claim: 'org.name' },
				{ name: 'department', kind: 'list', source: 'microsoft', claim: 'department' },
				{ name: 'team', kind: 'single', source: 'manual' },
			],
		});
	});

	beforeEach(() => {
		mocks.hasFeature.mockReset().mockResolvedValue(true);
		mocks.readOidcClaims.mockReset();
		mocks.verifyMicrosoftClaims.mockReset();
		fetchMock.mockReset();
		vi.stubGlobal('fetch', fetchMock);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('syncs OIDC claims, keeps values when the token cannot be verified and clears a missing claim', async () => {
		mocks.readOidcClaims.mockResolvedValueOnce({ status: 'verified', claims: { org: { name: 'acme' } } });
		await syncUserAttributesFromSso(USER_ID, 'oidc');
		expect(await resolveMemberUserAttributeValues(PROJECT_ID, USER_ID)).toMatchObject({ company: ['acme'] });

		mocks.readOidcClaims.mockResolvedValueOnce({ status: 'invalid' });
		await syncUserAttributesFromSso(USER_ID, 'oidc');
		expect(await resolveMemberUserAttributeValues(PROJECT_ID, USER_ID)).toMatchObject({ company: ['acme'] });

		mocks.readOidcClaims.mockResolvedValueOnce({ status: 'verified', claims: {} });
		await syncUserAttributesFromSso(USER_ID, 'oidc');
		expect(await resolveMemberUserAttributeValues(PROJECT_ID, USER_ID)).toMatchObject({ company: [] });
	});

	it('reads Microsoft fields missing from the ID token from Graph, and leaves them when Graph fails', async () => {
		mocks.verifyMicrosoftClaims.mockResolvedValue({ status: 'verified', claims: { oid: 'entra-id' } });
		fetchMock.mockResolvedValueOnce(Response.json({ department: 'Finance' }));
		await syncUserAttributesFromSso(USER_ID, 'microsoft');

		expect(fetchMock).toHaveBeenCalledWith(
			'https://graph.microsoft.com/v1.0/me?$select=department',
			expect.objectContaining({ headers: { Authorization: 'Bearer graph-token' } }),
		);
		expect(await resolveMemberUserAttributeValues(PROJECT_ID, USER_ID)).toMatchObject({ department: ['Finance'] });

		fetchMock.mockResolvedValueOnce(new Response('', { status: 503 }));
		await syncUserAttributesFromSso(USER_ID, 'microsoft');
		expect(await resolveMemberUserAttributeValues(PROJECT_ID, USER_ID)).toMatchObject({ department: ['Finance'] });
	});

	it('lets an admin override win until it is reset', async () => {
		mocks.verifyMicrosoftClaims.mockResolvedValue({ status: 'verified', claims: { department: 'Sales' } });
		await syncUserAttributesFromSso(USER_ID, 'microsoft');

		await setMemberUserAttributeOverride(PROJECT_ID, USER_ID, 'department', ['EU', 'US']);
		await setMemberUserAttributeOverride(PROJECT_ID, USER_ID, 'team', ['data']);
		expect(await resolveMemberUserAttributeValues(PROJECT_ID, USER_ID)).toMatchObject({
			department: ['EU', 'US'],
			team: ['data'],
		});

		await setMemberUserAttributeOverride(PROJECT_ID, USER_ID, 'department', null);
		expect(await resolveMemberUserAttributeValues(PROJECT_ID, USER_ID)).toMatchObject({ department: ['Sales'] });
	});

	it.each([
		{ name: 'team', values: ['a', 'b'], error: 'takes a single value' },
		{ name: 'unknown', values: ['a'], error: 'is not defined' },
	])('rejects the override $name = $values', async ({ name, values, error }) => {
		await expect(setMemberUserAttributeOverride(PROJECT_ID, USER_ID, name, values)).rejects.toThrow(error);
	});

	it('resolves built-ins for a user without a member row but refuses to store values for them', async () => {
		await db.insert(s.user).values({ id: 'outsider', name: 'Bob', email: 'bob@other.io' }).execute();

		expect(await resolveMemberUserAttributeValues(PROJECT_ID, 'outsider')).toMatchObject({
			email: ['bob@other.io'],
			email_domain: ['other.io'],
			team: [],
		});
		await expect(setMemberUserAttributeOverride(PROJECT_ID, 'outsider', 'team', ['data'])).rejects.toThrow(
			'no access',
		);
	});

	it('only allows removing definitions and resetting nothing without a license', async () => {
		mocks.hasFeature.mockResolvedValue(false);
		await expect(setMemberUserAttributeOverride(PROJECT_ID, USER_ID, 'team', ['data'])).rejects.toThrow(
			'Enterprise license',
		);
		await expect(
			saveUserAttributeDefinitions(PROJECT_ID, {
				version: 1,
				attributes: [{ name: 'region', kind: 'single', source: 'manual' }],
			}),
		).rejects.toThrow('Enterprise license');
		await expect(
			saveUserAttributeDefinitions(PROJECT_ID, {
				version: 1,
				attributes: [{ name: 'team', kind: 'single', source: 'manual' }],
			}),
		).resolves.toEqual({ version: 1, attributes: [{ name: 'team', kind: 'single', source: 'manual' }] });
	});
});
